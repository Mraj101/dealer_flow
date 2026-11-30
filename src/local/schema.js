// One spec drives the SQLite tables and the phone <-> Supabase conversion.
// kinds: text | int | money | bool | ts
// ORDER matters for pushing: parents before children.

const common = [
  ['id', 'text'], ['user_id', 'text'],
]
const tail = [
  ['status', 'bool'], ['created_at', 'ts'], ['updated_at', 'ts'], ['deleted_at', 'ts'],
]

// The tables exactly as SCHEMA_V1 creates them. FROZEN: phones already have these, so never
// change this object. To change a table, give TABLES a new spec and add a migration step.
const V1_TABLES = {
  products: [
    ...common, ['name', 'text'], ['pieces_per_carton', 'int'],
    ['unit_buy_price', 'money'], ['unit_mrp', 'money'], ...tail,
  ],
  shops: [...common, ['name', 'text'], ['area', 'text'], ['phone', 'text'], ...tail],
  company_payments: [
    ...common, ['pay_date', 'text'], ['amount', 'money'], ['note', 'text'], ...tail,
  ],
  receipts: [
    ...common, ['receive_date', 'text'], ['memo_no', 'text'], ['memo_amount', 'money'],
    ['driver_name', 'text'], ['driver_paid', 'money'], ['note', 'text'], ...tail,
  ],
  sales: [
    ...common, ['shop_id', 'text'], ['sale_date', 'text'], ['paid_amount', 'money'],
    ['bill_amount', 'money'], ['cancelled_at', 'ts'], ...tail,
  ],
  payments: [
    ...common, ['shop_id', 'text'], ['amount', 'money'], ['pay_date', 'text'], ...tail,
  ],
  receipt_items: [
    ...common, ['receipt_id', 'text'], ['product_id', 'text'], ['memo_qty_pieces', 'int'],
    ['received_qty_pieces', 'int'], ['unit_buy_price', 'money'], ...tail,
  ],
  sale_items: [
    ...common, ['sale_id', 'text'], ['product_id', 'text'], ['qty_pieces', 'int'],
    ['unit_sell_price', 'money'], ['unit_buy_price', 'money'], ...tail,
  ],
}

// areas (supabase 10), as SCHEMA_V2 creates it. FROZEN like V1_TABLES.
const V2_AREAS = [...common, ['area_code', 'text'], ['area_name', 'text'], ...tail]

// shop_areas (supabase 11), as SCHEMA_V3 creates it. FROZEN like V1_TABLES.
const V3_SHOP_AREAS = [...common, ['shop_id', 'text'], ['area_id', 'text'], ...tail]

// sales after SCHEMA_V4 (supabase 12): + shop_area_id, the area link active when the sale was made.
const V4_SALES = [...V1_TABLES.sales, ['shop_area_id', 'text']]

// The current tables, in push order: a shop_areas row goes after its area and its shop,
// and a sale after the shop_areas row it points to.
export const TABLES = {
  products: V1_TABLES.products,
  areas: V2_AREAS,
  shops: V1_TABLES.shops,
  shop_areas: V3_SHOP_AREAS,
  company_payments: V1_TABLES.company_payments,
  receipts: V1_TABLES.receipts,
  sales: V4_SALES,
  payments: V1_TABLES.payments,
  receipt_items: V1_TABLES.receipt_items,
  sale_items: V1_TABLES.sale_items,
}

export const TABLE_ORDER = Object.keys(TABLES)

const SQL_TYPE = { text: 'text', ts: 'text', int: 'integer', money: 'integer', bool: 'integer' }

const tableSql = (name, columns) => `
create table ${name} (
  ${columns.map(([c, k]) => `${c} ${SQL_TYPE[k]}${c === 'id' ? ' primary key' : ''}`).join(',\n  ')},
  _dirty integer not null default 0,  -- changed on the phone, not yet sent
  _ver   integer not null default 0,  -- bumped on every local change
  _error text                         -- why the server rejected it, if it did
);
create index ${name}_dirty_idx on ${name} (_dirty) where _dirty = 1;`

