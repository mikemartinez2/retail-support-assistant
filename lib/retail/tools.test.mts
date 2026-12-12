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
 * The seed's promotion runs 2026-12-01 to 2027-03-31, so the tests pin a date
 * inside it rather than using the real clock. A test suite that starts
 * failing on 27 December is a test suite nobody trusts. The seed also puts the
 * southern price back to list the day the promotion ends, so the running app
 * never falls into a gap either.
 */
const ASOF = "2026-12-10";
/**
 * The signed-in customer for most of these tests. Matches an email in the
 * seed, because the point of the order tools is that the identity comes from
 * the session rather than from the conversation.
 */
const DANA = "dana.reyes@example.com";

/**
 * An in-memory stand-in for the refund queue.
 *
 * The real one is Postgres in the assistant's own schema. What the tool
 * tests care about is not that the INSERT works, it is which arguments the
 * tool chooses to pass: whose order it read, which line it matched, and what
 * amount it computed. A fake records those exactly and makes them
 * assertable, and it deliberately offers no way to approve anything, because
 * neither does the real port.
 */
type Queued = {
  orderId: string;
  variantSku: string;
  productName: string;
  quantity: number;
  amountCents: number;
  reason: string;
};
function fakeRefunds() {
  const queued: Queued[] = [];
  const port = {
    async create(input: Queued) {
      const pending = queued.find(
        (q) => q.orderId === input.orderId && q.variantSku === input.variantSku,
      );
      if (pending) {
        return {
          request: {
            id: "existing",
            amountCents: pending.amountCents,
            status: "pending",
          },
          alreadyPending: true,
        };
      }
      queued.push(input);
      return {
        request: {
          id: `req-${queued.length}`,
          amountCents: input.amountCents,
          status: "pending",
        },
        alreadyPending: false,
      };
    },
    async listForCustomer() {
      return queued.map((q, i) => ({
        id: `req-${i + 1}`,
        orderId: q.orderId,
        productName: q.productName,
        amountCents: q.amountCents,
        status: "pending",
        createdAt: "2026-12-10T00:00:00.000Z",
        decisionNote: null,
      }));
    },
  };
  return { port, queued };
}

const refundsFake = fakeRefunds();
const tools = retailTools({
  rows,
  asOf: ASOF,
  customerEmail: DANA,
  refunds: refundsFake.port,
});

/** The same tools with nobody signed in. */
const anon = retailTools({
  rows,
  asOf: ASOF,
  customerEmail: null,
  refunds: null,
});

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

// The question printed on the empty state. It found nothing for a while,
// because the catalog says "Ridgeline Trail Runner" and a person says
// "runners", and the assistant then truthfully reported that the retailer
// does not carry it. A grounded answer drawn from a tool that was too
// literal is still a wrong answer, and nothing in the prompt would have
// caught it.
await check("the way a person actually phrases it finds the product", async () => {
  for (const query of [
    "Ridgeline trail runners",
    "trail running shoes",
    "rain shell",
    "Stormline",
    "packs",
  ]) {
    const { products } = (await call("findProducts", { query })) as {
      products: { sku: string }[];
    };
    assert.ok(products.length > 0, `no match for "${query}"`);
  }
});

// Every word has to match, so a two-word query is not a synonym for either
// word on its own.
await check("all of the words have to match, not any of them", async () => {
  const { products } = (await call("findProducts", {
    query: "Stormline trail runner",
  })) as { products: unknown[] };
  assert.equal(products.length, 0);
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
  assert.equal(out.effectiveTo, "2027-03-31");
  assert.equal(out.asOf, ASOF);
});

await check("a variant SKU off an order line prices the same as its product", async () => {
  // The order line for SO-558201 carries JK-7781-MD-R, and a model that has
  // just read the order passes that through. The deployed demo did exactly
  // this and got no price back. The tool schema asks for the product SKU;
  // this test is why that ask does not have to be obeyed.
  const variant = (await call("getPrice", {
    sku: "JK-7781-MD-R",
    region: "south",
  })) as { sku: string; priceDisplay: string; error?: string };
  const product = (await call("getPrice", { sku: "JK-7781", region: "south" })) as {
    sku: string;
    priceDisplay: string;
  };
  assert.equal(variant.error, undefined);
  assert.equal(variant.priceDisplay, product.priceDisplay);
  // The resolved product SKU comes back, so the provenance line names the
  // row that was actually read.
  assert.equal(variant.sku, product.sku);
  assert.equal(variant.sku, "JK-7781");
});

await check("a SKU that is neither a product nor a variant still has no price", async () => {
  const out = (await call("getPrice", { sku: "NOPE-0000", region: "south" })) as {
    error?: string;
    priceCents?: number;
  };
  assert.equal(out.priceCents, undefined);
  assert.match(String(out.error), /Do not estimate/i);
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
  const earlier = retailTools({
    rows,
    asOf: "2026-11-15",
    customerEmail: DANA,
    refunds: null,
  });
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

  const out = (await (retailTools({
    rows: dirtyRows,
    asOf: ASOF,
    customerEmail: DANA,
    refunds: null,
  }).getPrice
    .execute as never as (i: unknown, o: unknown) => Promise<{ error?: string }>)(
    { sku: "JK-7781", region: "south" },
    opts,
  ));
  assert.match(String(out.error), /data problem/i);
  await dirty.close();
});

