-- Read-only paged logistics dashboard, restricted to administrators by explicit authorization and existing RLS.
create or replace function public.admin_logistics_page(p_filters jsonb default '{}'::jsonb, p_page integer default 1)
returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp
as $$
declare result jsonb;
begin
  if not public.is_admin() then raise exception 'Acceso denegado' using errcode='42501'; end if;
  with base as materialized (
    select s.id, s.created_at, coalesce(lower(s.provider_key),'') provider,
      coalesce(lower(s.shipping_status),'') status,
      coalesce(nullif(so.vendor_store_name,''),'Collectibles') vendor,
      coalesce(s.tracking_code,'') tracking,
      lower(concat_ws(' ', o.order_number,s.order_id::text,so.suborder_number,s.internal_reference,s.customer_name,o.customer_email)) search_text,
      case
        when lower(coalesce(so.pickup_type,''))='collectibles' or lower(coalesce(so.shipping_method,''))='collectibles_pickup' then 'Retiro en Collectibles'
        when lower(coalesce(so.shipping_method,''))='pickup' then 'Retiro en tienda'
        when lower(coalesce(so.shipping_method,''))='dac_agency' then 'DAC Agencia'
        when lower(coalesce(so.shipping_method,'')) in ('dac','dac_home') then 'DAC Domicilio'
        when lower(coalesce(so.shipping_method,'')) in ('flex','soydelivery','logibot','delivery') then 'Envío Flex'
        when lower(coalesce(so.shipping_method,''))='manual' then 'Envío propio'
        when lower(coalesce(so.shipping_method,'')) in ('international_courier_direct','mbe_international') then 'Internacional'
        else coalesce(nullif(replace(lower(trim(so.shipping_method)),'_',' '),''),'Estándar')
      end modality,
      case
        when lower(s.shipping_status) in ('failed','incident') or q.status in ('failed','retrying','retry_scheduled') then 'incidents'
        when lower(s.shipping_status)='delivered' then 'delivered'
        when lower(s.shipping_status) in ('ready_for_pickup','waiting_pickup') or lower(so.collectibles_reception_status)='ready_for_pickup' then 'ready_for_pickup'
        when lower(s.shipping_status) in ('in_transit','picked_up','out_for_delivery') then 'in_transit'
        when lower(s.shipping_status)='pending_real_tracking' or (lower(s.shipping_status) in ('documented','label_generated') and coalesce(s.tracking_code,'')='') then 'awaiting_tracking'
        else 'to_dispatch'
      end bucket,
      (coalesce(lower(s.shipping_status),'') not in ('delivered','cancelled','canceled') and coalesce(s.tracking_code,'') in ('','PENDIENTE') and s.created_at < now()-interval '4 hours') overdue
    from public.shipments s
    left join public.orders o on o.id=s.order_id
    left join public.order_suborders so on so.id=s.suborder_id
    left join lateral (select sq.status from public.shipping_queue sq where sq.shipment_id=s.id order by sq.created_at desc,sq.id desc limit 1) q on true
  ),
  filtered as materialized (
    select * from base b where
    (coalesce(p_filters->>'kpi','all')='all' or b.bucket=p_filters->>'kpi')
    and (coalesce(p_filters->>'search','')='' or strpos(b.search_text,lower(trim(p_filters->>'search')))>0)
    and (coalesce(p_filters->>'tracking','')='' or strpos(lower(b.tracking),lower(trim(p_filters->>'tracking')))>0)
    and (coalesce(p_filters->>'vendor','all')='all' or b.vendor=p_filters->>'vendor')
    and (coalesce(p_filters->>'courier','all')='all' or b.provider=p_filters->>'courier')
    and (coalesce(p_filters->>'status','all')='all' or b.status=p_filters->>'status')
    and (coalesce(p_filters->>'modality','all')='all' or b.modality=p_filters->>'modality')
    and case p_filters->>'date'
      when 'today' then (b.created_at at time zone 'America/Montevideo')::date=(now() at time zone 'America/Montevideo')::date
      when 'week' then b.created_at>=now()-interval '7 days'
      when 'month' then b.created_at>=now()-interval '30 days'
      else true end
  ),
  page_ids as (select id,created_at from filtered order by created_at desc nulls last,id desc limit 20 offset ((greatest(1,least(coalesce(p_page,1),100000))-1)*20)),
  page_rows as (
    select s.id,p.created_at, (to_jsonb(s) - 'shipping_label_base64') || jsonb_build_object(
      'order',case when o.id is null then null else jsonb_build_object('id',o.id,'order_number',o.order_number,'customer_email',o.customer_email) end,
      'suborder',case when so.id is null then null else jsonb_build_object('id',so.id,'suborder_number',so.suborder_number,'vendor_id',so.vendor_id,'shipping_method',so.shipping_method,'shipping_provider',so.shipping_provider,'pickup_type',so.pickup_type,'collectibles_reception_status',so.collectibles_reception_status,'vendor_store_name',so.vendor_store_name,'order_items',coalesce((select jsonb_agg(jsonb_build_object('quantity',oi.quantity,'products',jsonb_build_object('title',coalesce(pr.title,oi.product_name)))) from public.order_items oi left join public.products pr on pr.id=oi.product_id where oi.suborder_id=so.id),'[]'::jsonb)) end
    ) data
    from page_ids p join public.shipments s on s.id=p.id left join public.orders o on o.id=s.order_id left join public.order_suborders so on so.id=s.suborder_id
  )
  select jsonb_build_object(
    'shipments',coalesce((select jsonb_agg(data order by created_at desc nulls last,id desc) from page_rows),'[]'::jsonb),
    'queue',coalesce((select jsonb_agg(to_jsonb(q)) from (select distinct on (sq.shipment_id) sq.* from public.shipping_queue sq join page_ids p on p.id=sq.shipment_id order by sq.shipment_id,sq.created_at desc,sq.id desc) q),'[]'::jsonb),
    'total',(select count(*) from base),'filteredTotal',(select count(*) from filtered),
    'kpis',coalesce((select jsonb_object_agg(bucket,n) from (select bucket,count(*) n from base group by bucket)x),'{}'::jsonb),
    'vendors',coalesce((select jsonb_agg(vendor order by vendor) from (select distinct vendor from base)x),'[]'::jsonb),
    'couriers',coalesce((select jsonb_agg(provider order by provider) from (select distinct provider from base where provider!='')x),'[]'::jsonb),
    'modalities',coalesce((select jsonb_agg(modality order by modality) from (select distinct modality from base)x),'[]'::jsonb),
    'slaBreached',(select count(*) from base where overdue),
    'carrierStats',coalesce((select jsonb_object_agg(provider,jsonb_build_object('shipmentsCount',n,'failedShipments',f)) from (select provider,count(*) n,count(*) filter(where status='failed') f from base group by provider)x),'{}'::jsonb),
    'queueStats',coalesce((select jsonb_object_agg(provider,jsonb_build_object('queuedCount',n,'failedQueueCount',f)) from (select lower(provider_code) provider,count(*) filter(where status in ('queued','retry_scheduled','processing')) n,count(*) filter(where status in ('failed','retrying')) f from public.shipping_queue where provider_code is not null group by 1)x),'{}'::jsonb)
  ) into result;
  return result;