// Same logic as the Postgres views / functions (supabase 08), in SQLite.
export const SCHEMA_V1 = `
${Object.entries(V1_TABLES).map(([name, cols]) => tableSql(name, cols)).join('\n')}

create index sales_shop_idx on sales (shop_id);
create index sales_date_idx on sales (sale_date);
create index sale_items_sale_idx on sale_items (sale_id);
create index sale_items_product_idx on sale_items (product_id);
create index payments_shop_idx on payments (shop_id);
create index payments_date_idx on payments (pay_date);
create index receipt_items_receipt_idx on receipt_items (receipt_id);
create index receipt_items_product_idx on receipt_items (product_id);
create unique index shops_name_area_uq
  on shops (lower(name), lower(coalesce(area, ''))) where deleted_at is null;

create table _meta (key text primary key, value text);

create view sales_summary as
select
  x.id, x.shop_id, x.sale_date, x.paid_amount, x.cost, x.total,
  case when x.total is not null then x.total - x.paid_amount
       else max(x.cost - x.paid_amount, 0) end as due,
  case when x.total is not null then x.total - x.cost
       else max(x.paid_amount - x.cost, 0) end as profit
from (
  select
    s.id, s.shop_id, s.sale_date, s.paid_amount,
    -- cost is rounded to 2 decimals like the server's numeric(12,2)
    cast(round(coalesce(sum(i.qty_pieces * i.unit_buy_price), 0) / 100.0) * 100 as integer) as cost,
    coalesce(
      s.bill_amount,
      case when count(i.id) = count(i.unit_sell_price)
           then coalesce(sum(i.qty_pieces * i.unit_sell_price), 0) end
    ) as total
  from sales s
  left join sale_items i on i.sale_id = s.id and i.deleted_at is null
  where s.cancelled_at is null and s.deleted_at is null
  group by s.id
) x;

create view shop_balances as
select
  sh.id as shop_id,
  coalesce((select sum(ss.due) from sales_summary ss where ss.shop_id = sh.id), 0)
  - coalesce((select sum(p.amount) from payments p
              where p.shop_id = sh.id and p.deleted_at is null and p.status = 1), 0) as balance
from shops sh
where sh.deleted_at is null;

create view product_stock as
select
  p.id as product_id,
  coalesce((select sum(ri.received_qty_pieces)
            from receipt_items ri
            join receipts r on r.id = ri.receipt_id and r.deleted_at is null
            where ri.product_id = p.id and ri.deleted_at is null), 0) as received_pieces,
  coalesce((select sum(si.qty_pieces)
            from sale_items si
            join sales s on s.id = si.sale_id and s.deleted_at is null and s.cancelled_at is null
            where si.product_id = p.id and si.deleted_at is null), 0) as sold_pieces
from products p
where p.deleted_at is null;

create view receipts_summary as
select
  r.id, r.receive_date, r.memo_no, r.memo_amount, r.driver_name, r.driver_paid, r.note,
  coalesce(sum(max(i.memo_qty_pieces - i.received_qty_pieces, 0)), 0) as short_pieces,
  cast(round(coalesce(sum(max(i.memo_qty_pieces - i.received_qty_pieces, 0) * i.unit_buy_price), 0)
             / 100.0) * 100 as integer) as short_value
from receipts r
left join receipt_items i on i.receipt_id = r.id and i.deleted_at is null
where r.deleted_at is null
group by r.id;

create view company_balance as
select
  coalesce((select sum(amount) from company_payments where deleted_at is null), 0) as paid,
  coalesce((select sum(memo_amount) from receipts where deleted_at is null), 0) as charged,
  coalesce((select sum(amount) from company_payments where deleted_at is null), 0)
  - coalesce((select sum(memo_amount) from receipts where deleted_at is null), 0) as balance;
`

// Area master (supabase 10). Codes are never reused, names are unique among areas not deleted.
export const SCHEMA_V2 = `
${tableSql('areas', V2_AREAS)}
create unique index areas_code_uq on areas (area_code);
create unique index areas_name_uq on areas (lower(area_name)) where deleted_at is null;
`

// Shop <-> area map (supabase 11). One active link per shop; old links stay, soft-deleted.
export const SCHEMA_V3 = `
${tableSql('shop_areas', V3_SHOP_AREAS)}
create unique index shop_areas_one_per_shop on shop_areas (shop_id) where deleted_at is null;
create index shop_areas_area_idx on shop_areas (area_id);
`

// Each sale remembers its area link (supabase 12). Old sales get it from the server's backfill.
export const SCHEMA_V4 = `
alter table sales add column shop_area_id text;
create index sales_shop_area_idx on sales (shop_area_id);
`

// Add a step when the schema changes; db.js runs the steps after the stored version.
// Never edit a step that has shipped: phones that ran it won't run it again.
export const MIGRATIONS = [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4]
