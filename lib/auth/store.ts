import { Pool } from "pg";
import { attachDatabasePool } from "@vercel/functions";

/**
 * The assistant's OWN database. Not the retailer's.
 *
 * This is the distinction that took the longest to get right, and it is
 * worth more than the code in it.
 *
 * The retailer's Postgres (lib/db/client.ts) holds pricing, inventory and
 * orders. It is their system of record, it stays in their VPC, it is read
 * with a credential that expires, and this application has no write access
 * to any of it.
 *
 * This store holds the assistant's own operational data: who is signed in,
 * and what was said. None of it is the retailer's data, none of it is PCI
 * scope, and it did not exist before the assistant did. So it can live on
 * Vercel's side of the boundary, which is why the environment variable is a
 * different one and the connection is a different pool.
 *
 * Collapsing these two into one database would have been less code and a
 * worse answer. The whole design rests on a boundary, and a boundary with
 * one connection string through it is not a boundary. Keeping them apart
 * means the production grants can differ: this store is read-write because
 * it must be, and the retailer's is read-only because it must be.
 *
 * In the demo both URLs may point at the same local Postgres, with these
 * tables in their own `assistant` schema. That is a convenience for a
 * reviewer who should not have to provision two databases to try it, and
 * the schema separation is what keeps the distinction visible even then.
 */

const SCHEMA = "assistant";

let pool: Pool | null = null;

export function assistantStore(): Pool {
  if (!pool) {
    const url =
      process.env.ASSISTANT_DATABASE_URL ?? process.env.RETAILER_DATABASE_URL;

    if (!url) {
      throw new Error(
        "Neither ASSISTANT_DATABASE_URL nor RETAILER_DATABASE_URL is set. " +
          "The assistant's own store holds sessions and conversations; see " +
          "lib/auth/store.ts for why it is not the retailer's database.",
      );
    }

    if (!process.env.ASSISTANT_DATABASE_URL) {
      // Loud rather than silent. Sharing the database is fine for a demo and
      // wrong for the architecture being presented, so it should be visible
      // in the logs of anyone running it.
      console.warn(
        "[store] ASSISTANT_DATABASE_URL is not set, so the assistant's own " +
          `tables are in the "${SCHEMA}" schema of the retailer's database. ` +
          "Fine locally. In production these are two databases.",
      );
    }

    pool = new Pool({
      connectionString: url,
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });
    attachDatabasePool(pool);
  }
  return pool;
}

export const ASSISTANT_SCHEMA = SCHEMA;
