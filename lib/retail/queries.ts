/**
 * Every question the assistant can ask the retailer's database.
 *
 * These are plain functions, not methods on a connection. Each one takes a
 * `rows` function as its first argument and gets its own SQL run through it.
 * That indirection buys two things:
 *
 *   1. The tests run the SAME queries the production app runs, against
 *      Postgres-in-WASM, with no server and no Docker. A query that is only
 *      exercised through a live database and a language model is a query
 *      nobody tests.
 *   2. There is exactly one place that talks SQL. The tool layer above cannot
 *      smuggle in a query of its own, and a reviewer can read the complete
 *      list of things this application is able to ask in one file.
 *
 * Everything here is a SELECT. There is no function in this file that writes.
 *
 * `asOf` is a parameter rather than `current_date` on purpose. Prices are
 * effective-dated, so "what does it cost" has no answer without a date, and a
 * date that comes from the caller is a date a test can pin.
 */

/** The one thing a database has to be able to do for this file. */
export type Rows = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

/* ---- shapes handed back to the model ----------------------------------- */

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
  /** What a customer can actually buy. Reserved stock is already spoken for. */
  available: number;
}

export interface PriceRow {
  sku: string;
  productName: string;
  region: string;
  priceCents: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** True when this price has an end date, i.e. it is a promotion, not the list price. */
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
    /** What was charged at the time of the order. Not today's price. */
    unitCentsCharged: number;
  }[];
}

/* ---- stores ------------------------------------------------------------ */

/**
 * Stores and the pricing region each one belongs to.
 *
 * The assistant needs this before it can answer a price question, because a
 * customer says "Austin" and the price table says "south". Without this the
 * model has to guess the mapping, and guessing the mapping is guessing the
 * price.
 */
export async function listStores(rows: Rows): Promise<StoreRow[]> {
  return rows<StoreRow>(
    `select id, name, region, city, state from stores order by name`,
  );
}

/* ---- catalog ----------------------------------------------------------- */

/**
 * Free-text catalog search, with each product's variants attached.
 *
 * Every word has to match, somewhere in the product's searchable text. The
 * obvious spelling is one `ilike '%the whole phrase%'`, and it was what this
 * did until a customer question broke it: the catalog holds "Ridgeline Trail
 * Runner" and a person asks for "Ridgeline trail runners", so the phrase
 * match found nothing and the assistant correctly reported that the retailer
 * does not carry it. Correct, grounded, and wrong, which is the worst kind of
 * answer this design can produce. A tool that is too literal makes the model
 * look like it is hallucinating an absence.
 *
 * So the query is split into words and each one is matched independently,
 * with a trailing "s" trimmed off so a plural finds a singular. Crude
 * stemming, and enough for a catalog this size. In the real deployment this
 * call is the retailer's existing search service, which has spent years on
 * this problem -- the point of the demo is that the assistant asks the system
 * of record rather than which engine answers. The lesson that survives the
 * swap is that a grounded assistant is only as honest as its worst tool.
 */
function searchTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
    // "runners" finds "Runner". Not a stemmer, and not pretending to be one.
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
    // Bounded so a long question cannot build an unbounded statement.
    .slice(0, 12);
}

export async function findProducts(
  rows: Rows,
  query: string,
): Promise<ProductMatch[]> {
  const terms = searchTerms(query);
  if (terms.length === 0) return [];

  // One clause per word, ANDed: "rain shell" must match both, so it does not
  // also return every product whose description mentions rain. The text is
  // concatenated once rather than repeating five ilike tests per word.
  const haystack =
    "lower(name || ' ' || brand || ' ' || category || ' ' || " +
    "description || ' ' || sku)";
  const where = terms.map((_, i) => `${haystack} like $${i + 1}`).join(" and ");

  const products = await rows<Omit<ProductMatch, "variants">>(
    `select sku, name, brand, category, description
       from products
      where ${where}
      order by name`,
    terms.map((t) => `%${t}%`),
  );
  if (products.length === 0) return [];

  // An explicit $1,$2,... list rather than `= any($1)`. Array parameters
  // need the driver to infer an array type, and the two drivers this file
  // runs against do not agree about that. Numbered placeholders are boring
  // and portable, and the list is bounded by the catalog.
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

/* ---- inventory --------------------------------------------------------- */

/**
 * Where a product is in stock, optionally narrowed to a size, a width, or one
 * store.
 *
 * Returns every store row including the zeroes. "Not in Denver" is an answer
 * a customer needs, and dropping the empty rows would leave the model to
 * infer absence from a short list -- which is how an assistant ends up saying
 * "I don't see it" about a store it was never told about.
 *
 * `available` is on_hand minus reserved, computed here rather than left to
 * the model. Reserved stock belongs to somebody else's order, and selling the
 * same pair twice is a worse failure than saying no.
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

/* ---- pricing ----------------------------------------------------------- */

/**
 * The price in force in one region on one date.
 *
 * This is the query the whole demo hangs on. A promotion is a row with an end
 * date rather than an edit to the old row, so the price table contains rows
 * that are true, rows that were true, and rows that will be true. Picking the
 * live one is a date comparison, and an assistant answering from the training
 * data or from last month's catalog export gets it wrong without knowing.
 *
 * At most one row per (sku, region) can satisfy this predicate if the data is
 * sane. The caller gets a list anyway, so overlapping rows show up as a
 * detectable problem instead of a silently chosen winner.
 *
 * The sku argument accepts either a product SKU or a variant SKU. Prices are
 * per product, and the tool schema says so, but an order line carries the
 * variant SKU and a model that has just read one passes it straight through.
 * That is what happened on the deployed demo: a price lookup for
 * JK-7781-MD-R returned nothing, and the assistant then correctly refused to
 * guess a price it could not read. Resolving the variant here costs a
 * subquery and no extra round trip, and leaves the model nothing to
 * remember. An unknown sku still returns no rows.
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

/* ---- orders ------------------------------------------------------------ */

/**
 * One order, its line items, and what each line was actually charged.
 *
 * Both the order id and the email are required, and both must match the same
 * row. That is the authorization check, and it lives in the WHERE clause.
 *
 * It matters that it lives there. The model decides when to call this, driven
 * by text a member of the public typed, so "ask the model nicely to verify
 * the customer first" is not a control. A caller who supplies an id without
 * the matching email gets no row, whatever the conversation said.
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

/**
 * Every order belonging to one customer, newest first.
 *
 * Takes an email because the caller above it takes it from an authenticated
 * session. There is no variant of this function that returns orders for
 * "whoever the model said", which is the whole point of the signature.
 */
export async function listOrdersForEmail(
  rows: Rows,
  email: string,
): Promise<{ id: string; status: string; placedAt: string; shipEta: string | null; itemCount: number }[]> {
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

/* ---- helpers ----------------------------------------------------------- */

/**
 * Postgres `date` arrives as a Date from one driver and a string from
 * another. Both become a plain YYYY-MM-DD, because handing the model a
 * timestamp with a timezone on it invites it to reason about the timezone.
 */
function isoDate(value: string | Date): string {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10);
}

/** Cents to dollars, for display. The model is never asked to divide by 100. */
export function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
