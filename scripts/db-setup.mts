/**
 * Sets up everything the assistant needs, in one command.
 *
 *   npm run db:setup
 *
 * Three stores' worth of setup, deliberately in one script so a reviewer runs
 * one thing:
 *
 *   1. The retailer's schema and demo data. This stands in for RDS inside
 *      their VPC.
 *   2. The assistant's own schema: Better Auth's tables, created by the
 *      library's own migration planner so they match the installed version,
 *      plus the conversation tables.
 *   3. Two demo customers whose email addresses match the orders in the seed,
 *      so the order-lookup tool has something to find.
 *
 * Idempotent. Run it again after changing a schema and it will add what is
 * missing without dropping what is there. The retailer's seed does truncate
 * and reload, because it is demo data and being able to reset it is the
 * point.
 */
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { getMigrations } from "better-auth/db/migration";
import { authOptions, getAuth } from "../lib/auth/index.ts";
import { assistantStore } from "../lib/auth/store.ts";

const retailerUrl = process.env.RETAILER_DATABASE_URL;
if (!retailerUrl) {
  console.error(
    "RETAILER_DATABASE_URL is not set.\n\n" +
      "Either start the throwaway local database:\n" +
      "    npm run db:local\n\n" +
      "or point it at a Postgres that is NOT hosted on Vercel. The premise " +
      "of this design is that the retailer's data stays in their own estate.",
  );
  process.exit(1);
}

const here = new URL(".", import.meta.url);
const pool = new Pool({ connectionString: retailerUrl, max: 1 });

/** Demo customers. The emails match the orders in lib/db/seed.sql. */
const DEMO_USERS = [
  { name: "Dana Reyes", email: "dana.reyes@example.com" },
  { name: "Sam Okafor", email: "sam.okafor@example.com" },
  // The support lead who approves refunds. An ordinary account: what makes
  // it staff is being listed in STAFF_EMAILS on the server, not anything
  // stored on the user record, so the role cannot be granted by signing up.
  { name: "Priya Raman", email: "priya.raman@ridgeline.example" },
];

/**
 * A fixed password for the demo accounts, overridable.
 *
 * The exercise allows test credentials for a public demo, and a reviewer
 * needs to be able to sign in. It is in the README rather than hidden, which
 * is the honest way to ship a demo credential: findable on purpose, and
 * clearly not protecting anything.
 */
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? "demo-password-2026";

try {
  /* ---- 1. the retailer's system of record ------------------------------ */

  for (const file of ["schema.sql", "seed.sql"]) {
    const text = await readFile(new URL(`../lib/db/${file}`, here), "utf8");
    await pool.query(text);
    console.log(`applied lib/db/${file}`);
  }

  const { rows: counts } = await pool.query(`
    select
      (select count(*)::int from stores)    as stores,
      (select count(*)::int from products)  as products,
      (select count(*)::int from variants)  as variants,
      (select count(*)::int from inventory) as inventory,
      (select count(*)::int from prices)    as prices,
      (select count(*)::int from orders)    as orders
  `);
  console.log("  retailer rows:", counts[0]);

  /* ---- 2. the assistant's own store ------------------------------------ */

  // The schema has to exist before Better Auth migrates into it.
  await pool.query(`create schema if not exists assistant`);
  console.log('created schema "assistant"');

  // Release the retailer pool before the auth work begins. Better Auth
  // introspects the database through its own pool, and the throwaway local
  // server (npm run db:local) serves one client at a time, so two pools open
  // at once is how that step fails. A real Postgres does not care, but there
  // is no reason to hold a connection that is finished with.
  await pool.end();

  // The library plans its own migration against the live database, so the
  // tables match the installed version rather than a SQL file that drifts.
  const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(
    authOptions(),
  );
  if (toBeCreated.length === 0 && toBeAdded.length === 0) {
    console.log("auth tables already current");
  } else {
    await runMigrations();
    const created = toBeCreated.map((t) => t.table).join(", ");
    const altered = toBeAdded.map((t) => t.table).join(", ");
    console.log(
      "migrated auth tables" +
        (created ? `, created: ${created}` : "") +
        (altered ? `, altered: ${altered}` : ""),
    );
  }

  // After the auth migration, not before: the conversations table has a
  // foreign key to Better Auth's `user` table, which does not exist until
  // that migration has run. Applied through the assistant store's own pool,
  // which the migration has already opened.
  for (const file of ["conversations.sql", "refunds.sql"]) {
    const sql = await readFile(new URL(`../lib/auth/${file}`, here), "utf8");
    await assistantStore().query(sql);
    console.log(`applied lib/auth/${file}`);
  }

  /* ---- 3. demo customers ----------------------------------------------- */

  const auth = getAuth();
  for (const user of DEMO_USERS) {
    try {
      await auth.api.signUpEmail({
        body: { ...user, password: DEMO_PASSWORD },
      });
      console.log(`created demo user ${user.email}`);
    } catch (err) {
      // Already present is the normal case on a re-run, and not worth
      // failing over. Anything else is worth seeing.
      const message = err instanceof Error ? err.message : String(err);
      if (/exist/i.test(message)) {
        console.log(`demo user ${user.email} already exists`);
      } else {
        console.warn(`could not create ${user.email}: ${message}`);
      }
    }
  }

  console.log(
    `\nready. Sign in as ${DEMO_USERS[0]!.email} with the password in the README.`,
  );
} finally {
  // end() twice is safe; the retailer pool is normally closed above.
  await pool.end().catch(() => {});
  await assistantStore().end().catch(() => {});
}
