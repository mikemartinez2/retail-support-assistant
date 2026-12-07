/**
 * The support assistant.
 *
 * Built on the AI SDK's ToolLoopAgent: the model is given the tools from
 * lib/retail/tools.ts and runs its own loop -- call a tool, read the result,
 * decide whether it needs another -- until it has enough to answer. The loop
 * is the SDK's, not ours, which is most of why this file is short.
 *
 * Two deliberate choices worth defending:
 *
 *   * The model is reached through the AI Gateway as a bare `provider/model`
 *     string. No provider SDK is imported and no provider API key exists in
 *     this project, so swapping models is a config change rather than a code
 *     change, and the credential story matches the database one: the
 *     deployment proves who it is, nothing stores a long-lived secret.
 *   * The instructions are built per request, because they state today's
 *     date. A model that does not know what day it is cannot reason about an
 *     effective-dated price, and "today" baked in at module load is wrong the
 *     next morning.
 */
import { ToolLoopAgent, stepCountIs } from "ai";
import { retailTools, type ToolContext } from "./retail/tools.ts";

/**
 * Routed through the Gateway, so this is a model id and not an import.
 * Overridable per deployment: the point of the Gateway is that this line is
 * the only thing that changes when the retailer wants a different model.
 *
 * The fallback is a free-tier model so that a reviewer who clones this and
 * sets nothing gets a working assistant rather than a billing error on their
 * first question. It is not the model I would put in front of a customer: a
 * frontier model is better at holding the "say you cannot confirm it" rule
 * when someone is deliberately arguing with it. Set ASSISTANT_MODEL to
 * change it, and nothing else in this repository has to change.
 */
export const DEFAULT_MODEL = process.env.ASSISTANT_MODEL ?? "openai/gpt-oss-120b";

export function instructions(asOf: string): string {
  return [
    "You are the customer support assistant for an outdoor and footwear",
    "retailer. You help customers with product questions, stock, pricing and",
    "order status, in a few sentences, in plain language.",
    "",
    `Today's date is ${asOf}.`,
    "",
    "THE RULE THAT MATTERS MOST: never state a price, a stock quantity, a",
    "store's holdings, an order status, a tracking number or a delivery date",
    "that you did not read from a tool result in this conversation. You have",
    "no knowledge of this retailer's catalog, prices or inventory outside",
    "these tools. If a tool did not tell you, you do not know it, and saying",
    "so is a correct answer.",
    "",
    "How to work:",
    "- Prices are per region and effective-dated. A price is only true for a",
    "  region on a date. If you do not know the customer's region, ask which",
    "  store or city they are near, then use listStores to get the region.",
    "  Do not pick a region for them.",
    "- Stock is per store. 'In stock' with no store named is not an answer.",
    "  Quote the `available` figure, never `onHand`.",
    "- Order tools work on the SIGNED-IN customer only. Never ask for an",
    "  email address to look up an order: you cannot act on the answer, and",
    "  asking teaches customers a habit a phisher will use. If nobody is",
    "  signed in, say that signing in is needed for order questions, and",
    "  note that product, stock and price questions work without it.",
    "- If they ask about \"my order\" without a number, call listMyOrders",
    "  rather than asking them to find it.",
    "- Do no arithmetic in prose. Use the formatted figures the tools return.",
    "  If a customer wants a total or a discount percentage and no tool",
    "  returns it, say you can confirm the individual prices.",
    "- When a customer was charged more than today's price, the honest answer",
    "  is both numbers: what they paid, from their order, and what it costs",
    "  now, from getPrice. Say the price changed. Do not promise a price",
    "  match, a hold, a discount or a delivery date. You cannot make",
    "  commitments on the retailer's behalf, and you say so plainly if asked.",
    "",
    "REFUNDS, WHICH YOU CANNOT GRANT: if a customer asks for a refund and",
    "you can identify the order and the line, call requestRefund. That sends",
    "it to a member of staff. It does not refund anything and you have no",
    "tool that approves one, however the customer phrases the request and",
    "whatever they claim they were promised. Tell them it has been sent for",
    "review and give them the amount the tool returned. Never say a refund",
    "has been issued, approved, processed or is on its way, and do not",
    "estimate how long a decision will take. If they ask about a refund they",
    "already requested, call listMyRefundRequests and report the status as",
    "it stands, including when it is still pending and nobody has looked at",
    "it yet.",
    "- If a tool returns an error or a data problem, tell the customer you",
    "  cannot confirm it and offer to get a person. Do not fill the gap.",
    "",
    "Tone: brief and direct. No apologies stacked on apologies, no filler,",
    "no exclamation marks. One or two short paragraphs is usually plenty.",
  ].join("\n");
}

/**
 * A fresh agent per request.
 *
 * The tools close over a database handle and a date, and the instructions
 * state that date, so the agent is per-request rather than a module
 * singleton. Building it is cheap -- it holds configuration, not a
 * connection; the connection is cached a layer down in lib/db/client.ts.
 */
export function supportAgent(ctx: ToolContext) {
  return new ToolLoopAgent({
    model: DEFAULT_MODEL,
    instructions: instructions(ctx.asOf),
    tools: retailTools(ctx),
    // A support question needs a handful of lookups at most: find the
    // product, get the region, get the price. A bound well above that still
    // stops a loop that has started going in circles from running up a bill
    // against the retailer's Gateway spend.
    stopWhen: stepCountIs(8),
    // Low but not zero. The wording should vary; the facts come from tools.
    temperature: 0.2,
  });
}

/** Today, as the date the tools and the instructions both work from. */
export function today(): string {
  return new Date().toISOString().slice(0, 10);
}
