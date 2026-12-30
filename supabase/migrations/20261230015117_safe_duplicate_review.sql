-- Duplicate review: authoritative product comparison and atomic, conservative decisions.
-- Existing catalogue rows are not changed by this migration.
create or replace function public.duplicate_review_product(p_id uuid)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'title', p.title, 'slug', p.slug, 'vendor_id', p.vendor_id, 'vendor_store_id', p.vendor_store_id,
    'vendor_name', coalesce(v.store_name, case when p.vendor_id is null then 'Collectibles / catálogo propio' else 'Vendedor sin nombre' end),
    'status', p.status, 'is_active', p.is_active, 'price', p.base_price, 'ml_item_id', p.ml_item_id,
    'thumbnail', (select i.url from public.product_images i where i.product_id=p.id order by i.is_primary desc nulls last,i.sort_order limit 1),
    'skus', coalesce((select jsonb_agg(distinct pv.sku) filter(where pv.sku is not null) from public.product_variants pv where pv.product_id=p.id),'[]'::jsonb),
    'codes', coalesce((select jsonb_agg(distinct trim(a->>'value_name')) filter(where nullif(trim(a->>'value_name'),'') is not null)
      from jsonb_array_elements(case when jsonb_typeof(p.metadata->'attributes')='array' then p.metadata->'attributes' else '[]'::jsonb end) a
      where a->>'id' in ('GTIN','EAN','UPC','ASIN','BARCODE')),'[]'::jsonb),
    'variants', (select count(*) from public.product_variants pv where pv.product_id=p.id),
    'stock', coalesce((select sum(greatest(coalesce(pv.inventory_count,0),0)) from public.product_variants pv where pv.product_id=p.id),0),
    'vendor_stock', coalesce((select sum(greatest(coalesce(vpv.inventory_count,0),0)) from public.vendor_products vp join public.vendor_product_variants vpv on vpv.vendor_product_id=vp.id where vp.product_id=p.id),0),
    'orders', (select count(distinct oi.order_id) from public.order_items oi where oi.product_id=p.id or oi.variant_id in (select id from public.product_variants where product_id=p.id))
  )
  from public.products p left join public.vendors v on v.id=p.vendor_id where p.id=p_id;
$$;
revoke all on function public.duplicate_review_product(uuid) from public, anon, authenticated;

-- Check all real foreign-key dependencies, including variant-linked orders and integrations.
-- Only replaceable catalogue metadata is allowed to cascade; business/history links block.
create or replace function public.duplicate_review_blockers(p_keep uuid,p_discard uuid,p_merge boolean)
returns text[] language plpgsql stable set search_path=public as $$
declare
  a public.products%rowtype; b public.products%rowtype; dep record; found_ref boolean;
  reasons text[] := array[]::text[]; a_stock bigint; b_stock bigint;
begin
  select * into a from public.products where id=p_keep;
  select * into b from public.products where id=p_discard;
  if a.id is null or b.id is null or a.id=b.id then return array['Uno de los productos no está disponible.']; end if;
  if a.vendor_id is distinct from b.vendor_id or a.vendor_store_id is distinct from b.vendor_store_id then
    reasons := array_append(reasons,'Los productos pertenecen a distintos vendedores o tiendas.');
  end if;
  select coalesce(sum(greatest(coalesce(inventory_count,0),0)),0) into a_stock from public.product_variants where product_id=a.id;
  select coalesce(sum(greatest(coalesce(inventory_count,0),0)),0) into b_stock from public.product_variants where product_id=b.id;
  if not p_merge and b_stock>0 then reasons:=array_append(reasons,'El producto a eliminar tiene stock.'); end if;
  if p_merge and a_stock>0 and b_stock>0 then reasons:=array_append(reasons,'Ambos productos tienen stock: revisa el inventario antes de fusionar.'); end if;
  if nullif(btrim(b.ml_item_id),'') is not null then reasons:=array_append(reasons,'El producto a descartar está vinculado a Mercado Libre.'); end if;
  if p_merge and exists(select 1 from public.vendor_products where product_id=a.id) then reasons:=array_append(reasons,'El producto conservado tiene ofertas de vendedores vinculadas.'); end if;
  if p_merge and exists(select 1 from public.ml_catalog_links where product_id=a.id or variant_id in(select id from public.product_variants where product_id=a.id)) then reasons:=array_append(reasons,'El producto conservado tiene publicaciones vinculadas.'); end if;
  if p_merge and nullif(btrim(a.ml_item_id),'') is not null then reasons:=array_append(reasons,'El producto a conservar está vinculado a Mercado Libre.'); end if;
  if exists(select 1 from public.order_items oi where oi.product_id=b.id or oi.variant_id in(select id from public.product_variants where product_id=b.id)) then
    reasons:=array_append(reasons,'El producto a descartar tiene pedidos asociados.');
  end if;
  -- Detect references that would otherwise be lost by ON DELETE CASCADE/SET NULL.
  for dep in
    select c.conrelid::regclass as relation, cl.relname as tbl, att.attname as col, c.confrelid='public.product_variants'::regclass as variant
    from pg_constraint c join pg_class cl on cl.oid=c.conrelid
    join pg_attribute att on att.attrelid=c.conrelid and att.attnum=c.conkey[1]
    where c.contype='f' and cardinality(c.conkey)=1
      and c.confrelid in ('public.products'::regclass,'public.product_variants'::regclass)
      and (c.confrelid='public.product_variants'::regclass or cl.relname not in
        ('product_duplicates','product_variants','product_images','product_categories','product_licenses','product_tags','product_embeddings','quality_engine_logs'))
      and cl.relname<>'order_items'
      and (not p_merge or cl.relname<>'product_slug_redirects')
  loop
    if dep.variant then
      execute format('select exists(select 1 from %s where %I in(select id from public.product_variants where product_id=$1))',dep.relation,dep.col) into found_ref using b.id;
    else
      execute format('select exists(select 1 from %s where %I=$1)',dep.relation,dep.col) into found_ref using b.id;
    end if;
    if found_ref then reasons:=array_append(reasons,'Tiene referencias protegidas: '||dep.tbl||'.'); end if;
  end loop;
  if p_merge and exists(select 1 from public.product_variants x join public.product_variants y on lower(btrim(x.sku))=lower(btrim(y.sku)) where x.product_id=a.id and y.product_id=b.id and nullif(btrim(x.sku),'') is not null) then
    reasons:=array_append(reasons,'Hay variantes con el mismo SKU; revisa el stock antes de fusionar.');
  end if;
  return reasons;
