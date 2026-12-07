/**
 * Turns a tool call into something a customer can read.
 *
 * The assistant's claim is that every figure came from the retailer's
 * system of record, and the proof is showing the lookups. But
 * `getPrice({"sku":"JK-7781","region":"south"})` proves it only to someone
 * who already believes it. A person reads "Read the price of JK-7781 in the
 * south region" and knows what happened.
 *
 * So this is not decoration. It is the difference between a debug panel and
 * the part of the product that earns trust. The raw payload stays one click
 * away, because for the audience that does want to read JSON, a summary
 * nobody can check is worth nothing.
 *
 * Kept out of the component and free of JSX so it can be tested, which it is
 * in lib/tool-labels.test.mts. A label that says the wrong thing about what
 * was read would be worse than no label.
 */

export interface ToolLabel {
  /** Present tense while it runs: "Checking stock". */
  running: string;
  /** Past tense once it has: "Checked stock". */
  done: string;
  /** The specifics, when there are any: "Stormline Rain Shell, south". */
  detail: string | null;
}

/** Narrowed to the fields a label is built from. */
type Input = Record<string, unknown>;

function str(input: Input, key: string): string | null {
  const value = input[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function describeToolCall(
  name: string,
  rawInput: unknown,
): ToolLabel {
  const input: Input =
    rawInput && typeof rawInput === "object" ? (rawInput as Input) : {};

  switch (name) {
    case "listStores":
      return {
        running: "Looking up stores",
        done: "Looked up stores and their pricing regions",
        detail: null,
      };

    case "findProducts": {
      const query = str(input, "query");
      return {
        running: "Searching the catalog",
        done: "Searched the catalog",
        detail: query ? `for "${query}"` : null,
      };
    }

    case "checkAvailability": {
      // Built in the order a person would say it, and skipping whatever was
      // not asked for. "Checked stock for a 10 EE" reads better than a
      // rendering of every optional field.
      const parts: string[] = [];
      const sku = str(input, "variantSku") ?? str(input, "sku");
      if (sku) parts.push(sku);
      const size = str(input, "size");
      const width = str(input, "width");
      if (size && width) parts.push(`size ${size} ${width}`);
      else if (size) parts.push(`size ${size}`);
      else if (width) parts.push(`width ${width}`);
      const store = str(input, "storeId");
      parts.push(store ? `at ${store}` : "across every store");

      return {
        running: "Checking stock",
        done: "Checked stock",
        detail: parts.join(", "),
      };
    }

    case "getPrice": {
      const sku = str(input, "sku");
      const region = str(input, "region");
      const detail =
        sku && region
          ? `${sku} in the ${region} region`
          : (sku ?? (region ? `the ${region} region` : null));
      return {
        running: "Reading the current price",
        done: "Read the current price",
        detail,
      };
    }

    case "getOrder": {
      const orderId = str(input, "orderId");
      return {
        running: "Looking up order",
        done: "Looked up order",
        detail: orderId,
      };
    }

    case "listMyOrders":
      return {
        running: "Finding your orders",
        done: "Found your orders",
        detail: null,
      };

    // The wording here is doing a job. A customer reading "Issued a refund"
    // would believe their money was on its way, and the one thing this tool
    // does not do is issue a refund. "Sent for approval" is what happened.
    case "requestRefund": {
      const orderId = str(input, "orderId");
      return {
        running: "Sending a refund request for approval",
        done: "Sent a refund request for approval",
        detail: orderId,
      };
    }

    case "listMyRefundRequests":
      return {
        running: "Checking your refund requests",
        done: "Checked your refund requests",
        detail: null,
      };

    default:
      // A tool added to lib/retail/tools.ts without a label here still
      // renders, using its own name. Degrading to the tool name beats
      // showing nothing, and beats this function throwing inside a render.
      return {
        running: `Running ${name}`,
        done: `Ran ${name}`,
        detail: null,
      };
  }
}

/** The one-line summary shown on the collapsed row. */
export function summariseToolCall(name: string, input: unknown): string {
  const { done, detail } = describeToolCall(name, input);
  return detail ? `${done}: ${detail}` : done;
}
