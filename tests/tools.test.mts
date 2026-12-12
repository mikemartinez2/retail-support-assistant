import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { before, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Rows } from "../lib/retail/queries.ts";
import { retailTools } from "../lib/retail/tools.ts";
import { buildSessionCookie, readSessionEmail } from "../lib/session.ts";

let db: PGlite;
let rows: Rows;

async function execTool<TArgs, TOut>(
  toolObj: {
    execute?: (args: TArgs, opts: never) => PromiseLike<TOut> | TOut;
  },
  args: TArgs,
): Promise<Exclude<Awaited<TOut>, AsyncIterable<unknown>>> {
  assert.ok(toolObj.execute, "tool must define execute");
  return (await toolObj.execute(args, {} as never)) as Exclude<
    Awaited<TOut>,
    AsyncIterable<unknown>
  >;
}

before(async () => {
  db = new PGlite();
  const root = new URL("../lib/db/", import.meta.url);
  await db.exec(await readFile(new URL("schema.sql", root), "utf8"));
  await db.exec(await readFile(new URL("seed.sql", root), "utf8"));

  rows = async <T,>(sql: string, params: unknown[] = []): Promise<T[]> => {
    const result = await db.query<T>(sql, params);
    return result.rows;
  };
});

describe("retail data and security boundaries", () => {
  it("returns different active prices by region and date", async () => {
    const promoTools = retailTools({ rows, asOf: "2026-12-12", customerEmail: null });
    const southPromo = await execTool(promoTools.getPrice, { sku: "JK-7781", region: "south" });
    const mountainList = await execTool(promoTools.getPrice, { sku: "JK-7781", region: "mountain" });

    assert.equal("priceDisplay" in southPromo && southPromo.priceDisplay, "$279.00");
    assert.equal("isPromotional" in southPromo && southPromo.isPromotional, true);
    assert.equal("priceDisplay" in mountainList && mountainList.priceDisplay, "$319.00");

    const prePromoTools = retailTools({ rows, asOf: "2026-11-15", customerEmail: null });
    const southBefore = await execTool(prePromoTools.getPrice, { sku: "JK-7781", region: "south" });
    assert.equal("priceDisplay" in southBefore && southBefore.priceDisplay, "$319.00");
  });

  it("resolves a variant SKU in getPrice to its product price", async () => {
    const tools = retailTools({ rows, asOf: "2026-12-12", customerEmail: null });
    const res = await execTool(tools.getPrice, { sku: "JK-7781-MD-R", region: "south" });
    assert.equal("priceDisplay" in res && res.priceDisplay, "$279.00");
  });

  it("returns an explicit error when a region has no price on file", async () => {
    const tools = retailTools({ rows, asOf: "2026-12-12", customerEmail: null });
    const res = await execTool(tools.getPrice, { sku: "JK-7781", region: "northeast" });
    assert.ok("error" in res && res.error?.includes("Do not estimate"));
  });

  it("reports overlapping effective-dated prices as a data conflict", async () => {
    await db.query(
      `insert into prices (sku, region, price_cents, effective_from, effective_to)
       values ('HB-2203', 'south', 19900, date '2026-12-01', date '2026-12-31')`,
    );
    try {
      const tools = retailTools({ rows, asOf: "2026-12-12", customerEmail: null });
      const res = await execTool(tools.getPrice, { sku: "HB-2203", region: "south" });
      assert.ok("error" in res && res.error?.includes("Data conflict"));
    } finally {
      await db.query(
        `delete from prices where sku = 'HB-2203' and region = 'south' and effective_from = date '2026-12-01'`,
      );
    }
  });

  it("computes available stock as onHand minus reserved", async () => {
    const tools = retailTools({ rows, asOf: "2026-12-12", customerEmail: null });
    const res = await execTool(tools.checkAvailability, {
      variantSku: "JK-7781-MD-R",
      storeId: "atx-01",
    });
    assert.ok("availability" in res && res.availability);
    assert.equal(res.availability[0]?.onHand, 1);
    assert.equal(res.availability[0]?.reserved, 1);
    assert.equal(res.availability[0]?.available, 0);
  });

  it("matches plural product queries against singular catalog names", async () => {
    const tools = retailTools({ rows, asOf: "2026-12-12", customerEmail: null });
    const res = await execTool(tools.findProducts, { query: "Ridgeline trail runners" });
    assert.equal(res.products.length, 1);
    assert.equal(res.products[0]?.sku, "TR-4410");
  });

  it("blocks order lookups when nobody is signed in", async () => {
    const tools = retailTools({ rows, asOf: "2026-12-12", customerEmail: null });
    const res = await execTool(tools.getOrder, { orderId: "SO-558201" });
    assert.equal(res.found, false);
  });

  it("returns Dana's historical charged price separately from today's promo price", async () => {
    const tools = retailTools({
      rows,
      asOf: "2026-12-12",
      customerEmail: "dana.reyes@example.com",
    });
    const res = await execTool(tools.getOrder, { orderId: "SO-558201" });
    assert.equal(res.found, true);
    assert.ok("order" in res && res.order);
    const shell = res.order.items.find((i) => i.variantSku === "JK-7781-MD-R");
    assert.equal(shell?.unitCentsChargedDisplay, "$319.00");
  });

  it("prevents one customer from reading another customer's order", async () => {
    const tools = retailTools({
      rows,
      asOf: "2026-12-12",
      customerEmail: "dana.reyes@example.com",
    });
    const samsOrder = await execTool(tools.getOrder, { orderId: "SO-551030" });
    const missingOrder = await execTool(tools.getOrder, { orderId: "SO-000000" });

    assert.equal(samsOrder.found, false);
    assert.deepEqual(samsOrder, missingOrder);

    // Ensure the tool schema only accepts orderId (never an email parameter).
    const schema = tools.getOrder.inputSchema as unknown as {
      shape: Record<string, unknown>;
    };
    const keys = Object.keys(schema.shape);
    assert.deepEqual(keys, ["orderId"]);
  });

  it("exposes strictly read-only tools", () => {
    const tools = retailTools({
      rows,
      asOf: "2026-12-12",
      customerEmail: "dana.reyes@example.com",
    });
    assert.deepEqual(Object.keys(tools).sort(), [
      "checkAvailability",
      "findProducts",
      "getOrder",
      "getPrice",
      "listMyOrders",
      "listStores",
    ]);
  });

  it("verifies signed session cookies and rejects tampering", () => {
    const header = buildSessionCookie("dana.reyes@example.com");
    const cookiePair = header.split(";")[0]!;
    assert.equal(readSessionEmail(cookiePair), "dana.reyes@example.com");
    assert.equal(readSessionEmail(`${cookiePair}tampered`), null);
    assert.equal(readSessionEmail("ridgeline_demo_session=sam.okafor@example.com.fake"), null);
  });
});
