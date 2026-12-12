import { Pool } from "pg";
import { attachDatabasePool } from "@vercel/functions";
import { getDatabaseCredential } from "../credentials.ts";
import type { Rows } from "../retail/queries.ts";

/**
 * Read-only Postgres connection pool to the retailer's system of record.
 *
 * Uses `pg` + `attachDatabasePool` from `@vercel/functions`, which is Vercel's
 * recommended Fluid Compute pattern so idle connections drain cleanly before a
 * function instance suspends.
 */

let pool: Pool | null = null;
let expiresAt: Date | null = null;

const RENEW_BEFORE_MS = 60_000;

function isStale(): boolean {
  if (!pool) return true;
  if (!expiresAt) return false;
  return expiresAt.getTime() - Date.now() < RENEW_BEFORE_MS;
}

async function getPool(): Promise<Pool> {
  if (isStale()) {
    const previous = pool;
    const credential = await getDatabaseCredential();

    pool = new Pool({
      connectionString: credential.url,
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });

    attachDatabasePool(pool);
    expiresAt = credential.expiresAt;

    if (previous) void previous.end().catch(() => {});
  }
  return pool!;
}

/** Runs a parameterized read-only query against the retailer's database. */
export const queryRows: Rows = async <T,>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> => {
  const db = await getPool();
  const result = await db.query(sql, params);
  return result.rows as T[];
};
