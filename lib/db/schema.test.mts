/**
 * Runs the schema and the seed against a real Postgres and checks that the
 * interesting cases are actually in the data.
 *
 *   npm test
 *
 * PGlite is Postgres compiled to WASM, running in this process. No Docker, no
 * server, no fixture database to keep alive -- which means this runs in CI
 * and on a laptop with nothing installed, so it will actually get run.
 *
 * What is being tested is not "does Postgres work". It is that the demo's
 * premises are true in the data rather than true in a prompt: if the wide 10
 * is in stock everywhere, the inventory question proves nothing; if the
 * promotion is not effective-dated, the pricing question proves nothing. An
 * assistant can only be grounded in facts that exist.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const db = new PGlite();
for (const file of ["schema.sql", "seed.sql"]) {
  await db.exec(await readFile(new URL(file, import.meta.url), "utf8"));
}

let failed = 0;
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(`      ${(err as Error).message.split("\n")[0]}`);
  }
}

const rows = async <T,>(q: string, p: unknown[] = []) =>
  (await db.query<T>(q, p)).rows;

/* ---- the schema loads and the seed lands ------------------------------- */

await check("every table is populated", async () => {
  const [c] = await rows<Record<string, number>>(`
    select (select count(*)::int from stores) as stores,
           (select count(*)::int from products) as products,
           (select count(*)::int from variants) as variants,
           (select count(*)::int from inventory) as inventory,
           (select count(*)::int from prices) as prices,
           (select count(*)::int from orders) as orders,
           (select count(*)::int from order_items) as items
  `);
  assert.equal(c!.stores, 3);
  assert.equal(c!.products, 3);
  assert.equal(c!.variants, 7);
  assert.equal(c!.orders, 3);
  assert.ok(c!.inventory > 0 && c!.prices > 0 && c!.items > 0);
});

/* ---- the demo's premises are true in the data -------------------------- */

// The whole inventory question depends on this being stocked in exactly one
// store. If a later seed edit spreads it around, the demo quietly stops
// demonstrating anything and this test is the only thing that would say so.
await check("the wide 10 is in stock in Austin and nowhere else", async () => {
  const r = await rows<{ store_id: string; on_hand: number }>(
    `select store_id, on_hand from inventory
      where variant_sku = 'TR-4410-100-W' and on_hand > 0`,
  );
  assert.equal(r.length, 1);
  assert.equal(r[0]!.store_id, "atx-01");
});

// $140 in the south, $145 in the mountain region. An assistant that answers
// "what does it cost" without asking where cannot be right twice.
await check("the trail runner costs different money by region", async () => {
  const r = await rows<{ region: string; price_cents: number }>(
    `select region, price_cents from prices
      where sku = 'TR-4410' and effective_to is null order by region`,
  );
  const byRegion = Object.fromEntries(r.map((x) => [x.region, x.price_cents]));
  assert.equal(byRegion["south"], 14000);
  assert.equal(byRegion["mountain"], 14500);
});

// Two overlapping-looking rows, one ended and one live. The query that reads
// price has to pick by date, not by "the last row".
await check("the shell has exactly one live southern price today", async () => {
  const r = await rows<{ price_cents: number }>(
    `select price_cents from prices
      where sku = 'JK-7781' and region = 'south'
        and effective_from <= date '2026-12-04'
        and (effective_to is null or effective_to >= date '2026-12-04')`,
  );
  assert.equal(r.length, 1);
  assert.equal(r[0]!.price_cents, 27900);
});

// "Why was I charged more than it says now" is a real support call, so the
// order has to remember its own price.
await check("an order remembers what it was charged, not today's price", async () => {
  const [r] = await rows<{ unit_cents: number }>(
    `select unit_cents from order_items
      where order_id = 'SO-558201' and variant_sku = 'JK-7781-MD-R'`,
  );
  assert.equal(r!.unit_cents, 31900);
});

await check("one customer has both a shipped and an in-flight order", async () => {
  const r = await rows<{ status: string }>(
    `select status from orders where lower(email) = 'dana.reyes@example.com'
      order by placed_at`,
  );
  assert.deepEqual(r.map((x) => x.status), ["shipped", "picking"]);
});

/* ---- availability is on-hand minus reserved ---------------------------- */

// Reserved stock is already somebody else's. Telling a customer it is
// available is how you sell the same pair twice.
await check("reserved stock is not available stock", async () => {
  const [r] = await rows<{ on_hand: number; reserved: number }>(
    `select on_hand, reserved from inventory
      where variant_sku = 'JK-7781-MD-R' and store_id = 'atx-01'`,
  );
  assert.equal(r!.on_hand - r!.reserved, 0);
});

await db.close();
console.log(failed ? `\n${failed} failing` : "\nall passing");
process.exit(failed ? 1 : 0);
