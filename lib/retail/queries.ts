/**
 * All SQL queries this application can run against the retailer's Postgres.
 *
 * Every function here is a parameterized SELECT. Nothing in this app writes
 * to the retailer's database, and keeping all SQL in one file makes security
 * review straightforward.
 */

export type Rows = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface StoreRow {
  id: string;
  name: string;
  region: string;
  city: string;
  state: string;
}

export interface ProductMatch {
  sku: string;
  name: string;
  brand: string;
  category: string;
  description: string;
  variants: { variantSku: string; size: string; width: string; color: string }[];
}

export interface AvailabilityRow {
  variantSku: string;
  size: string;
  width: string;
  color: string;
  storeId: string;
  storeName: string;
  city: string;
  region: string;
  onHand: number;
  reserved: number;
  available: number;
}

export interface PriceRow {
  sku: string;
  productName: string;
  region: string;
  priceCents: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  isPromotional: boolean;
}

export interface OrderRow {
  id: string;
  email: string;
  status: string;
  placedAt: string;
  shipEta: string | null;
  storeName: string | null;
  tracking: string | null;
  items: {
    variantSku: string;
    productName: string;
    size: string;
    width: string;
    quantity: number;
    unitCentsCharged: number;
  }[];
}

/** Lists all stores and their pricing region (for mapping a city to a region). */
export async function listStores(rows: Rows): Promise<StoreRow[]> {
  return rows<StoreRow>(
    `select id, name, region, city, state from stores order by name`,
  );
}

/** Splits a search query into normalized terms so plurals like "runners" match "Runner". */
function searchTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
    .slice(0, 12);
}

/** Searches the product catalog by keyword or SKU and returns matching variants. */
export async function findProducts(
  rows: Rows,
  query: string,
): Promise<ProductMatch[]> {
  const terms = searchTerms(query);
  if (terms.length === 0) return [];

  const haystack =
    "lower(name || ' ' || brand || ' ' || category || ' ' || description || ' ' || sku)";
  const where = terms.map((_, i) => `${haystack} like $${i + 1}`).join(" and ");

  const products = await rows<Omit<ProductMatch, "variants">>(
    `select sku, name, brand, category, description
       from products
      where ${where}
      order by name`,
    terms.map((t) => `%${t}%`),
  );
  if (products.length === 0) return [];

  const skus = products.map((p) => p.sku);
  const placeholders = skus.map((_, i) => `$${i + 1}`).join(", ");
  const variants = await rows<{
    sku: string;
    variant_sku: string;
    size: string;
    width: string;
    color: string;
  }>(
    `select sku, variant_sku, size, width, color
       from variants
      where sku in (${placeholders})
      order by sku, size, width`,
    skus,
  );

  return products.map((p) => ({
    ...p,
    variants: variants
      .filter((v) => v.sku === p.sku)
      .map((v) => ({
        variantSku: v.variant_sku,
        size: v.size,
        width: v.width,
        color: v.color,
      })),
  }));
}

/**
 * Checks per-store inventory.
 * Computes `available = max(0, on_hand - reserved)` so reserved units are never promised.
 */
export async function checkAvailability(
  rows: Rows,
  args: { sku?: string; variantSku?: string; size?: string; width?: string; storeId?: string },
): Promise<AvailabilityRow[]> {
  const r = await rows<{
    variant_sku: string;
    size: string;
    width: string;
    color: string;
    store_id: string;
    store_name: string;
    city: string;
    region: string;
    on_hand: number;
    reserved: number;
  }>(
    `select v.variant_sku, v.size, v.width, v.color,
            s.id as store_id, s.name as store_name, s.city, s.region,
            i.on_hand, i.reserved
       from inventory i
       join variants v on v.variant_sku = i.variant_sku
       join stores   s on s.id = i.store_id
      where ($1::text is null or v.sku = $1)
        and ($2::text is null or v.variant_sku = $2)
        and ($3::text is null or v.size  = $3)
        and ($4::text is null or v.width = $4)
        and ($5::text is null or s.id    = $5)
      order by v.variant_sku, s.name`,
    [
      args.sku ?? null,
      args.variantSku ?? null,
      args.size ?? null,
      args.width ?? null,
      args.storeId ?? null,
    ],
  );

  return r.map((x) => ({
    variantSku: x.variant_sku,
    size: x.size,
    width: x.width,
    color: x.color,
    storeId: x.store_id,
    storeName: x.store_name,
    city: x.city,
    region: x.region,
    onHand: x.on_hand,
    reserved: x.reserved,
    available: Math.max(0, x.on_hand - x.reserved),
  }));
}

