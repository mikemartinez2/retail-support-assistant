import { headers } from "next/headers";
import { Chat } from "./chat.tsx";
import { DEFAULT_FALLBACK, DEFAULT_MODEL, MODEL_OPTIONS } from "@/lib/agent.ts";
import { credentialStrategy, databaseHostLabel } from "@/lib/credentials.ts";
import { DEMO_CUSTOMERS, readSessionEmail } from "@/lib/session.ts";

/**
 * Dynamic server entry point. Reads runtime metadata and the signed session
 * cookie on the server so only safe display labels reach the browser.
 */
export const dynamic = "force-dynamic";

export default async function Home() {
  const h = await headers();
  const initialEmail = readSessionEmail(h.get("cookie"));

  return (
    <Chat
      initialEmail={initialEmail}
      demoCustomers={[...DEMO_CUSTOMERS]}
      models={[...MODEL_OPTIONS]}
      defaultModel={DEFAULT_MODEL}
      defaultFallback={DEFAULT_FALLBACK}
      runtime={{
        region: process.env.VERCEL_REGION ?? "local",
        strategy: credentialStrategy(),
        dbHost: databaseHostLabel(),
      }}
    />
  );
}
