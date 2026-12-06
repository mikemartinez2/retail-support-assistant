/**
 * The tools the model is allowed to call.
 *
 * This is the boundary of the whole system. The model can say anything; it
 * can only DO what is in this file, and everything in this file reads one
 * database through lib/retail/queries.ts. There is no tool here that writes,
 * no tool that takes a URL, and no tool that runs text the model composed.
 *
 * Why a factory rather than a module of exported tools: the tools close over
 * a `rows` function and a date. The route passes the retailer's Postgres and
 * today; the tests pass Postgres-in-WASM and a pinned date. So the tests
 * exercise the same tool objects the model is handed, including the
 * descriptions and the schemas, rather than a parallel copy of the logic.
 *
 * Two conventions throughout, both of them there to stop the model
 * improvising:
 *
 *   * Money is returned BOTH as cents and as a formatted string. The model
 *     is never asked to divide by 100, because an assistant that does
 *     arithmetic in prose will eventually do it wrong in front of a customer.
 *   * Every result carries the facts needed to caveat it -- the date a price
 *     was read, the store a count came from. An answer that cannot be
 *     qualified gets stated too confidently.
 */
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

export interface ToolContext {
  rows: Rows;
  /** The date prices are read as of, YYYY-MM-DD. Supplied, never assumed. */
  asOf: string;
  /**
   * The signed-in customer's email, from the session, or null when nobody is
   * signed in.
   *
   * This is the one piece of context the model cannot influence. It is read
   * from the session cookie on the server and closed over by the order
   * tools, so "whose orders" is settled before the model is asked anything.
   */
  customerEmail: string | null;
}

