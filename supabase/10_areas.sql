-- Dealer App: step 10 (area master)
-- areas: the clean list of areas that shops will be grouped by. Each area gets a code
-- A001, A002 ... that is never reused (not even after the area is deleted).
-- Shops are NOT linked yet: shops.area (the old free text) is left exactly as it is.
--
-- Run ONCE in the Supabase SQL editor, after 09, and BEFORE installing the app
-- version that has areas (that version syncs this table).

begin;

create table areas (
  id         uuid primary key default gen_random_uuid(),  -- made on the phone, so it works offline
  user_id    uuid default auth.uid(),
  area_code  varchar(20)  not null check (area_code ~ '^A[0-9]{3,}$'),
  -- one standard Unicode form, so the same Bangla word always matches (ড় / য় can be typed two ways)
  area_name  varchar(100) not null check (btrim(area_name) <> '' and area_name is nfc normalized),
  status     boolean not null default true,                -- active / inactive
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz                                   -- soft delete: empty = not deleted
);

-- a code belongs to one area forever; a name only has to be unique among areas not deleted
create unique index areas_code_uq on areas (user_id, area_code);
create unique index areas_name_uq on areas (user_id, lower(area_name)) where deleted_at is null;

-- sync reads changes in (updated_at, id) order
create index areas_sync_idx on areas (updated_at, id);

-- updated_at + RLS (same pattern as the other tables)
create trigger areas_set_updated_at before update on areas
  for each row execute function set_updated_at();

alter table areas enable row level security;
create policy "own rows" on areas for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- the app (logged-in users) may read and write it; the policy above still limits each user to own rows
grant select, insert, update, delete on table areas to authenticated;

commit;

-- let the API see the new table right away
notify pgrst, 'reload schema';
