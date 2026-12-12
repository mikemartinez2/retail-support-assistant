import { convertToModelMessages, type UIMessage } from "ai";
import {
  createSupportAgent,
  resolveFallbackModel,
  resolveModelChoice,
  today,
} from "@/lib/agent.ts";
import { credentialStrategy } from "@/lib/credentials.ts";
import { queryRows } from "@/lib/db/client.ts";
import { readSessionEmail } from "@/lib/session.ts";

/**
 * Chat endpoint running on Vercel Fluid Compute (Node runtime).
 *
 * 1. Reads the signed customer session cookie on the server (model cannot spoof it).
 * 2. Runs ToolLoopAgent through Vercel AI Gateway with automatic provider failover.
 * 3. Streams both tool provenance and per-turn telemetry (model, latency, tokens, cost).
 */

export const maxDuration = 60;

export interface TurnMetadata {
  requestedModel: string;
  servedModel: string;
  fallbackModel: string;
  failoverSimulated: boolean;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  costUsd?: string;
}

export async function POST(req: Request) {
  let messages: UIMessage[];
  let requestedModel: string | undefined;
  let simulateFailover = false;

  try {
    const body = (await req.json()) as {
      messages: UIMessage[];
      model?: string;
      simulateFailover?: boolean;
    };
    messages = body.messages;
    requestedModel = body.model;
    simulateFailover = Boolean(body.simulateFailover);
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  if (!Array.isArray(messages) || messages.length === 0) {
    return Response.json({ error: "No messages provided." }, { status: 400 });
  }

  if (credentialStrategy() === "env" && !process.env.RETAILER_DATABASE_URL) {
    return Response.json(
      { error: "RETAILER_DATABASE_URL is not configured." },
      { status: 503 },
    );
  }

  // Identity comes from the signed HTTP-only cookie, never from chat text.
  const customerEmail = readSessionEmail(req.headers.get("cookie"));
  const primaryModel = resolveModelChoice(requestedModel);
  const fallbackModel = resolveFallbackModel(primaryModel);

  // When the demo "Simulate failover" toggle is on, bypass the primary model
  // and route straight to the configured fallback model through AI Gateway.
  const activeModel = simulateFailover ? fallbackModel : primaryModel;
  const activeFallback = simulateFailover
    ? resolveFallbackModel(fallbackModel)
    : fallbackModel;

  const startedAt = Date.now();
  let servedModel = activeModel;
  let totalCostUsd = 0;
  let hasGatewayCost = false;

  const agent = createSupportAgent(
    { rows: queryRows, asOf: today(), customerEmail },
    { model: activeModel, fallbackModel: activeFallback },
  );

  const result = await agent.stream({
    messages: await convertToModelMessages(messages),
  });

  return result.toUIMessageStreamResponse({
    sendReasoning: false,
    messageMetadata: ({ part }): TurnMetadata | undefined => {
      if (part.type === "finish-step") {
        if (part.response.modelId) {
          servedModel = part.response.modelId;
        }
        const gatewayMeta = part.providerMetadata?.gateway as
          | { cost?: string | number; totalCost?: string | number }
          | undefined;
        const stepCost = Number(gatewayMeta?.cost ?? gatewayMeta?.totalCost);
        if (Number.isFinite(stepCost) && stepCost > 0) {
          totalCostUsd += stepCost;
          hasGatewayCost = true;
        }
        return undefined;
      }

      if (part.type === "finish") {
        return {
          requestedModel: primaryModel,
          servedModel,
          fallbackModel,
          failoverSimulated: simulateFailover,
          latencyMs: Date.now() - startedAt,
          inputTokens: part.totalUsage.inputTokens,
          outputTokens: part.totalUsage.outputTokens,
          totalTokens: part.totalUsage.totalTokens,
          costUsd: hasGatewayCost ? `$${totalCostUsd.toFixed(6)}` : undefined,
        };
      }

      return undefined;
    },
    onError: (error) => {
      console.error("[chat]", error);
      if (process.env.NODE_ENV !== "production") {
        const detail = error instanceof Error ? error.message : String(error);
        if (/oidc|unauthor|authentication|api key|AI_GATEWAY/i.test(detail)) {
          return "AI Gateway has no credentials locally. Run `npx vercel link` then `vercel env pull`, or set AI_GATEWAY_API_KEY.";
        }
        return `Dev error: ${detail}`;
      }
      return "Unable to reach the retailer's systems right now. Please try again.";
    },
  });
}