end $$;
revoke all on function public.duplicate_review_blockers(uuid,uuid,boolean) from public, anon, authenticated;

create or replace function public.get_duplicate_review_queue()
returns jsonb language plpgsql stable security definer set search_path=public as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Acceso denegado' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'status',d.status,'reason',d.match_reason,'score',d.match_percentage,'a',public.duplicate_review_product(d.product_id),'b',public.duplicate_review_product(d.related_product_id)) order by d.created_at desc,d.id) from public.product_duplicates d),'[]'::jsonb);
end $$;
revoke all on function public.get_duplicate_review_queue() from public, anon;
grant execute on function public.get_duplicate_review_queue() to authenticated;

create or replace function public.get_duplicate_review(p_dup_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare d public.product_duplicates%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Acceso denegado' using errcode='42501'; end if;
  select * into d from public.product_duplicates where id=p_dup_id;
  if not found then raise exception 'La coincidencia ya no existe. Actualiza la lista.'; end if;
  return jsonb_build_object('id',d.id,'status',d.status,'reason',d.match_reason,'score',d.match_percentage,
    'a',public.duplicate_review_product(d.product_id),'b',public.duplicate_review_product(d.related_product_id),
    'keep_a',jsonb_build_object('delete',public.duplicate_review_blockers(d.product_id,d.related_product_id,false),'merge',public.duplicate_review_blockers(d.product_id,d.related_product_id,true)),
    'keep_b',jsonb_build_object('delete',public.duplicate_review_blockers(d.related_product_id,d.product_id,false),'merge',public.duplicate_review_blockers(d.related_product_id,d.product_id,true)));
end $$;
revoke all on function public.get_duplicate_review(uuid) from public, anon;
grant execute on function public.get_duplicate_review(uuid) to authenticated;

-- Fix the existing RPC's history schema and restrict status transitions.
create or replace function public.update_duplicate_status(p_dup_id uuid,p_status text,p_admin_id uuid,p_action_performed text)
returns void language plpgsql security definer set search_path=public as $$
declare d public.product_duplicates%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Acceso denegado' using errcode='42501'; end if;
  if p_status is null or p_status not in ('confirmado','ignorado','falso_positivo','probable') then raise exception 'Estado no permitido'; end if;
  select * into d from public.product_duplicates where id=p_dup_id for update;
  if not found then raise exception 'Coincidencia no disponible'; end if;
  if d.status not in ('posible','probable','confirmado','ignorado','falso_positivo') then raise exception 'Coincidencia ya resuelta'; end if;
  if d.status=p_status then return; end if;
  update public.product_duplicates set status=p_status,admin_id=auth.uid(),action_performed=p_action_performed,updated_at=now() where id=d.id;
  insert into public.product_duplicate_history(duplicate_id,product_id,related_product_id,action_type,admin_id,details)
    values(d.id,d.product_id,d.related_product_id,case when p_status='probable' then 'detectado' else p_status end,auth.uid(),coalesce(p_action_performed,'Cambio de estado')||' (desde '||d.status||')');
end $$;
revoke all on function public.update_duplicate_status(uuid,text,uuid,text) from public, anon;
grant execute on function public.update_duplicate_status(uuid,text,uuid,text) to authenticated;

create or replace function public.resolve_duplicate_review(p_dup_id uuid,p_keep_id uuid,p_action text)
returns void language plpgsql security definer set search_path=public as $$
declare d public.product_duplicates%rowtype; discard_id uuid; reasons text[]; discarded_slug text; kept_slug text;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Acceso denegado' using errcode='42501'; end if;
  if p_action in ('falso_positivo','ignorado','probable') then
    perform public.update_duplicate_status(p_dup_id,p_action,auth.uid(),'Revisión manual de coincidencia'); return;
  end if;
  if p_action is null or p_action not in ('delete','merge') then raise exception 'Acción no permitida'; end if;
  select * into d from public.product_duplicates where id=p_dup_id;
  if not found or p_keep_id is null or p_keep_id not in(d.product_id,d.related_product_id) then raise exception 'Selecciona el producto que quieres conservar'; end if;
  discard_id:=case when p_keep_id=d.product_id then d.related_product_id else d.product_id end;
  -- Lock in stable order. FK inserts involving these product/variant rows must wait.
  perform id from public.products where id in(p_keep_id,discard_id) order by id for update;
  perform id from public.product_variants where product_id in(p_keep_id,discard_id) order by id for update;
  select * into d from public.product_duplicates where id=p_dup_id for update;
  if not found or d.status not in ('posible','probable','confirmado','ignorado') or not (p_keep_id in(d.product_id,d.related_product_id) and discard_id in(d.product_id,d.related_product_id)) then raise exception 'La coincidencia cambió; actualiza y vuelve a revisar'; end if;
  reasons:=public.duplicate_review_blockers(p_keep_id,discard_id,p_action='merge');
  if cardinality(reasons)>0 then raise exception '%',array_to_string(reasons,' '); end if;
  if p_action='merge' then
    -- Keep variant IDs/inventory, and move images and redirects; never sum stock.
    update public.product_variants set product_id=p_keep_id where product_id=discard_id;
    update public.product_images set product_id=p_keep_id,is_primary=false where product_id=discard_id;
    select slug into kept_slug from public.products where id=p_keep_id;
    update public.product_slug_redirects set product_id=p_keep_id,new_slug=kept_slug where product_id=discard_id;
    select slug into discarded_slug from public.products where id=discard_id;
    if discarded_slug is not null then
      insert into public.product_slug_redirects(old_slug,product_id,new_slug) values(discarded_slug,p_keep_id,kept_slug)
      on conflict(old_slug) do update set product_id=excluded.product_id,new_slug=excluded.new_slug where product_slug_redirects.product_id in(p_keep_id,discard_id);
      if not found then raise exception 'El enlace anterior pertenece a otro producto'; end if;
    end if;
    -- taxonomy_history stores JSON snapshots; retain them unmodified for audit.
  end if;
  -- Detach existing audit rows from cascading duplicate records; preserve both IDs.
  update public.product_duplicate_history set duplicate_id=null where duplicate_id in
    (select id from public.product_duplicates where product_id=discard_id or related_product_id=discard_id);
  insert into public.product_duplicate_history(product_id,related_product_id,action_type,admin_id,details)
    values(p_keep_id,discard_id,case when p_action='merge' then 'fusionado' else 'eliminado' end,auth.uid(),'Conservado: '||p_keep_id||'; descartado: '||discard_id);
  delete from public.products where id=discard_id;
  if not found then raise exception 'No se pudo eliminar el producto seleccionado'; end if;
end $$;
revoke all on function public.resolve_duplicate_review(uuid,uuid,text) from public, anon;
grant execute on function public.resolve_duplicate_review(uuid,uuid,text) to authenticated;

-- Legacy merge clients must also use the validated server-side path.
create or replace function public.merge_products(p_keep_id uuid,p_discard_id uuid)
returns void language plpgsql security definer set search_path=public as $$
declare d uuid;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Acceso denegado' using errcode='42501'; end if;
  select id into d from public.product_duplicates where (product_id=p_keep_id and related_product_id=p_discard_id) or (product_id=p_discard_id and related_product_id=p_keep_id) order by id limit 1;
  if d is null then raise exception 'No hay coincidencia para revisar'; end if;
  perform public.resolve_duplicate_review(d,p_keep_id,'merge');
end $$;
revoke all on function public.merge_products(uuid,uuid) from public, anon;
grant execute on function public.merge_products(uuid,uuid) to authenticated;

-- Manual decisions/history are administrative. Preserve trigger-based detection for legitimate vendor edits.
alter function public.trg_product_duplicates_sync() security definer;
alter function public.trg_product_duplicates_sync() set search_path to public;
alter function public.trg_variant_duplicates_sync() security definer;
alter function public.trg_variant_duplicates_sync() set search_path to public;
revoke all on function public.trg_product_duplicates_sync() from public, anon, authenticated;
revoke all on function public.trg_variant_duplicates_sync() from public, anon, authenticated;
revoke all on function public.recalculate_product_duplicates(uuid) from public, anon, authenticated;
grant execute on function public.recalculate_product_duplicates(uuid) to service_role;
drop policy if exists "Allow all authenticated users access to product_duplicates" on public.product_duplicates;
drop policy if exists "Allow all authenticated users access to product_duplicate_histo" on public.product_duplicate_history;
-- PostgreSQL truncates long policy identifiers to 63 bytes.
drop policy if exists "Allow all authenticated users access to product_duplicate_history" on public.product_duplicate_history;
create policy duplicate_review_admin_access on public.product_duplicates for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy duplicate_review_history_admin_access on public.product_duplicate_history for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