/**
 * Looks up the effective-dated price for a product in a given region on a given date.
 * Accepts either a product SKU or a variant SKU (resolved via subquery).
 */
export async function getPrice(
  rows: Rows,
  args: { sku: string; region: string; asOf: string },
): Promise<PriceRow[]> {
  const r = await rows<{
    sku: string;
    product_name: string;
    region: string;
    price_cents: number;
    effective_from: string | Date;
    effective_to: string | Date | null;
  }>(
    `select p.sku, pr.name as product_name, p.region, p.price_cents,
            p.effective_from, p.effective_to
       from prices p
       join products pr on pr.sku = p.sku
      where p.sku = coalesce(
              (select v.sku from variants v where v.variant_sku = $1), $1)
        and p.region = $2
        and p.effective_from <= $3::date
        and (p.effective_to is null or p.effective_to >= $3::date)
      order by p.effective_from desc`,
    [args.sku, args.region, args.asOf],
  );

  return r.map((x) => ({
    sku: x.sku,
    productName: x.product_name,
    region: x.region,
    priceCents: x.price_cents,
    effectiveFrom: isoDate(x.effective_from),
    effectiveTo: x.effective_to === null ? null : isoDate(x.effective_to),
    isPromotional: x.effective_to !== null,
  }));
}

/**
 * Looks up one order scoped strictly to both orderId and the signed-in email.
 * The email comes from the server session cookie, never from model input.
 */
export async function getOrder(
  rows: Rows,
  args: { orderId: string; email: string },
): Promise<OrderRow | null> {
  const [order] = await rows<{
    id: string;
    email: string;
    status: string;
    placed_at: string | Date;
    ship_eta: string | Date | null;
    store_name: string | null;
    tracking: string | null;
  }>(
    `select o.id, o.email, o.status, o.placed_at, o.ship_eta,
            s.name as store_name, o.tracking
       from orders o
       left join stores s on s.id = o.store_id
      where o.id = $1 and lower(o.email) = lower($2)`,
    [args.orderId, args.email],
  );
  if (!order) return null;

  const items = await rows<{
    variant_sku: string;
    product_name: string;
    size: string;
    width: string;
    quantity: number;
    unit_cents: number;
  }>(
    `select oi.variant_sku, p.name as product_name, v.size, v.width,
            oi.quantity, oi.unit_cents
       from order_items oi
       join variants v on v.variant_sku = oi.variant_sku
       join products p on p.sku = v.sku
      where oi.order_id = $1
      order by p.name`,
    [args.orderId],
  );

  return {
    id: order.id,
    email: order.email,
    status: order.status,
    placedAt: new Date(order.placed_at).toISOString(),
    shipEta: order.ship_eta === null ? null : isoDate(order.ship_eta),
    storeName: order.store_name,
    tracking: order.tracking,
    items: items.map((i) => ({
      variantSku: i.variant_sku,
      productName: i.product_name,
      size: i.size,
      width: i.width,
      quantity: i.quantity,
      unitCentsCharged: i.unit_cents,
    })),
  };
}

/** Lists all orders belonging to the signed-in customer, newest first. */
export async function listOrdersForEmail(
  rows: Rows,
  email: string,
): Promise<
  { id: string; status: string; placedAt: string; shipEta: string | null; itemCount: number }[]
> {
  const r = await rows<{
    id: string;
    status: string;
    placed_at: string | Date;
    ship_eta: string | Date | null;
    item_count: number;
  }>(
    `select o.id, o.status, o.placed_at, o.ship_eta,
            count(oi.variant_sku)::int as item_count
       from orders o
       left join order_items oi on oi.order_id = o.id
      where lower(o.email) = lower($1)
      group by o.id, o.status, o.placed_at, o.ship_eta
      order by o.placed_at desc`,
    [email],
  );

  return r.map((x) => ({
    id: x.id,
    status: x.status,
    placedAt: new Date(x.placed_at).toISOString(),
    shipEta: x.ship_eta === null ? null : isoDate(x.ship_eta),
    itemCount: x.item_count,
  }));
}

function isoDate(value: string | Date): string {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10);
}

/** Formats integer cents as a dollar string so the model never does currency math. */
export function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
