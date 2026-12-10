/**
 * The chat endpoint.
 *
 * Reads the conversation the browser holds, runs the agent, and streams the
 * result back in the UI message format the client's `useChat` understands --
 * which is what carries the tool calls to the browser, not just the prose.
 * Showing the customer's question being turned into database lookups is half
 * the point of the demo; a plain text stream would hide it.
 *
 * This runs on the Node runtime, which is Next's default and the reason
 * there is no `runtime` export here -- with Cache Components enabled the
 * segment config is rejected outright. It matters that it is Node and not
 * Edge: this talks to Postgres over TCP, and in the production design it
 * reaches the retailer's private network through Secure Compute, which is a
 * Node-runtime feature.
 */
import {
  convertToModelMessages,
  createIdGenerator,
  type UIMessage,
} from "ai";
import { supportAgent, today } from "@/lib/agent.ts";
import { queryRows } from "@/lib/db/client.ts";
import { credentialStrategy } from "@/lib/credentials.ts";
import { getAuth } from "@/lib/auth/index.ts";
import { conversationIdFor, saveTurn } from "@/lib/conversations.ts";
import {
  createRequest as createRefundRequest,
  listForUser as listRefundsForUser,
} from "@/lib/refunds.ts";
import type { RefundPort } from "@/lib/retail/tools.ts";

/**
 * Long enough for a few tool calls and a streamed answer, short enough that
 * a wedged request fails rather than hanging a customer's browser.
 */
export const maxDuration = 60;

export async function POST(req: Request) {
  let messages: UIMessage[];
  let requestedConversationId: string | undefined;
  try {
    const body = (await req.json()) as {
      messages: UIMessage[];
      conversationId?: string;
    };
    messages = body.messages;
    requestedConversationId = body.conversationId;
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  if (!Array.isArray(messages) || messages.length === 0) {
    return Response.json({ error: "No messages." }, { status: 400 });
  }

  // Fail before spending a model call. Without a database the assistant has
  // no tools worth calling, and an assistant with no tools is exactly the
  // thing this design exists to avoid: a model answering retail questions
  // from memory.
  if (credentialStrategy() === "env" && !process.env.RETAILER_DATABASE_URL) {
    return Response.json(
      {
        error:
          "The retailer's database is not configured. Set " +
          "RETAILER_DATABASE_URL and run `npm run db:setup`.",
      },
      { status: 503 },
    );
  }

  // Who is asking, decided here and not by the model.
  //
  // The session is read from the request's own cookies on the server. By the
  // time the agent exists, the identity it will use for order lookups is
  // already fixed and is not reachable from anything the conversation
  // contains. A prompt injection can change what the model says; it cannot
  // change this line.
  const session = await getAuth().api.getSession({ headers: req.headers });
  const customerEmail = session?.user.email ?? null;

  // Conversations are stored per signed-in customer. Anonymous visitors can
  // use the assistant for product, stock and price questions; what they say
  // is not written down, because there is no account to attach it to and
  // inventing one to hold it would be worse.
  const conversationId = session
    ? await conversationIdFor(session.user.id, requestedConversationId)
    : null;

  // The refund queue, bound to this session's user before the agent exists.
  //
  // Same shape as the identity above and for the same reason. The port
  // closes over `session.user.id`, so there is no argument anywhere in the
  // tool schema that says whose queue to write to. Null when signed out,
  // which makes requestRefund refuse rather than write an orphan row.
  const refunds: RefundPort | null = session
    ? {
        create: (input) =>
          createRefundRequest({
            ...input,
            userId: session.user.id,
            email: session.user.email,
          }),
        listForCustomer: () => listRefundsForUser(session.user.id),
      }
    : null;

  const asOf = today();
  const agent = supportAgent({ rows: queryRows, asOf, customerEmail, refunds });

  const result = await agent.stream({
    messages: await convertToModelMessages(messages),
  });

  return result.toUIMessageStreamResponse({
    // The client needs to know which conversation this became, so a new one
    // can be resumed on the next request.
    headers: conversationId ? { "x-conversation-id": conversationId } : undefined,

    // Without this, `onFinish` is handed only the messages this turn
    // generated, so what the customer actually asked is never written down.
    // The conversation list showed every row as "Untitled" and a resumed
    // conversation was a column of answers with no questions above them.
    // Passing the messages in means the callback sees the whole thread.
    originalMessages: messages,

    // Without this the AI SDK gives the response message an id of "", and
    // id is the primary key of assistant.messages. Every answer the server
    // wrote then upserted onto one shared row, which kept the conversation_id
    // of whichever conversation created it first. Two symptoms, one cause:
    // conversations looked like they were missing their last answer, because
    // that answer had gone to a row belonging to somebody else's thread.
    //
    // The second symptom is the one that matters here. loadConversation
    // filters by user_id, so a customer cannot read a row outside their own
    // conversations, but one customer's answer could land in a row that
    // another customer's conversation owned, and then they could. For a
    // project whose whole argument is that the data boundary holds, this was
    // the worst available bug.
    //
    // Answers kept appearing anyway because the next request re-sent the
    // whole thread, and the client had given its own copy a real id. Each
    // turn's answer was saved by the turn after it, which is why only the
    // most recent one was ever missing.
    generateMessageId: createIdGenerator({ prefix: "msg", size: 24 }),

    onFinish: async ({ messages: finished, isAborted }) => {
      // Nothing is stored for anonymous visitors, and nothing is stored for
      // a turn that was cut off: a conversation that ends mid-sentence reads
      // as a broken product when the customer comes back to it.
      if (!session || !conversationId || isAborted) return;
      try {
        await saveTurn(session.user.id, conversationId, finished);
      } catch (err) {
        // A failed write loses history. It must not lose the answer the
        // customer is already reading.
        console.error("[chat] could not save conversation", err);
      }
    },

    // Tool inputs and outputs go to the browser so the UI can show which
    // lookups produced the answer. Safe here because every tool in this
    // application reads public catalog data or data the customer already
    // authenticated to with their order number and email -- it would not be
    // safe for a tool that read anything broader, and that is a judgement
    // per tool rather than a default.
    sendReasoning: false,
    onError: (error) => {
      // The message from a failed model or database call can carry a
      // connection string or a provider detail, so a customer never sees it.
      // The operator gets the whole thing in the log.
      console.error("[chat]", error);

      // Outside production, say what is actually wrong. Found by running the
      // thing: the first failure anyone hits on a fresh clone is the Gateway
      // having no credentials, and "something went wrong" sends them reading
      // the database code instead of linking their project. In production the
      // same error gets the generic sentence, because telling a member of the
      // public which upstream is unauthenticated tells them nothing they
      // need and something an attacker would like.
      if (process.env.NODE_ENV !== "production") {
        const detail = error instanceof Error ? error.message : String(error);
        if (/oidc|unauthor|authentication|api key|AI_GATEWAY/i.test(detail)) {
          return (
            "The AI Gateway has no credentials in this environment. Run " +
            "`npx vercel link` then `vercel env pull`, or set " +
            "AI_GATEWAY_API_KEY. See the README."
          );
        }
        return `Development error (not shown in production): ${detail}`;
      }

      return (
        "Something went wrong reaching the retailer's systems. Nothing " +
        "above this point is affected."
      );
    },
  });
}