end
$$;
revoke all on function public.admin_logistics_page(jsonb,integer) from public,anon;
grant execute on function public.admin_logistics_page(jsonb,integer) to authenticated;

-- Publish the existing canonical free-shipping settings atomically; no configuration is changed by this migration.
create or replace function public.admin_save_platform_shipping_promotion(p_enabled boolean,p_threshold numeric)
returns void language plpgsql security invoker set search_path=public,pg_temp
as $$
begin
  if not public.is_admin() then raise exception 'Acceso denegado' using errcode='42501'; end if;
  if p_enabled is null or p_threshold is null or p_threshold < 0 or p_threshold > 100000000 or (p_enabled and p_threshold <= 0) then raise exception 'Monto mínimo inválido' using errcode='22023'; end if;
  insert into public.site_settings(key,value,updated_at) values ('free_shipping_enabled',p_enabled::text,now()),('free_shipping_threshold',p_threshold::text,now()) on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at;
  insert into public.public_site_config(key,value,updated_at) values ('free_shipping_enabled',p_enabled::text,now()),('free_shipping_threshold',p_threshold::text,now()) on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at;
end
$$;
revoke all on function public.admin_save_platform_shipping_promotion(boolean,numeric) from public,anon;
grant execute on function public.admin_save_platform_shipping_promotion(boolean,numeric) to authenticated;
