-- The retailer's system of record.
--
-- This stands in for RDS Postgres inside their VPC. It is deliberately NOT a
-- Vercel-hosted database: the whole premise of the design is that the data
-- does not move, so the demo would be arguing against itself if the data
-- lived on the same platform as the application.
--
-- Shape is small but real. Regional pricing and per-store inventory are here
-- because they are the two things a shopping assistant gets wrong when it is
-- allowed to guess: a price that is right in one region is wrong in another,
-- and "in stock" means nothing without a store.

create table if not exists stores (
  id          text primary key,
  name        text not null,
  region      text not null,          -- pricing region, not geography
  city        text not null,
  state       text not null
);

create table if not exists products (
  sku         text primary key,
  name        text not null,
  brand       text not null,
  category    text not null,
  description text not null
);

-- Size and width are separate columns rather than one "variant" string
-- because customers ask for them separately ("a 10 wide").
create table if not exists variants (
  variant_sku text primary key,
  sku         text not null references products(sku),
  size        text not null,
  width       text not null,
  color       text not null
);

create table if not exists inventory (
  variant_sku text not null references variants(variant_sku),
  store_id    text not null references stores(id),
  on_hand     integer not null default 0,
  reserved    integer not null default 0,
  primary key (variant_sku, store_id)
);

-- Prices are effective-dated and per region. A promotion is a row with an end
-- date, not an edit, which is why "what does it cost" is a query and not a
-- lookup -- and why the assistant must never answer it from memory.
create table if not exists prices (
  sku            text not null references products(sku),
  region         text not null,
  price_cents    integer not null,
  effective_from date not null,
  effective_to   date,
  primary key (sku, region, effective_from)
);

create table if not exists orders (
  id          text primary key,
  email       text not null,
  status      text not null,          -- placed | picking | shipped | delivered | cancelled
  placed_at   timestamptz not null,
  ship_eta    date,
  store_id    text references stores(id),
  tracking    text
);

create table if not exists order_items (
  order_id    text not null references orders(id),
  variant_sku text not null references variants(variant_sku),
  quantity    integer not null,
  unit_cents  integer not null,       -- the price AT TIME OF ORDER, not today's
  primary key (order_id, variant_sku)
);

create index if not exists idx_inventory_store on inventory(store_id);
create index if not exists idx_prices_lookup on prices(sku, region);
create index if not exists idx_orders_email on orders(lower(email));
