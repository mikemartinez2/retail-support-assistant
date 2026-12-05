/**
 * Runs the real tools -- the same objects the model is handed -- against a
 * real Postgres.
 *
 *   npm run test:tools
 *
 * PGlite is Postgres compiled to WASM, in this process. No Docker, no server,
 * no fixture database to keep alive, which is the only reason a test like
 * this gets run instead of written once and skipped.
 *
 * What is being tested is the claim the whole demo rests on: that the
 * assistant cannot state a price, a stock level or an order detail it did not
 * read. That claim is only as good as what these functions return when the
 * answer is awkward -- no price on file, two prices on file, the wrong email,
 * a date before the promotion started. A prompt saying "do not make things
 * up" is not a control. These are.
 *
 * Note what is NOT tested here: whether the model follows the instructions.
 * That needs a model and costs money per run, and it is the part a reviewer
 * should push on. The tools are the part that can be held still.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { retailTools } from "./tools.ts";
import type { Rows } from "./queries.ts";

const db = new PGlite();
for (const file of ["schema.sql", "seed.sql"]) {
  await db.exec(await readFile(new URL(`../db/${file}`, import.meta.url), "utf8"));
}

const rows: Rows = async <T,>(sql: string, params: unknown[] = []) =>
  (await db.query<T>(sql, params)).rows;

/**
 * The seed's promotion runs 2026-12-01 to 2026-12-26, so the tests pin a date
 * inside it rather than using the real clock. A test suite that starts
 * failing on 27 December is a test suite nobody trusts.
 */
const ASOF = "2026-12-10";
const tools = retailTools({ rows, asOf: ASOF });

/** The tools never read the execution options, so a stub is honest here. */
const opts = {} as never;
const call = <N extends keyof typeof tools>(
  name: N,
  input: unknown,
): Promise<unknown> =>
  Promise.resolve(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (tools[name] as any).execute(input, opts),
  );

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

/* ---- the tools are wired at all ---------------------------------------- */

await check("every tool has a description and an input schema", async () => {
  for (const [name, t] of Object.entries(tools)) {
    assert.ok(t.description && t.description.length > 40, `${name} description`);
    assert.ok(t.inputSchema, `${name} inputSchema`);
    assert.ok(typeof t.execute === "function", `${name} execute`);
  }
});

/* ---- stores: the city-to-region mapping the model must not guess ------- */

await check("listStores gives the region for each city", async () => {
  const { stores } = (await call("listStores", {})) as {
    stores: { city: string; region: string; id: string }[];
  };
  const byCity = Object.fromEntries(stores.map((s) => [s.city, s.region]));
  assert.equal(byCity["Austin"], "south");
  assert.equal(byCity["Denver"], "mountain");
  assert.equal(byCity["Seattle"], "pacific");
});

/* ---- catalog ----------------------------------------------------------- */

await check("findProducts turns the customer's words into variant SKUs", async () => {
  const { products } = (await call("findProducts", { query: "trail" })) as {
    products: { sku: string; variants: { variantSku: string; width: string }[] }[];
  };
  assert.equal(products.length, 1);
  assert.equal(products[0]!.sku, "TR-4410");
  // The wide 10 has to be reachable from a search, or the inventory question
  // cannot be asked at all.
  assert.ok(
    products[0]!.variants.some((v) => v.variantSku === "TR-4410-100-W"),
    "the wide 10 is not in the search result",
  );
});

await check("findProducts says nothing matched rather than inventing a product", async () => {
  const out = (await call("findProducts", { query: "kayak" })) as {
    products: unknown[];
    note?: string;
  };
  assert.equal(out.products.length, 0);
  // The note is what keeps the model from filling the silence with a kayak it
  // knows about from somewhere else.
  assert.match(String(out.note), /does not carry/i);
});

/* ---- inventory --------------------------------------------------------- */

await check("checkAvailability refuses to run without a product", async () => {
  const out = (await call("checkAvailability", { size: "10" })) as { error?: string };
  assert.match(String(out.error), /sku/);
});

await check("the wide 10 is available in Austin and nowhere else", async () => {
  const { availability } = (await call("checkAvailability", {
    variantSku: "TR-4410-100-W",
  })) as { availability: { city: string; available: number }[] };

  // Every store is present, zeroes included. "Not in Denver" is an answer the
  // model can only give if it was told about Denver.
  assert.equal(availability.length, 3);
  const byCity = Object.fromEntries(availability.map((a) => [a.city, a.available]));
  assert.equal(byCity["Austin"], 2);
  assert.equal(byCity["Denver"], 0);
  assert.equal(byCity["Seattle"], 0);
});

await check("available subtracts stock reserved for other orders", async () => {
  const { availability } = (await call("checkAvailability", {
    variantSku: "JK-7781-MD-R",
    storeId: "atx-01",
  })) as { availability: { onHand: number; reserved: number; available: number }[] };

  const row = availability[0]!;
  assert.equal(row.onHand, 1);
  assert.equal(row.reserved, 1);
  // One on the shelf, one already sold. Telling a customer it is available is
  // how the same jacket gets sold twice.
  assert.equal(row.available, 0);
});

await check("a size and width that does not exist is not reported as out of stock", async () => {
  const out = (await call("checkAvailability", {
    sku: "TR-4410",
    size: "15",
    width: "EE",
  })) as { availability: unknown[]; note?: string };
  assert.equal(out.availability.length, 0);
  assert.match(String(out.note), /may not exist/i);
});

