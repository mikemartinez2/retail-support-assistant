/**
 * A throwaway stand-in for the retailer's Postgres, for local development.
 *
 *   npm run db:local
 *
 * This serves PGlite -- Postgres compiled to WASM -- over the real Postgres
 * wire protocol on a TCP port, so `postgres.js` connects to it exactly as it
 * would to RDS. Schema and seed are applied on start. Nothing is installed
 * and nothing persists: stop it and the data is gone.
 *
 * Why this exists: a reviewer should be able to clone the repo and have the
 * assistant working, without provisioning a database first. The deployed
 * demo still points at a hosted Postgres, because a function that keeps its
 * database in memory loses it on every cold start -- which is precisely why
 * this script is for development and says so.
 *
 * It does not weaken the architecture being presented. The whole point is
 * that the retailer's data stays in the retailer's estate; a local
 * stand-in is a stand-in either way, and this one costs nothing to run.
 */
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { readFile } from "node:fs/promises";

const PORT = Number(process.env.PGLITE_PORT ?? 5432);

const db = new PGlite();
for (const file of ["schema.sql", "seed.sql"]) {
  const path = new URL(`../lib/db/${file}`, import.meta.url);
  await db.exec(await readFile(path, "utf8"));
  console.log(`applied ${file}`);
}

// The assistant's own schema has to exist before `npm run db:setup` migrates
// the auth tables into it. Only the schema: the tables are created by Better
// Auth's own migration planner, so they match the installed version rather
// than a copy that drifts. See lib/auth/store.ts for why these live apart
// from the retailer's tables even when they share a database locally.
await db.exec(`create schema if not exists assistant`);
console.log('created schema "assistant"');

const [counts] = (
  await db.query<Record<string, number>>(`
    select (select count(*)::int from products)  as products,
           (select count(*)::int from variants)  as variants,
           (select count(*)::int from inventory) as inventory,
           (select count(*)::int from prices)    as prices,
           (select count(*)::int from orders)    as orders
  `)
).rows;
console.log("rows:", counts);

// maxConnections defaults to 1, and one is not enough. The application
// opens two pools against this server: the retailer's data and, locally,
// the assistant's own tables in an "assistant" schema of the same database.
// With the default the second pool is refused and every order question dies
// with ECONNRESET, which reads as the identity check working when it is
// really the database refusing to answer. Queries are queued inside PGlite
// regardless, so raising this costs nothing but lets both pools connect.
const server = new PGLiteSocketServer({
  db,
  port: PORT,
  host: "127.0.0.1",
  maxConnections: 10,
});
await server.start();

console.log(
  `\nlistening on 127.0.0.1:${PORT}\n\n` +
    `  RETAILER_DATABASE_URL="postgres://postgres@127.0.0.1:${PORT}/postgres"\n\n` +
    `In-memory and not persisted. Stop with Ctrl-C.`,
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void server.stop().then(() => db.close()).then(() => process.exit(0));
  });
}
