/**
 * Starts an in-memory Postgres (PGlite over TCP) for local development.
 * Applies lib/db/schema.sql and lib/db/seed.sql automatically on boot.
 * Run with: npm run db:local
 */
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { readFile } from "node:fs/promises";

const PORT = Number(process.env.PGLITE_PORT ?? 5432);

const db = new PGlite();
for (const file of ["schema.sql", "seed.sql"]) {
  const path = new URL(`../lib/db/${file}`, import.meta.url);
  await db.exec(await readFile(path, "utf8"));
  console.log(`applied lib/db/${file}`);
}

const server = new PGLiteSocketServer({
  db,
  port: PORT,
  host: "127.0.0.1",
  maxConnections: 10,
});
await server.start();

console.log(
  `\nPGlite listening on 127.0.0.1:${PORT}\n` +
    `Set in .env.local:\n  RETAILER_DATABASE_URL="postgres://postgres@127.0.0.1:${PORT}/postgres"\n` +
    `In-memory only. Press Ctrl-C to stop.`,
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void server.stop().then(() => db.close()).then(() => process.exit(0));
  });
}
