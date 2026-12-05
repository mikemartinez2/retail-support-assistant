import { Chat } from "./chat.tsx";
import { credentialStrategy } from "@/lib/credentials.ts";

/**
 * A server component, so the credential strategy is read on the server and
 * only the NAME of the strategy reaches the browser. The browser is told
 * which path produced the database credential; it is never told the
 * credential.
 *
 * Note that this page prerenders -- `next build` reports it as static -- so
 * the strategy is read at build time, not per request. That is correct rather
 * than a leak in the caching: which credential path a deployment uses is a
 * deployment-time choice, set by an environment variable, and it cannot
 * change between two requests to the same deployment. A value that genuinely
 * varied per request (a lease expiry, say) would have to be fetched from the
 * client or read in a dynamic segment instead.
 */
export default function Home() {
  return <Chat strategy={credentialStrategy()} />;
}