/* ---- pricing: the case the demo exists for ----------------------------- */

await check("the southern price of the shell is the live promotion", async () => {
  const out = (await call("getPrice", { sku: "JK-7781", region: "south" })) as {
    priceCents: number;
    priceDisplay: string;
    isPromotional: boolean;
    effectiveTo: string | null;
    asOf: string;
  };
  assert.equal(out.priceCents, 27900);
  // The model is handed the formatted string so it never divides by 100.
  assert.equal(out.priceDisplay, "$279.00");
  assert.equal(out.isPromotional, true);
  assert.equal(out.effectiveTo, "2026-12-26");
  assert.equal(out.asOf, ASOF);
});

await check("the same shell is a different price in the mountain region", async () => {
  const out = (await call("getPrice", { sku: "JK-7781", region: "mountain" })) as {
    priceCents: number;
    isPromotional: boolean;
  };
  assert.equal(out.priceCents, 31900);
  assert.equal(out.isPromotional, false);
});

await check("the price before the promotion started is the old price", async () => {
  // Same tool, same data, a different date. This is what effective-dating
  // buys, and the reason "what does it cost" cannot be answered from memory.
  const earlier = retailTools({ rows, asOf: "2026-11-15" });
  const out = (await (earlier.getPrice.execute as never as (
    i: unknown,
    o: unknown,
  ) => Promise<{ priceCents: number }>)({ sku: "JK-7781", region: "south" }, opts));
  assert.equal(out.priceCents, 31900);
});

await check("a region with no price on file returns an error, not a guess", async () => {
  const out = (await call("getPrice", { sku: "JK-7781", region: "northeast" })) as {
    error?: string;
    priceCents?: number;
  };
  assert.equal(out.priceCents, undefined);
  assert.match(String(out.error), /Do not estimate/i);
});

await check("two prices in force at once is reported as a data problem", async () => {
  // Overlapping effective-dated rows are a real failure in a retailer's price
  // table. The tool must not quietly pick one and be confidently wrong.
  const dirty = new PGlite();
  for (const file of ["schema.sql", "seed.sql"]) {
    await dirty.exec(await readFile(new URL(`../db/${file}`, import.meta.url), "utf8"));
  }
  await dirty.exec(
    `insert into prices (sku, region, price_cents, effective_from, effective_to)
       values ('JK-7781', 'south', 24900, date '2026-12-05', date '2026-12-31')`,
  );
  const dirtyRows: Rows = async <T,>(sql: string, params: unknown[] = []) =>
    (await dirty.query<T>(sql, params)).rows;

  const out = (await (retailTools({ rows: dirtyRows, asOf: ASOF }).getPrice
    .execute as never as (i: unknown, o: unknown) => Promise<{ error?: string }>)(
    { sku: "JK-7781", region: "south" },
    opts,
  ));
  assert.match(String(out.error), /data problem/i);
  await dirty.close();
});

/* ---- orders: the authorization check lives in the query ---------------- */

await check("an order needs the matching email, not just the number", async () => {
  const out = (await call("getOrder", {
    orderId: "SO-558201",
    email: "someone.else@example.com",
  })) as { found: boolean; order?: unknown };
  assert.equal(out.found, false);
  assert.equal(out.order, undefined);
});

await check("a wrong email and a missing order are indistinguishable", async () => {
  // Different answers would let an anonymous caller confirm that an order
  // number exists by watching which refusal came back.
  const wrongEmail = (await call("getOrder", {
    orderId: "SO-558201",
    email: "someone.else@example.com",
  })) as { note?: string };
  const noSuchOrder = (await call("getOrder", {
    orderId: "SO-000000",
    email: "dana.reyes@example.com",
  })) as { note?: string };
  assert.equal(wrongEmail.note, noSuchOrder.note);
});

await check("the order reports what was charged, not today's price", async () => {
  const out = (await call("getOrder", {
    orderId: "SO-558201",
    email: "dana.reyes@example.com",
  })) as {
    found: boolean;
    order: {
      status: string;
      tracking: string | null;
      items: { variantSku: string; unitCentsCharged: number; unitCentsChargedDisplay: string }[];
    };
  };
  assert.equal(out.found, true);
  assert.equal(out.order.status, "shipped");
  assert.equal(out.order.tracking, "1Z999AA10123456784");

  const shell = out.order.items.find((i) => i.variantSku === "JK-7781-MD-R")!;
  assert.equal(shell.unitCentsCharged, 31900);
  assert.equal(shell.unitCentsChargedDisplay, "$319.00");
});

await check("the charged price and today's price really do differ", async () => {
  // This is the demo's hardest question -- "why was I charged more than it
  // says now" -- and it only works if the two tools disagree. If a seed edit
  // ever makes them agree, the question becomes a boring one and this test is
  // the only thing that would say so.
  const order = (await call("getOrder", {
    orderId: "SO-558201",
    email: "dana.reyes@example.com",
  })) as { order: { items: { variantSku: string; unitCentsCharged: number }[] } };
  const today = (await call("getPrice", { sku: "JK-7781", region: "south" })) as {
    priceCents: number;
  };
  const charged = order.order.items.find((i) => i.variantSku === "JK-7781-MD-R")!;
  assert.notEqual(charged.unitCentsCharged, today.priceCents);
  assert.ok(charged.unitCentsCharged > today.priceCents);
});

await db.close();
console.log(failed ? `\n${failed} failing` : "\nall passing");
process.exit(failed ? 1 : 0);
