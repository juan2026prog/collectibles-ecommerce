-- One taxonomy: module settings govern selection/navigation, never delete categories or products.
create table public.category_module_settings (
  module_key text primary key check (module_key in ('tcg-cards','trading-cards-sports-cards','board-games')),
  root_category_id uuid references public.categories(id) on delete restrict,
  publication_enabled boolean not null default false,
  frontend_enabled boolean not null default false
);
insert into public.category_module_settings (module_key, root_category_id)
select k, (select id from public.categories where slug=k limit 1)
from unnest(array['tcg-cards','trading-cards-sports-cards','board-games']) k;

create table public.vendor_category_module_overrides (
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  module_key text not null references public.category_module_settings(module_key) on delete restrict,
  publication_enabled boolean, -- NULL inherits store type/global settings
  primary key (vendor_id, module_key)
);
alter table public.category_module_settings enable row level security;
alter table public.vendor_category_module_overrides enable row level security;
revoke all on public.category_module_settings, public.vendor_category_module_overrides from public, anon, authenticated;
grant select on public.category_module_settings to anon, authenticated;
grant update(publication_enabled, frontend_enabled) on public.category_module_settings to authenticated;
grant select, insert, update on public.vendor_category_module_overrides to authenticated;
grant all on public.category_module_settings, public.vendor_category_module_overrides to service_role;
create policy category_module_public_read on public.category_module_settings for select to anon, authenticated using (true);
create policy category_module_admin_update on public.category_module_settings for update to authenticated
  using ((select public.is_superadmin())) with check ((select public.is_superadmin()));
create policy vendor_category_module_read on public.vendor_category_module_overrides for select to authenticated
  using (vendor_id = (select auth.uid()) or (select public.is_superadmin()));
create policy vendor_category_module_insert on public.vendor_category_module_overrides for insert to authenticated
  with check ((select public.is_superadmin()));
create policy vendor_category_module_update on public.vendor_category_module_overrides for update to authenticated
  using ((select public.is_superadmin())) with check ((select public.is_superadmin()));

-- Restrict new vendor assignments at the database boundary, preserving existing assignments.
-- Invoker security and RLS restrict which vendor overrides can be read.
create or replace function public.check_vendor_specialized_category(p_vendor uuid, p_category uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  module_allowed boolean;
  category_approved boolean;
begin
  if p_category is null or p_vendor is null or auth.uid() is null or public.is_admin() then return; end if;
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
  select coalesce(o.publication_enabled, case when v.store_type='tcg' then true else m.publication_enabled end)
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

create or replace function public.guard_product_category_module()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op='UPDATE' then
    if new.category_id is not distinct from old.category_id and new.vendor_id is not distinct from old.vendor_id then return new; end if;
  end if;
  perform public.check_vendor_specialized_category(new.vendor_id,new.category_id);
  return new;
end $$;

create or replace function public.guard_product_category_junction_module()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare owner_id uuid;
begin
  if tg_op='UPDATE' then
    if new.category_id=old.category_id and new.product_id=old.product_id then return new; end if;
  end if;
  if exists(select 1 from public.product_categories where product_id=new.product_id and category_id=new.category_id) then return new; end if;
  select vendor_id into owner_id from public.products where id=new.product_id;
  perform public.check_vendor_specialized_category(owner_id,new.category_id);
  return new;
end $$;

revoke all on function public.check_vendor_specialized_category(uuid,uuid) from public, anon;
grant execute on function public.check_vendor_specialized_category(uuid,uuid) to authenticated, service_role;
revoke all on function public.guard_product_category_module(), public.guard_product_category_junction_module() from public, anon, authenticated;
create trigger guard_product_category_module before insert or update of category_id,vendor_id on public.products
for each row execute function public.guard_product_category_module();
create trigger guard_product_category_junction_module before insert or update of category_id,product_id on public.product_categories
for each row execute function public.guard_product_category_junction_module();

create or replace function public.set_category_module_settings(p_settings jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare updated_rows integer;
begin
  if not public.is_superadmin() then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  if jsonb_typeof(p_settings) is distinct from 'array' or jsonb_array_length(p_settings) <> 3 then
    raise exception 'INVALID_CATEGORY_MODULE_SETTINGS';
  end if;
  if exists(select 1 from jsonb_array_elements(p_settings) v where
    jsonb_typeof(v->'publication_enabled') is distinct from 'boolean' or
    jsonb_typeof(v->'frontend_enabled') is distinct from 'boolean') then raise exception 'INVALID_CATEGORY_MODULE_SETTINGS'; end if;
  update public.category_module_settings m
  set publication_enabled=(x->>'publication_enabled')::boolean, frontend_enabled=(x->>'frontend_enabled')::boolean
  from jsonb_array_elements(p_settings) x where m.module_key=x->>'module_key';
  get diagnostics updated_rows=row_count;
  if updated_rows<>3 then raise exception 'INCOMPLETE_CATEGORY_MODULE_SETTINGS'; end if;
end $$;
revoke all on function public.set_category_module_settings(jsonb) from public, anon;
grant execute on function public.set_category_module_settings(jsonb) to authenticated;
