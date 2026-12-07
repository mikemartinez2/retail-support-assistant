/**
 * The labels are what a customer reads instead of the JSON, so a label that
 * describes the wrong lookup is worse than no label at all. These are cheap
 * and they run with the rest.
 */
import assert from "node:assert/strict";
import { describeToolCall, summariseToolCall } from "./tool-labels.ts";

let failed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(`      ${(err as Error).message.split("\n")[0]}`);
  }
}

check("a price lookup names the product and the region", () => {
  const { done, detail } = describeToolCall("getPrice", {
    sku: "JK-7781",
    region: "south",
  });
  assert.equal(done, "Read the current price");
  assert.equal(detail, "JK-7781 in the south region");
});

check("a stock check says which store, or says every store", () => {
  assert.equal(
    describeToolCall("checkAvailability", {
      variantSku: "TR-4410-100-W",
      storeId: "atx-01",
    }).detail,
    "TR-4410-100-W, at atx-01",
  );
  assert.equal(
    describeToolCall("checkAvailability", { sku: "TR-4410" }).detail,
    "TR-4410, across every store",
  );
});

check("a stock check reads size and width the way a person says them", () => {
  assert.equal(
    describeToolCall("checkAvailability", {
      sku: "TR-4410",
      size: "10",
      width: "EE",
    }).detail,
    "TR-4410, size 10 EE, across every store",
  );
});

check("a catalog search quotes what was searched for", () => {
  assert.equal(
    describeToolCall("findProducts", { query: "trail" }).detail,
    'for "trail"',
  );
});

check("tools with no arguments have no detail", () => {
  assert.equal(describeToolCall("listMyOrders", {}).detail, null);
  assert.equal(describeToolCall("listStores", {}).detail, null);
});

check("running and done are different tenses", () => {
  // The same row is shown mid-flight and afterwards. If these matched, it
  // would read as present tense after the fact.
  for (const name of [
    "listStores",
    "findProducts",
    "checkAvailability",
    "getPrice",
    "getOrder",
    "listMyOrders",
  ]) {
    const { running, done } = describeToolCall(name, {});
    assert.notEqual(running, done, name);
  }
});

// A label that overstated what happened would be the most expensive wrong
// word in the product: the customer reads it as confirmation.
check("a refund request is never described as a refund", () => {
  const { running, done, detail } = describeToolCall("requestRefund", {
    orderId: "SO-558201",
    variantSku: "JK-7781-MD-R",
    reason: "It leaks.",
  });
  assert.equal(detail, "SO-558201");
  for (const label of [running, done]) {
    assert.match(label, /approval/i);
    assert.doesNotMatch(label, /issued|processed|approved|refunded/i);
  }
});

check("an unknown tool degrades to its name instead of throwing", () => {
  // A tool added to the agent without a label here must still render.
  const { done } = describeToolCall("somethingNew", { a: 1 });
  assert.match(done, /somethingNew/);
});

check("malformed input does not throw", () => {
  // The input arrives from a stream and may be partial while it arrives.
  for (const bad of [null, undefined, "string", 42, [], { sku: 5 }]) {
    assert.doesNotThrow(() => describeToolCall("getPrice", bad));
  }
  assert.equal(describeToolCall("getPrice", { sku: 5 }).detail, null);
});

check("the summary joins the label and the detail", () => {
  assert.equal(
    summariseToolCall("getOrder", { orderId: "SO-558201" }),
    "Looked up order: SO-558201",
  );
  assert.equal(summariseToolCall("listStores", {}), "Looked up stores and their pricing regions");
});

console.log(failed ? `\n${failed} failing` : "\nall passing");
process.exit(failed ? 1 : 0);
