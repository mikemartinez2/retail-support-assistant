import { ToolLoopAgent, stepCountIs } from "ai";
import { retailTools, type ToolContext } from "./retail/tools.ts";

/**
 * Support assistant built with Vercel AI SDK (ToolLoopAgent) and AI Gateway.
 *
 * Models are plain "provider/model" strings resolved by Vercel AI Gateway using
 * the deployment's OIDC token. There are no provider SDK imports and no static
 * provider API keys in this codebase.
 */

export const MODEL_OPTIONS = [
  { id: "openai/gpt-oss-120b", label: "OpenAI GPT-OSS 120B (free tier)" },
  { id: "openai/gpt-oss-20b", label: "OpenAI GPT-OSS 20B (fast fallback)" },
  { id: "google/gemini-2.5-flash", label: "Google Gemini 2.5 Flash" },
  { id: "anthropic/claude-haiku-4.5", label: "Anthropic Claude Haiku 4.5" },
] as const;

export const DEFAULT_MODEL =
  process.env.ASSISTANT_MODEL ?? MODEL_OPTIONS[0].id;

export const DEFAULT_FALLBACK =
  process.env.FALLBACK_MODEL ?? MODEL_OPTIONS[1].id;

const ALLOWED_MODELS = new Set<string>([
  ...MODEL_OPTIONS.map((m) => m.id),
  DEFAULT_MODEL,
  DEFAULT_FALLBACK,
]);

export function resolveModelChoice(requested?: string): string {
  if (requested && ALLOWED_MODELS.has(requested)) return requested;
  return DEFAULT_MODEL;
}

/** Picks a fallback model that differs from the primary model. */
export function resolveFallbackModel(primary: string): string {
  if (DEFAULT_FALLBACK !== primary) return DEFAULT_FALLBACK;
  return MODEL_OPTIONS.find((m) => m.id !== primary)?.id ?? DEFAULT_FALLBACK;
}

export function buildInstructions(asOf: string): string {
  return [
    "You are the customer support assistant for Ridgeline Outfitters.",
    "Answer questions about products, per-store stock, regional pricing, and customer orders in plain, concise language.",
    "",
    `Today's date is ${asOf}.`,
    "",
    "Strict grounding rule: never state a price, stock count, store holding, order status, tracking number, or delivery date unless you read it from a tool result in this conversation. If a tool did not return the fact, say you cannot confirm it.",
    "",
    "Guidelines:",
    "- Prices are per region and effective-dated. If you do not know the customer's region, ask which city or store they are near and call listStores first.",
    "- Stock is per store. Always name the store and quote `available` (never `onHand`).",
    "- Order tools use the signed-in customer's server session cookie. Never ask a customer for their email address. If nobody is signed in, tell them to pick a demo account in the header to check orders.",
    "- If the customer asks about their orders without giving an order number, call listMyOrders first.",
    "- Quote pre-formatted dollar strings from the tools verbatim. Do not compute totals or discount percentages in prose.",
    "- When a customer paid more than today's price, state both numbers clearly (what they paid on the order and today's price from getPrice) and note that the price changed. Do not promise refunds, price matches, or holds.",
    "- Keep answers short (one or two brief paragraphs) and direct.",
  ].join("\n");
}

export interface AgentOptions {
  model?: string;
  fallbackModel?: string;
}

export function createSupportAgent(ctx: ToolContext, options: AgentOptions = {}) {
  const model = resolveModelChoice(options.model);
  const fallback = options.fallbackModel ?? resolveFallbackModel(model);
  const enforceZdr = process.env.GATEWAY_ZDR === "true";

  return new ToolLoopAgent({
    model,
    instructions: buildInstructions(ctx.asOf),
    tools: retailTools(ctx),
    stopWhen: stepCountIs(8),
    temperature: 0.2,
    // AI Gateway routing policy: automatic provider failover + usage tagging.
    // Set GATEWAY_ZDR=true in production to restrict routing to zero-data-retention providers.
    providerOptions: {
      gateway: {
        models: [fallback],
        tags: ["retail-support"],
        ...(enforceZdr ? { zeroDataRetention: true } : {}),
      },
    },
  });
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}
