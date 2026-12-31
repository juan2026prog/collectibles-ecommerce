-- Link only a verified traditional/catalog pair to the same existing owned variant.
-- No existing products/offers/inventory/prices are removed or changed.
create or replace function public.ml_attach_automatic_pair(
  p_seller text, p_vendor uuid, p_store uuid, p_traditional text, p_catalog text
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  t public.ml_raw_items%rowtype;
  c public.ml_raw_items%rowtype;
  a public.ml_catalog_links%rowtype;
  incoming public.ml_raw_items%rowtype;
  prod public.products%rowtype;
  n integer;
  incoming_type text;
begin
  if p_traditional = p_catalog or not exists (
    select 1 from public.ml_seller_accounts s
    where s.seller_id=p_seller and s.vendor_id is not distinct from p_vendor
  ) or (p_vendor is null and p_store is not null)
    or (p_vendor is not null and not exists (
      select 1 from public.vendor_stores s where s.id=p_store and s.vendor_id=p_vendor and s.status='active'
    )) then
    return jsonb_build_object('status','conflict');
  end if;
  -- Same lock order for simultaneous webhook and interactive import.
  perform 1 from public.ml_raw_items where seller_id=p_seller
    and ml_item_id in (p_traditional,p_catalog) order by ml_item_id for update;
  select * into t from public.ml_raw_items where seller_id=p_seller and ml_item_id=p_traditional;
  select * into c from public.ml_raw_items where seller_id=p_seller and ml_item_id=p_catalog;
  if t.id is null or c.id is null
    or t.raw_payload->>'seller_id' is distinct from p_seller
    or c.raw_payload->>'seller_id' is distinct from p_seller
    or t.raw_payload->>'id' is distinct from p_traditional
    or c.raw_payload->>'id' is distinct from p_catalog
    or t.raw_payload->'catalog_listing' is distinct from 'false'::jsonb
    or c.raw_payload->'catalog_listing' is distinct from 'true'::jsonb
    or coalesce(t.raw_payload->'variations','[]'::jsonb) <> '[]'::jsonb
    or coalesce(c.raw_payload->'variations','[]'::jsonb) <> '[]'::jsonb
    or coalesce(t.import_state,'') in ('ignored','rejected')
    or coalesce(c.import_state,'') in ('ignored','rejected')
    or coalesce(t.status,'') in ('ignored','rejected')
    or coalesce(c.status,'') in ('ignored','rejected')
  then return jsonb_build_object('status','conflict'); end if;

  perform 1 from public.ml_catalog_links where seller_id=p_seller
    and ml_item_id in (p_traditional,p_catalog) order by id for update;
  select count(*) into n from public.ml_catalog_links where seller_id=p_seller
    and ml_item_id in (p_traditional,p_catalog);
  if n=0 then return jsonb_build_object('status','unlinked'); end if;
  select * into a from public.ml_catalog_links where seller_id=p_seller
    and ml_item_id in (p_traditional,p_catalog) order by ml_item_id limit 1;
  select * into prod from public.products where id=a.product_id for update;
  if prod.id is null or prod.vendor_id is distinct from p_vendor
    or prod.vendor_store_id is distinct from p_store
    or a.ml_variation_id is not null or a.variant_id is null
    or (select count(*) from public.product_variants where product_id=a.product_id) <> 1
    or not exists (select 1 from public.product_variants v where v.id=a.variant_id and v.product_id=a.product_id)
    or (p_vendor is null and (a.vendor_product_id is not null or a.vendor_product_variant_id is not null))
    or (p_vendor is not null and not exists (
      select 1 from public.vendor_products vp join public.vendor_product_variants vv on vv.vendor_product_id=vp.id
      where vp.id=a.vendor_product_id and vp.product_id=a.product_id and vp.vendor_id=p_vendor
        and vv.id=a.vendor_product_variant_id and vv.variant_id=a.variant_id
    ))
    or exists (select 1 from public.ml_catalog_links l where l.seller_id=p_seller and l.product_id=a.product_id
      and l.ml_item_id not in (p_traditional,p_catalog))
  then return jsonb_build_object('status','conflict'); end if;
  if n>1 then
    if n=2 and not exists (
      select 1 from public.ml_catalog_links l where l.seller_id=p_seller and l.ml_item_id in (p_traditional,p_catalog)
      and (l.product_id is distinct from a.product_id or l.variant_id is distinct from a.variant_id
        or l.vendor_product_id is distinct from a.vendor_product_id
        or l.vendor_product_variant_id is distinct from a.vendor_product_variant_id or l.ml_variation_id is not null)
    ) then return jsonb_build_object('status','already_linked','product_id',a.product_id); end if;
    return jsonb_build_object('status','conflict');
  end if;

  if a.ml_item_id=p_traditional then incoming:=c; incoming_type:='catalog';
  else incoming:=t; incoming_type:='traditional'; end if;
  -- Never overwrite established prices, price rules or local inventory. Incoming links do not enable price sync.
  insert into public.ml_catalog_links (
    product_id,variant_id,vendor_product_id,vendor_product_variant_id,ml_item_id,seller_id,
    listing_type_ml,catalog_product_id,is_primary,sync_stock,sync_price,ml_sku,
    ml_price,ml_currency,ml_status,last_sync_status,last_synced_at
  ) values (
    a.product_id,a.variant_id,a.vendor_product_id,a.vendor_product_variant_id,incoming.ml_item_id,p_seller,
    incoming_type,incoming.catalog_product_id,incoming_type='traditional',a.sync_stock,false,incoming.sku,
    incoming.price,incoming.currency_id,incoming.ml_status,'synced',now()
  );
  update public.ml_catalog_links set listing_type_ml=case when ml_item_id=p_traditional then 'traditional' else 'catalog' end,
    is_primary=(ml_item_id=p_traditional)
    where seller_id=p_seller and ml_item_id in (p_traditional,p_catalog);
  -- Keep the product ID, offer and variant unchanged; switch only the primary ML reference.
  update public.products set ml_item_id=p_traditional
    where id=a.product_id and (ml_item_id is null or ml_item_id in (p_traditional,p_catalog));
  update public.ml_raw_items set status='approved',import_state='linked',updated_at=now()
    where seller_id=p_seller and ml_item_id in (p_traditional,p_catalog);
  insert into public.ml_import_logs(seller_id,action,status,details)
    values (p_seller,'auto_link_traditional_catalog','success',
      jsonb_build_object('product_id',a.product_id,'traditional',p_traditional,'catalog',p_catalog,
        'stock_source','traditional','stock_changed',false,'price_changed',false));
  return jsonb_build_object('status','linked','product_id',a.product_id,'vendor_product_id',a.vendor_product_id);
end;
$$;
revoke all on function public.ml_attach_automatic_pair(text,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.ml_attach_automatic_pair(text,uuid,uuid,text,text) to service_role;
