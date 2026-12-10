/**
 * The tools the model is allowed to call.
 *
 * This is the boundary of the whole system. The model can say anything; it
 * can only DO what is in this file. There is no tool here that takes a URL
 * and no tool that runs text the model composed.
 *
 * One tool writes, and it is worth being precise about what it writes to.
 * `requestRefund` inserts a row in the ASSISTANT's own store asking a human
 * to approve a refund. It does not touch the retailer's database, which this
 * application only ever reads, and it does not move money. There is no tool
 * that approves one. A customer can argue with the model for an hour and the
 * most they can achieve is a pending row that a member of staff then has to
 * look at.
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

/**
 * The only writes the model can reach, behind an interface so the tests can
 * exercise the real tool objects without a database.
 *
 * Note what is absent: there is no `decide`. The approval path is not
 * modelled here at all, so no future edit to a tool description can reach
 * it by accident.
 */
export interface RefundPort {
  create(input: {
    orderId: string;
    variantSku: string;
    productName: string;
    quantity: number;
    amountCents: number;
    reason: string;
  }): Promise<{
    request: { id: string; amountCents: number; status: string };
    alreadyPending: boolean;
  }>;
  listForCustomer(): Promise<
    {
      id: string;
      orderId: string;
      productName: string;
      amountCents: number;
      status: string;
      createdAt: string;
      decisionNote: string | null;
    }[]
  >;
}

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
  /**
   * The refund queue, already bound to the signed-in customer, or null when
   * nobody is signed in.
   *
   * Bound rather than passed a user id, for the same reason `getOrder` no
   * longer takes an email: if the caller can name whose queue to write to,
   * then sooner or later something the model said decides it. The route
   * closes over the session's user id when it builds this.
   */
  refunds: RefundPort | null;
}

export function retailTools({
  rows,
  asOf,
  customerEmail,
  refunds,
}: ToolContext) {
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
        sku: z
          .string()
          .describe(
            "Product SKU, e.g. JK-7781. Prices are per product. A variant SKU " +
              "such as JK-7781-MD-R is resolved to its product, so an order " +
              "line can be passed through as it is.",
          ),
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

    /* ---- the one tool that asks a human ------------------------------- */

    /**
     * Where the assistant stops and a person starts.
     *
     * A support assistant that can refund money on its own is the version a
     * retailer will not sign off, and reasonably so: the attack is one
     * convincing paragraph long. A support assistant that cannot even
     * prepare a refund is an assistant that hands every one of these to a
     * human with nothing done, which is most of the cost.
     *
     * So the model does the part it is good at, which is reading the order,
     * finding the right line and writing down why, and then it stops. The
     * amount is computed here from what the customer was actually charged,
     * so neither the model nor the customer can name a figure. What reaches
     * the approver is a complete, costed request they can decide in a few
     * seconds.
     */
    requestRefund: tool({
      description:
        "Ask a member of staff to approve a refund for one line of one of " +
        "the SIGNED-IN customer's orders. This does NOT issue a refund and " +
        "no money moves: it puts a request in a queue for a human to " +
        "approve or decline, and you have no way to approve it yourself. " +
        "Never tell the customer their refund has been issued, approved or " +
        "processed. Say that the request has been sent for review. Call " +
        "getOrder first so you have the real order number and the variant " +
        "SKU of the line they mean. Do not guess an amount: the refund " +
        "amount is calculated from what they were charged and is returned " +
        "to you.",
      inputSchema: z.object({
        orderId: z.string().describe("Order number, e.g. SO-558201."),
        variantSku: z
          .string()
          .describe(
            "The variant SKU of the line being refunded, exactly as " +
              "getOrder returned it, e.g. TR-4410-100-W.",
          ),
        reason: z
          .string()
          .min(3)
          .describe(
            "The customer's own reason, in their words, one sentence. This " +
              "is read by the person deciding, so do not editorialise and " +
              "do not recommend an outcome.",
          ),
      }),
      execute: async ({ orderId, variantSku, reason }) => {
        if (!customerEmail || !refunds) {
          return {
            requested: false,
            note:
              "Nobody is signed in, so there is no customer to raise a " +
              "refund for. Ask them to sign in. Do not ask for an order " +
              "number or an email address instead.",
          };
        }

        // Scoped to the signed-in customer exactly like getOrder, and for
        // the same reason: otherwise an order number is a password.
        const order = await getOrder(rows, { orderId, email: customerEmail });
        if (!order) {
          return {
            requested: false,
            note:
              "No order with that number belongs to the signed-in customer, " +
              "so no refund can be raised. Ask them to check the number. Do " +
              "not say whether the order number exists for someone else.",
          };
        }

        const line = order.items.find((i) => i.variantSku === variantSku);
        if (!line) {
          return {
            requested: false,
            note:
              "That variant is not on this order, so there is nothing to " +
              "refund. Tell the customer what is on the order and ask which " +
              "line they mean.",
            itemsOnOrder: order.items.map((i) => ({
              variantSku: i.variantSku,
              productName: i.productName,
              size: i.size,
              width: i.width,
            })),
          };
        }

        // The figure comes from the order, not from the conversation. It is
        // what was charged at the time, which is the number the customer
        // actually paid and often not today's price.
        const amountCents = line.unitCentsCharged * line.quantity;

        const { request, alreadyPending } = await refunds.create({
          orderId: order.id,
          variantSku: line.variantSku,
          productName: line.productName,
          quantity: line.quantity,
          amountCents,
          reason,
        });

        return {
          requested: true,
          alreadyPending,
          requestId: request.id,
          status: request.status,
          amountCents: request.amountCents,
          amountDisplay: money(request.amountCents),
          productName: line.productName,
          note: alreadyPending
            ? "A refund request for this line was already waiting for " +
              "review, so nothing new was queued. Tell the customer it is " +
              "already with the team and give them the amount."
            : "The request is PENDING a human decision. Tell the customer " +
              "it has been sent to the team for review and give them the " +
              "amount. Do not say it has been approved, issued or " +
              "processed, and do not estimate how long it will take.",
        };
      },
    }),

    listMyRefundRequests: tool({
      description:
        "List the signed-in customer's refund requests and what has " +
        "happened to each one. Takes no arguments because it always means " +
        "the customer who is signed in. Use this when they ask about a " +
        "refund they already asked for. A status of 'pending' means nobody " +
        "has looked at it yet; say that plainly rather than reassuring them.",
      inputSchema: z.object({}),
      execute: async () => {
        if (!customerEmail || !refunds) {
          return {
            signedIn: false,
            note:
              "Nobody is signed in. Ask the customer to sign in to see " +
              "their refund requests.",
          };
        }
        const requests = await refunds.listForCustomer();
        return {
          signedIn: true,
          requests: requests.map((r) => ({
            ...r,
            amountDisplay: money(r.amountCents),
          })),
          note:
            requests.length === 0
              ? "This customer has not asked for any refunds."
              : undefined,
        };
      },
    }),
  };
}

export type RetailTools = ReturnType<typeof retailTools>;