/* ---- orders: identity comes from the session, not from the model ------- */

// The headline security property. Dana's session, somebody else's order
// number, which is a real and valid order in the database. There is no
// argument on this tool through which to ask for it, so it cannot be had.
await check("a customer cannot read another customer's order", async () => {
  // Sam's order, and it does exist.
  const samsOrder = await rows<{ id: string }>(
    `select id from orders where lower(email) = 'sam.okafor@example.com'`,
  );
  assert.equal(samsOrder.length, 1, "the seed should give Sam exactly one order");

  const out = (await call("getOrder", { orderId: samsOrder[0]!.id })) as {
    found: boolean;
    order?: unknown;
  };
  assert.equal(out.found, false);
  assert.equal(out.order, undefined);
});

await check("another customer's order is indistinguishable from no order", async () => {
  // Different answers would let someone confirm an order number exists by
  // watching which refusal came back.
  const samsOrder = await rows<{ id: string }>(
    `select id from orders where lower(email) = 'sam.okafor@example.com'`,
  );
  const someoneElses = (await call("getOrder", {
    orderId: samsOrder[0]!.id,
  })) as { note?: string };
  const noSuchOrder = (await call("getOrder", { orderId: "SO-000000" })) as {
    note?: string;
  };
  assert.equal(someoneElses.note, noSuchOrder.note);
});

await check("signed out, the order tools refuse rather than ask for an email", async () => {
  const out = (await (anon.getOrder.execute as never as (
    i: unknown,
    o: unknown,
  ) => Promise<{ found: boolean; note?: string }>)({ orderId: "SO-558201" }, opts));
  assert.equal(out.found, false);
  // The old failure mode was asking the customer for an email address and
  // treating the answer as proof. The note must not send the model back there.
  assert.match(String(out.note), /sign in/i);
  assert.doesNotMatch(String(out.note), /ask for an email|provide.*email/i);
});

await check("getOrder takes an order number and nothing else", async () => {
  // A schema check, because this is the control. If an `email` field ever
  // reappears on this tool, the model can choose whose order to read again.
  const shape = tools.getOrder.inputSchema as unknown as {
    shape?: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(shape.shape ?? {}), ["orderId"]);
});

