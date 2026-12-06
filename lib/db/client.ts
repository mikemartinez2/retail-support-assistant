import { Pool } from "pg";
import { attachDatabasePool } from "@vercel/functions";
import { getDatabaseCredential } from "../credentials.ts";
import type { Rows } from "../retail/queries.ts";

/**
 * The connection to the retailer's database.
 *
 * Read-only by intent. This application answers questions about the
 * retailer's data; it does not write to their system of record. Nothing in
 * lib/retail/queries.ts issues an INSERT, UPDATE or DELETE, and the
 * production Vault role (`retail-readonly`) hands out credentials that could
 * not run one anyway. The restriction lives in the database grant, not in
 * the good intentions of the application code.
 *
 * That matters more than it sounds. The model decides which of these queries
 * to run, driven by text a member of the public typed. The blast radius of
 * "the model was talked into something odd" has to be bounded by what the
 * credential is permitted to do, not by the prompt.
 *
 * Note which driver this is. `pg` rather than `postgres.js` because it is
 * what Vercel's own documentation builds on: `attachDatabasePool` takes a
 * `pg` Pool, and the RDS IAM pattern in lib/credentials.ts passes
 * `signer.getAuthToken` as a pg `password`. Using the driver the platform's
 * guidance assumes means the production path is a change of credential
 * source rather than a change of data layer.
 */

let pool: Pool | null = null;
let expiresAt: Date | null = null;

/**
 * Connections are reused until the credential behind them is close to
 * expiring. Under the demo's `env` strategy nothing expires, so this is one
 * pool for the life of the instance; under Vault it is the lease cache
 * described in lib/credentials.ts.
 */
const RENEW_BEFORE_MS = 60_000;

function stale(): boolean {
  if (!pool) return true;
  if (!expiresAt) return false;
  return expiresAt.getTime() - Date.now() < RENEW_BEFORE_MS;
}

async function connection(): Promise<Pool> {
  if (stale()) {
    const previous = pool;
    const credential = await getDatabaseCredential();

    pool = new Pool({
      connectionString: credential.url,
      // Serverless: many short-lived instances, so a large pool per instance
      // is the wrong shape. Secure Compute gives a bounded set of egress IPs,
      // which is what keeps the retailer's total connection count
      // predictable as instances scale.
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });

    // Vercel's documented pattern for Fluid compute. It keeps the instance
    // alive long enough for idle connections to leave the pool cleanly,
    // instead of the instance freezing with connections still open and the
    // database holding them until its own timeout. On a database the
    // customer operates and whose connection ceiling is theirs, that is
    // their problem rather than ours, which is exactly why it is worth
    // getting right.
    attachDatabasePool(pool);

    expiresAt = credential.expiresAt;

    // Drain the old pool after the swap so in-flight queries are not cut off.
    if (previous) void previous.end().catch(() => {});
  }
  return pool!;
}

/**
 * The retailer's database as a `Rows` function, which is the only interface
 * lib/retail/queries.ts asks for.
 *
 * The SQL text is always a constant from that file; only the values travel
 * as parameters. Nothing the model or the customer typed is ever
 * concatenated into a statement. That is the point of keeping every query in
 * one file: the set of statements this application can run is fixed when it
 * is built and can be read in full.
 */
export const queryRows: Rows = async <T,>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> => {
  const db = await connection();
  const result = await db.query(sql, params);
  return result.rows as T[];
};
