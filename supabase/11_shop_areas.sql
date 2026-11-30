-- Dealer App: step 11 (shop <-> area map)
-- shop_areas: which area (supabase 10) each shop belongs to.
-- A shop has at most ONE active link. Moving a shop soft-deletes its old link and adds a
-- new one, so the history stays. shops.area (the old free text) is left exactly as it is.
--
-- Run ONCE in the Supabase SQL editor, after 10, and BEFORE installing the app
-- version that has shop_areas (that version syncs this table).

begin;

create table shop_areas (
  id         uuid primary key default gen_random_uuid(),  -- made on the phone, so it works offline
  user_id    uuid default auth.uid(),
  shop_id    uuid not null references shops(id),
  area_id    uuid not null references areas(id),
  status     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz                                   -- soft delete: empty = not deleted
);

-- one active area per shop
create unique index shop_areas_one_per_shop on shop_areas (shop_id) where deleted_at is null;
create index shop_areas_area_idx on shop_areas (area_id);

-- sync reads changes in (updated_at, id) order
create index shop_areas_sync_idx on shop_areas (updated_at, id);

-- updated_at + RLS (same pattern as the other tables)
create trigger shop_areas_set_updated_at before update on shop_areas
  for each row execute function set_updated_at();

alter table shop_areas enable row level security;
create policy "own rows" on shop_areas for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- the app (logged-in users) may read and write it; the policy above still limits each user to own rows
grant select, insert, update, delete on table shop_areas to authenticated;

commit;

-- let the API see the new table right away
notify pgrst, 'reload schema';
