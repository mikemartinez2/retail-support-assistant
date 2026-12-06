/**
 * One conversation's messages, for resuming it.
 *
 * The ownership check is inside loadConversation's query, so a conversation
 * belonging to someone else comes back as an empty message list. Identical
 * to one that does not exist, which is the point: there is nothing to learn
 * by trying ids.
 */
import { headers } from "next/headers";
import { getAuth } from "@/lib/auth/index.ts";
import { loadConversation } from "@/lib/conversations.ts";

/**
 * Read the headers BEFORE touching getAuth().
 *
 * This looked like one expression and was not:
 *
 *   await getAuth().api.getSession({ headers: await headers() })
 *
 * evaluates `getAuth()` first, to find `.api.getSession`, and only then the
 * argument. So the connection pool was being built before `headers()` was
 * ever called, the prerender never saw a dynamic API, and the build died
 * opening a database connection with no URL. Calling headers() into a
 * variable first is what marks the route request-scoped in time for Next to
 * abandon prerendering it.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session) return Response.json({ messages: [] });

  const { id } = await params;
  return Response.json({
    messages: await loadConversation(session.user.id, id),
  });
}
