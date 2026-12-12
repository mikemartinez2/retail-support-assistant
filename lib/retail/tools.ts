import { tool } from "ai";
import { z } from "zod";
import {
  checkAvailability,
  findProducts,
  getOrder,
  getPrice,
  listOrdersForEmail,
  listStores,
  money,
  type Rows,
} from "./queries.ts";

/**
 * The 6 read-only tools exposed to the AI agent.
 *
 * Security boundary rules:
 * 1. Every tool calls a fixed SELECT query from lib/retail/queries.ts.
 * 2. Order tools read `customerEmail` from the server-verified session cookie,
 *    so the model can never pass another customer's email as an argument.
 * 3. Dollar figures are formatted on the server so the model never divides cents.
 */

export interface ToolContext {
  rows: Rows;
  /** Date used for effective-dated pricing (YYYY-MM-DD). */
  asOf: string;
  /** Signed-in customer email from the server cookie, or null for guests. */
  customerEmail: string | null;
}

export function retailTools({ rows, asOf, customerEmail }: ToolContext) {
  return {
    listStores: tool({
      description:
        "List all stores with their pricing region. Call this first when a customer mentions a city or store.",
      inputSchema: z.object({}),
      execute: async () => ({ stores: await listStores(rows) }),
    }),

    findProducts: tool({
      description:
        "Search the product catalog by name, brand, category, or SKU to get product and variant SKUs.",
      inputSchema: z.object({
        query: z.string().min(2).describe("Product keyword or SKU fragment."),
      }),
      execute: async ({ query }) => {
        const products = await findProducts(rows, query);
        return {
          products,
          note:
            products.length === 0
              ? "No matching product in catalog. Tell the customer the retailer does not carry it."
              : undefined,
        };
      },
    }),

    checkAvailability: tool({
      description:
        "Check per-store stock for a product or variant. Always quote `available` (onHand minus reserved).",
      inputSchema: z.object({
        sku: z.string().optional().describe("Product SKU, e.g. TR-4410."),
        variantSku: z.string().optional().describe("Variant SKU, e.g. TR-4410-100-W."),
        size: z.string().optional().describe("Size, e.g. 10 or 10.5."),
        width: z.string().optional().describe("Width code, e.g. D or EE."),
        storeId: z.string().optional().describe("Store id from listStores, e.g. atx-01."),
      }),
      execute: async (args) => {
        if (!args.sku && !args.variantSku) {
          return { error: "Provide either sku or variantSku. Call findProducts first." };
        }
        const availability = await checkAvailability(rows, args);
        return {
          availability,
          note:
            availability.length === 0
              ? "No inventory rows matched. Verify the size/width exists with findProducts."
              : undefined,
        };
      },
    }),

    getPrice: tool({
      description:
        "Read the current effective-dated price for a product in a pricing region. Quote `priceDisplay` verbatim.",
      inputSchema: z.object({
        sku: z.string().describe("Product SKU or variant SKU."),
        region: z.string().describe("Pricing region from listStores (e.g. south, mountain, pacific)."),
      }),
      execute: async ({ sku, region }) => {
        const prices = await getPrice(rows, { sku, region, asOf });
        if (prices.length === 0) {
          return {
            asOf,
            error: `No price on file for ${sku} in ${region} as of ${asOf}. Do not estimate one.`,
          };
        }
        if (prices.length > 1) {
          return {
            asOf,
            error: `Multiple active prices found for ${sku} in ${region}. Data conflict in price table; do not quote.`,
            candidates: prices.map((p) => ({ ...p, priceDisplay: money(p.priceCents) })),
          };
        }
        const price = prices[0]!;
        return { asOf, ...price, priceDisplay: money(price.priceCents) };
      },
    }),

    getOrder: tool({
      description:
        "Look up one order belonging to the signed-in customer by order ID. Never ask for an email address.",
      inputSchema: z.object({
        orderId: z.string().describe("Order number, e.g. SO-558201."),
      }),
      execute: async ({ orderId }) => {
        if (!customerEmail) {
          return {
            found: false,
            note: "Customer is not signed in. Ask them to sign in using the header switcher.",
          };
        }

        const order = await getOrder(rows, { orderId, email: customerEmail });
        if (!order) {
          // Same response for nonexistent orders and another customer's order
          // so callers cannot enumerate valid order IDs.
          return {
            found: false,
            note: "No order with that number belongs to the signed-in customer.",
          };
        }

        return {
          found: true,
          order: {
            ...order,
            items: order.items.map((i) => ({
              ...i,
              unitCentsChargedDisplay: money(i.unitCentsCharged),
            })),
          },
        };
      },
    }),

    listMyOrders: tool({
      description:
        "List all orders for the currently signed-in customer. Takes no arguments.",
      inputSchema: z.object({}),
      execute: async () => {
        if (!customerEmail) {
          return {
            signedIn: false,
            note: "Customer is not signed in. Ask them to sign in to view orders.",
          };
        }
        const orders = await listOrdersForEmail(rows, customerEmail);
        return {
          signedIn: true,
          orders,
          note: orders.length === 0 ? "This customer has no orders." : undefined,
        };
      },
    }),
  };
}