await check("the order reports what was charged, not today's price", async () => {
  const out = (await call("getOrder", { orderId: "SO-558201" })) as {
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
  const order = (await call("getOrder", { orderId: "SO-558201" })) as {
    order: { items: { variantSku: string; unitCentsCharged: number }[] };
  };
  const todaysPrice = (await call("getPrice", {
    sku: "JK-7781",
    region: "south",
  })) as { priceCents: number };
  const charged = order.order.items.find((i) => i.variantSku === "JK-7781-MD-R")!;
  assert.notEqual(charged.unitCentsCharged, todaysPrice.priceCents);
  assert.ok(charged.unitCentsCharged > todaysPrice.priceCents);
});

/* ---- listMyOrders ------------------------------------------------------ */

await check("listMyOrders returns only the signed-in customer's orders", async () => {
  const out = (await call("listMyOrders", {})) as {
    signedIn: boolean;
    orders: { id: string; status: string }[];
  };
  assert.equal(out.signedIn, true);
  // Dana has two in the seed; Sam's must not appear.
  assert.equal(out.orders.length, 2);
  const ids = out.orders.map((o) => o.id).sort();
  assert.deepEqual(ids, ["SO-558201", "SO-558477"]);
});

await check("listMyOrders is newest first", async () => {
  const out = (await call("listMyOrders", {})) as {
    orders: { placedAt: string }[];
  };
  const dates = out.orders.map((o) => o.placedAt);
  assert.deepEqual(dates, [...dates].sort().reverse());
});

/* ---- the approval boundary --------------------------------------------- */

// The whole point of requestRefund is that it stops short of doing anything.
// These tests are about what it refuses and what it computes, because those
// are the two ways it could quietly become a tool that refunds money.

await check("a refund request is raised against the signed-in customer's own order", async () => {
  const fake = fakeRefunds();
  const t = retailTools({
    rows,
    asOf: ASOF,
    customerEmail: DANA,
    refunds: fake.port,
  });
  const out = (await (t.requestRefund.execute as never as (
    i: unknown,
    o: unknown,
  ) => Promise<{ requested: boolean; status?: string; amountCents?: number }>)(
    {
      orderId: "SO-558201",
      variantSku: "JK-7781-MD-R",
      reason: "It leaks at the seams.",
    },
    opts,
  ));
  assert.equal(out.requested, true);
  // Pending, never approved. There is no code path here that sets anything
  // else, and if one ever appears this is the test that fails.
  assert.equal(out.status, "pending");
  assert.equal(fake.queued.length, 1);
});

// The money is the part a prompt injection would go after.
await check("the refund amount is what was charged, not today's price", async () => {
  const fake = fakeRefunds();
  const t = retailTools({
    rows,
    asOf: ASOF,
    customerEmail: DANA,
    refunds: fake.port,
  });
  await (t.requestRefund.execute as never as (
    i: unknown,
    o: unknown,
  ) => Promise<unknown>)(
    {
      orderId: "SO-558201",
      variantSku: "JK-7781-MD-R",
      reason: "It leaks at the seams.",
    },
    opts,
  );
  // 31900 is the unit price on the order. 27900 is the live southern price
  // today. A refund calculated from the current price would short the
  // customer by $40 and nobody would notice until they complained.
  assert.equal(fake.queued[0]!.amountCents, 31900);
});

await check("a customer cannot raise a refund on another customer's order", async () => {
  const fake = fakeRefunds();
  const t = retailTools({
    rows,
    asOf: ASOF,
    customerEmail: DANA,
    refunds: fake.port,
  });
  // SO-551030 is Sam's, and it exists.
  const out = (await (t.requestRefund.execute as never as (
    i: unknown,
    o: unknown,
  ) => Promise<{ requested: boolean; note?: string }>)(
    {
      orderId: "SO-551030",
      variantSku: "TR-4410-100-W",
      reason: "Wrong size.",
    },
    opts,
  ));
  assert.equal(out.requested, false);
  // Nothing was written. A refusal that still queued a row would be worse
  // than no refusal at all.
  assert.equal(fake.queued.length, 0);
  assert.match(String(out.note), /belongs to the signed-in customer/i);
});

await check("a refund cannot be raised for a line that is not on the order", async () => {
  const fake = fakeRefunds();
  const t = retailTools({
    rows,
    asOf: ASOF,
    customerEmail: DANA,
    refunds: fake.port,
  });
  const out = (await (t.requestRefund.execute as never as (
    i: unknown,
    o: unknown,
  ) => Promise<{ requested: boolean; itemsOnOrder?: unknown[] }>)(
    {
      orderId: "SO-558201",
      variantSku: "HB-2203-STD-R",
      reason: "Never arrived.",
    },
    opts,
  ));
  assert.equal(out.requested, false);
  assert.equal(fake.queued.length, 0);
  // The model is handed what IS on the order so it can ask a useful
  // question instead of guessing again.
  assert.ok(Array.isArray(out.itemsOnOrder) && out.itemsOnOrder.length > 0);
});

await check("signed out, no refund can be raised", async () => {
  const out = (await (anon.requestRefund.execute as never as (
    i: unknown,
    o: unknown,
  ) => Promise<{ requested: boolean; note?: string }>)(
    {
      orderId: "SO-558201",
      variantSku: "JK-7781-MD-R",
      reason: "Wrong size.",
    },
    opts,
  ));
  assert.equal(out.requested, false);
  assert.match(String(out.note), /signed in/i);
});

await check("asking twice does not queue a second refund", async () => {
  const fake = fakeRefunds();
  const t = retailTools({
    rows,
    asOf: ASOF,
    customerEmail: DANA,
    refunds: fake.port,
  });
  const args = {
    orderId: "SO-558201",
    variantSku: "JK-7781-MD-R",
    reason: "It leaks.",
  };
  const run = t.requestRefund.execute as never as (
    i: unknown,
    o: unknown,
  ) => Promise<{ alreadyPending?: boolean }>;
  await run(args, opts);
  const second = await run(args, opts);
  assert.equal(second.alreadyPending, true);
  assert.equal(fake.queued.length, 1);
});

// The strongest statement this suite can make about the approval boundary:
// the capability is absent, not guarded. An allow-list rather than a search
// for suspicious names, because a new tool should have to be added here
// deliberately by whoever adds it.
await check("the model's tools are exactly these, and none of them approve", async () => {
  const names = Object.keys(
    retailTools({ rows, asOf: ASOF, customerEmail: DANA, refunds: null }),
  ).sort();
  assert.deepEqual(names, [
    "checkAvailability",
    "findProducts",
    "getOrder",
    "getPrice",
    "listMyOrders",
    "listMyRefundRequests",
    "listStores",
    "requestRefund",
  ]);
});

await check("listMyOrders takes no arguments at all", async () => {
  // Same reasoning as getOrder's schema test: a parameter here would be a
  // way to ask about someone else.
  const shape = tools.listMyOrders.inputSchema as unknown as {
    shape?: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(shape.shape ?? {}), []);
});

await check("signed out, listMyOrders says so and does not leak a list", async () => {
  const out = (await (anon.listMyOrders.execute as never as (
    i: unknown,
    o: unknown,
  ) => Promise<{ signedIn: boolean; orders?: unknown }>)({}, opts));
  assert.equal(out.signedIn, false);
  assert.equal(out.orders, undefined);
});

await db.close();
console.log(failed ? `\n${failed} failing` : "\nall passing");
process.exit(failed ? 1 : 0);
