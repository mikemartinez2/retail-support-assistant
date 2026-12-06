/**
 * The signed-in customer's conversation list.
 *
 * Anonymous callers get an empty list rather than a 401. There is nothing to
 * hide and nothing to show, and a UI that has to special-case an error
 * response to render an empty strip is a UI with a bug in it later.
 *
 * The session is read through `headers()` from next/headers rather than from
 * the Request. Both work, but `headers()` is a dynamic API that Next
 * recognises, which is what stops this route being prerendered at build
 * time. With Cache Components enabled a GET handler that Next cannot see
 * depending on the request is treated as static, and this one was: the build
 * failed trying to open a database connection with no URL. Reading the
 * session the idiomatic way is also what declares the route request-scoped.
 */
import { headers } from "next/headers";
import { getAuth } from "@/lib/auth/index.ts";
import { listConversations } from "@/lib/conversations.ts";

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
export async function GET() {
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session) return Response.json({ conversations: [] });

  return Response.json({
    conversations: await listConversations(session.user.id),
  });
}
