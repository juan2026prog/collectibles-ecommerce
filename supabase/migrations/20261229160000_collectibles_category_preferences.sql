-- Own-store publishing is independent of vendor defaults.
alter table public.category_module_settings
  add column collectibles_publication_enabled boolean not null default false;
grant update(collectibles_publication_enabled) on public.category_module_settings to authenticated;

create or replace function public.set_collectibles_category_modules(p_settings jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare updated_rows integer;
begin
  if not public.is_superadmin() then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  if jsonb_typeof(p_settings) is distinct from 'array' or jsonb_array_length(p_settings) <> 3 then
    raise exception 'INVALID_CATEGORY_MODULE_SETTINGS';
  end if;
  if exists(select 1 from jsonb_array_elements(p_settings) v where
    jsonb_typeof(v->'publication_enabled') is distinct from 'boolean') then
    raise exception 'INVALID_CATEGORY_MODULE_SETTINGS';
  end if;
  update public.category_module_settings m
  set collectibles_publication_enabled=(x->>'publication_enabled')::boolean
  from jsonb_array_elements(p_settings) x where m.module_key=x->>'module_key';
  get diagnostics updated_rows=row_count;
  if updated_rows<>3 then raise exception 'INCOMPLETE_CATEGORY_MODULE_SETTINGS'; end if;
end $$;
revoke all on function public.set_collectibles_category_modules(jsonb) from public, anon;
grant execute on function public.set_collectibles_category_modules(jsonb) to authenticated;

-- Guard authenticated own-store publication without changing existing vendor or service-role behavior.
create or replace function public.check_vendor_specialized_category(p_vendor uuid, p_category uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  module_allowed boolean;
  category_approved boolean;
begin
  if p_category is null or auth.uid() is null or (p_vendor is not null and public.is_admin()) then return; end if;
  select is_active and status = 'approved' into category_approved
  from public.categories where id = p_category;
  if category_approved is distinct from true then
    raise exception 'CATEGORY_NOT_APPROVED' using errcode='23514';
  end if;
  with recursive ancestors as (
    select c.id,c.parent_id,c.slug,array[c.id] as visited from public.categories c where c.id=p_category
    union all
    select c.id,c.parent_id,c.slug,a.visited || c.id
    from public.categories c join ancestors a on c.id=a.parent_id
    where not c.id=any(a.visited)
  )
  select case when p_vendor is null then m.collectibles_publication_enabled
      else coalesce(o.publication_enabled, case when v.store_type='tcg' then true else m.publication_enabled end) end
    into module_allowed
  from ancestors a join public.category_module_settings m
    on a.id=m.root_category_id or (m.root_category_id is null and a.slug=m.module_key)
  left join public.vendor_category_module_overrides o on o.module_key=m.module_key and o.vendor_id=p_vendor
  left join public.vendors v on v.id=p_vendor
  order by cardinality(a.visited) limit 1;
  if module_allowed is false then
    raise exception 'CATEGORY_MODULE_DISABLED' using errcode='23514';
  end if;
end $$;
