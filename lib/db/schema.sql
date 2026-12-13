-- Retailer system of record (stands in for private VPC RDS Postgres).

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

-- Size and width are separate columns so queries can filter on both (e.g. "10 wide").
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

-- Effective-dated regional pricing. Promotions are date-bounded rows.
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
