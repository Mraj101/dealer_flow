-- Dealer App: step 12 (each sale remembers its area)
-- sales.shop_area_id = the shop_areas link (supabase 11) that was active when the sale was made.
-- If a shop later moves to another area, its old sales stay in the area they were made in.
--
-- Run ONCE in the Supabase SQL editor, after 11 AND after the shops are linked
-- (area-map-seed.sql), BEFORE installing the app version that sends shop_area_id.
-- Nobody should be entering sales while it runs.

begin;

alter table sales add column shop_area_id uuid references shop_areas(id);
create index sales_shop_area_idx on sales (shop_area_id);

-- existing sales: the area their shop is in now
update sales s
set shop_area_id = sa.id
from shop_areas sa
where sa.shop_id = s.shop_id
  and sa.deleted_at is null
  and s.shop_area_id is null;

commit;

-- let the API see the new column right away
notify pgrst, 'reload schema';

-- check: sales whose shop has no area (should be 0 if every shop is linked)
select count(*) filter (where shop_area_id is null) as sales_without_area,
       count(*) as sales
from sales where deleted_at is null;
