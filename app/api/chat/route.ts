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
import { convertToModelMessages, type UIMessage } from "ai";
import { supportAgent, today } from "@/lib/agent.ts";
import { queryRows } from "@/lib/db/client.ts";
import { credentialStrategy } from "@/lib/credentials.ts";

/**
 * Long enough for a few tool calls and a streamed answer, short enough that
 * a wedged request fails rather than hanging a customer's browser.
 */
export const maxDuration = 60;

export async function POST(req: Request) {
  let messages: UIMessage[];
  try {
    ({ messages } = (await req.json()) as { messages: UIMessage[] });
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

  const asOf = today();
  const agent = supportAgent({ rows: queryRows, asOf });

  const result = await agent.stream({
    messages: await convertToModelMessages(messages),
  });

  return result.toUIMessageStreamResponse({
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