export function retailTools({ rows, asOf, customerEmail }: ToolContext) {
  return {
    /* ---- stores ------------------------------------------------------- */

    listStores: tool({
      description:
        "List the retailer's stores with the pricing region each one belongs " +
        "to. Call this first whenever the customer names a city or a store " +
        "and you need a region for a price lookup, or a store id for an " +
        "inventory lookup. Never assume which region a city is in.",
      inputSchema: z.object({}),
      execute: async () => {
        const stores = await listStores(rows);
        return { stores };
      },
    }),

    /* ---- catalog ------------------------------------------------------ */

    findProducts: tool({
      description:
        "Search the product catalog by name, brand, category, description or " +
        "SKU. Returns matching products with all of their variants, so this " +
        "is how you turn what a customer says (\"the trail runners\", \"a 10 " +
        "wide\") into the variant SKU the inventory and pricing tools need. " +
        "Returns an empty list when nothing matches, which means the " +
        "retailer does not carry it -- say so rather than describing a " +
        "product you know from elsewhere.",
      inputSchema: z.object({
        query: z
          .string()
          .min(2)
          .describe(
            "What the customer is looking for. A product name, brand, " +
              "category or SKU fragment. Not a full sentence.",
          ),
      }),
      execute: async ({ query }) => {
        const products = await findProducts(rows, query);
        return {
          products,
          note:
            products.length === 0
              ? "Nothing in the retailer's catalog matches that, which means " +
                "the retailer does not carry it. Tell the customer that and " +
                "offer to search for something else. Do not describe a " +
                "product you know about from anywhere other than this tool."
              : undefined,
        };
      },
    }),

    /* ---- inventory ---------------------------------------------------- */

    checkAvailability: tool({
      description:
        "Check stock for a product or a specific variant, optionally " +
        "narrowed to a size, a width, or one store. Returns a row for every " +
        "store carrying the variant INCLUDING stores with none, so an empty " +
        "`available` is a real answer and not missing data. " +
        "`available` is on-hand minus reserved and is the only number you " +
        "may quote to a customer: reserved units belong to other orders. " +
        "Never state stock for a store that is not in the result.",
      inputSchema: z.object({
        sku: z
          .string()
          .optional()
          .describe("Product SKU, e.g. TR-4410. Covers every variant of it."),
        variantSku: z
          .string()
          .optional()
          .describe("A single variant, e.g. TR-4410-100-W."),
        size: z.string().optional().describe("Size as the catalog spells it, e.g. 10 or 10.5."),
        width: z
          .string()
          .optional()
          .describe("Width code as the catalog spells it, e.g. D or EE. Not the word 'wide'."),
        storeId: z
          .string()
          .optional()
          .describe("Store id from listStores, e.g. atx-01. Omit to see every store."),
      }),
      execute: async (args) => {
        if (!args.sku && !args.variantSku) {
          return {
            error:
              "Give either a sku or a variantSku. Use findProducts first if " +
              "you only have the customer's words.",
          };
        }
        const rowsOut = await checkAvailability(rows, args);
        return {
          availability: rowsOut,
          note:
            rowsOut.length === 0
              ? "No inventory records matched. That combination of size and " +
                "width may not exist -- check findProducts before telling the " +
                "customer it is out of stock."
              : undefined,
        };
      },
    }),

    /* ---- pricing ------------------------------------------------------ */

    getPrice: tool({
      description:
        "Read the price in force for a product in a pricing region today. " +
        "This is the ONLY source of a price. Prices differ by region and are " +
        "effective-dated, so a price is only true for a region and a date -- " +
        "if you do not know the customer's region, call listStores and ask " +
        "which store or city rather than picking one. " +
        "`isPromotional` true means the price has an end date, which is " +
        "worth telling the customer; `effectiveTo` is when it ends. " +
        "Quote `priceDisplay` verbatim and do not compute discounts, " +
        "percentages or totals that are not in the result.",
      inputSchema: z.object({
        sku: z.string().describe("Product SKU, e.g. JK-7781. Prices are per product, not per variant."),
        region: z
          .string()
          .describe("Pricing region from listStores, e.g. south. Not a city name."),
      }),
      execute: async ({ sku, region }) => {
        const prices = await getPrice(rows, { sku, region, asOf });
        if (prices.length === 0) {
          return {
            asOf,
            error:
              `No price is on file for ${sku} in the ${region} region as of ` +
              `${asOf}. Do not estimate one. Tell the customer you cannot ` +
              `confirm the price and offer to check another region.`,
          };
        }
        if (prices.length > 1) {
          // Overlapping effective-dated rows mean the retailer's price data
          // is inconsistent. Surfacing it is better than quietly taking the
          // first row and being confidently wrong.
          return {
            asOf,
            error:
              `${prices.length} prices are simultaneously in force for ` +
              `${sku} in ${region} as of ${asOf}. This is a data problem in ` +
              `the retailer's price table. Do not quote any of them.`,
            candidates: prices.map((p) => ({ ...p, priceDisplay: money(p.priceCents) })),
          };
        }
        const price = prices[0]!;
        return {
          asOf,
          ...price,
          priceDisplay: money(price.priceCents),
        };
      },
    }),

    /* ---- orders ------------------------------------------------------- */

    /**
     * Note what is NOT a parameter here: whose order it is.
     *
     * This tool used to take an email address, and the model chose what to
     * put in it. That made the email a password, and a guessable one -- a
     * customer who knew an order number could ask for somebody else's
     * order, and so could a prompt injection. The model was the thing
     * deciding whose data to read.
     *
     * Now the email is closed over from the session. The model can ask for
     * any order number it likes; it is always looked up against the signed-in
     * customer, because there is no argument through which to say otherwise.
     * The control is the function signature, not the instructions.
     */
    getOrder: tool({
      description:
        "Look up one of the SIGNED-IN customer's orders by its order " +
        "number, with its line items. You do not need to ask who they are " +
        "and you cannot look up anyone else's order: the customer is taken " +
        "from their session. Do not ask for an email address. " +
        "`unitCentsChargedDisplay` is what that line was charged when the " +
        "order was placed, which is often NOT today's price. When a " +
        "customer asks why they paid more than the site says now, the " +
        "answer is this field next to getPrice, and both are needed.",
      inputSchema: z.object({
        orderId: z.string().describe("Order number, e.g. SO-558201."),
      }),
      execute: async ({ orderId }) => {
        if (!customerEmail) {
          return {
            found: false,
            note:
              "Nobody is signed in, so there is no customer whose orders " +
              "can be read. Ask the customer to sign in. Do not ask for an " +
              "order number or an email address instead.",
          };
        }

        const order = await getOrder(rows, { orderId, email: customerEmail });
        if (!order) {
          // Deliberately the same answer for "no such order" and "somebody
          // else's order". Distinguishing them would confirm that an order
          // number exists, which is exactly what someone guessing wants.
          return {
            found: false,
            note:
              "No order with that number belongs to the signed-in customer. " +
              "Ask them to check the number. Do not say whether the order " +
              "number exists for someone else.",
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

    /**
     * The tool that makes being signed in worth something to the customer
     * rather than only to the security model: they can ask "where is my
     * order" without having found the number first.
     */
    listMyOrders: tool({
      description:
        "List the signed-in customer's orders, newest first, with status " +
        "and expected delivery. Takes no arguments because it always means " +
        "the customer who is signed in. Use this when they ask about " +
        "\"my order\" or \"my orders\" without giving a number, then use " +
        "getOrder for the detail of one of them.",
      inputSchema: z.object({}),
      execute: async () => {
        if (!customerEmail) {
          return {
            signedIn: false,
            note:
              "Nobody is signed in. Ask the customer to sign in to see their " +
              "orders. Everything about products, stock and prices still " +
              "works without signing in.",
          };
        }
        const orders = await listOrdersForEmail(rows, customerEmail);
        return {
          signedIn: true,
          orders,
          note:
            orders.length === 0
              ? "This customer has no orders. Say so plainly."
              : undefined,
        };
      },
    }),
  };
}

export type RetailTools = ReturnType<typeof retailTools>;
