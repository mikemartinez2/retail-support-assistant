import postgres from "postgres";
import { getDatabaseCredential } from "../credentials.ts";

/**
 * The connection to the retailer's database.
 *
 * Read-only by intent. This application answers questions about the
 * retailer's data; it does not write to their system of record. Nothing here
 * issues an INSERT, UPDATE or DELETE, and the production Vault role
 * (`retail-readonly`) hands out credentials that could not run one anyway --
 * the restriction lives in the database grant, not in the good intentions of
 * the application code.
 *
 * That matters more than it sounds. The model decides which of these queries
 * to run, driven by text a member of the public typed. The blast radius of
 * "the model was talked into doing something odd" has to be bounded by what
 * the credential is permitted to do, not by the prompt.
 */

let client: ReturnType<typeof postgres> | null = null;
let expiresAt: Date | null = null;

/**
 * Connections are reused until the credential behind them is close to
 * expiring. Under the demo's `env` strategy nothing expires, so this is one
 * connection for the life of the instance; under Vault it is the lease cache
 * described in lib/credentials.ts.
 */
const RENEW_BEFORE_MS = 60_000;

function stale(): boolean {
  if (!client) return true;
  if (!expiresAt) return false;
  return expiresAt.getTime() - Date.now() < RENEW_BEFORE_MS;
}

export async function db() {
  if (stale()) {
    const previous = client;
    const credential = await getDatabaseCredential();
    client = postgres(credential.url, {
      // Serverless: many short-lived instances, so a large pool per instance
      // is the wrong shape. Secure Compute gives a bounded set of egress IPs,
      // which is what keeps the retailer's connection count predictable.
      max: 1,
      idle_timeout: 20,
      connect_timeout: 10,
      prepare: false,
      onnotice: () => {},
    });
    expiresAt = credential.expiresAt;
    // Close the old one after the swap so in-flight queries are not cut off.
    if (previous) void previous.end({ timeout: 5 }).catch(() => {});
  }
  return client!;
}

/**
 * The retailer's database as a `Rows` function, which is the only interface
 * lib/retail/queries.ts asks for.
 *
 * `unsafe` names the fact that the SQL text is not built by the tagged
 * template -- it is a constant in queries.ts. The VALUES still travel as
 * parameters, so nothing the model or the customer typed is ever
 * concatenated into a statement. Being explicit about that is the point of
 * keeping all the SQL in one file: the set of statements this application can
 * run is fixed at build time and can be read in full.
 */
export const queryRows = async <T,>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> => {
  const client = await db();
  return (await client.unsafe(sql, params as never[])) as unknown as T[];
};
