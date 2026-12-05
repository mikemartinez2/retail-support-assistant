/**
 * Creates the retailer's schema and loads the demo data.
 *
 *   RETAILER_DATABASE_URL="postgres://..." npm run db:setup
 *
 * Kept as a script rather than a migration framework on purpose: there is one
 * database, it is a stand-in for a system that already exists in the real
 * architecture, and a reviewer should be able to recreate it in one command
 * without learning a tool.
 */
import { readFile } from "node:fs/promises";
import postgres from "postgres";

const url = process.env.RETAILER_DATABASE_URL;
if (!url) {
  console.error(
    "RETAILER_DATABASE_URL is not set.\n" +
      "Point it at a Postgres that is NOT hosted on Vercel -- the premise of " +
      "this design is that the retailer's data stays in their own estate.",
  );
  process.exit(1);
}

const here = new URL(".", import.meta.url);
const sql = postgres(url, { max: 1, onnotice: () => {} });

try {
  for (const file of ["schema.sql", "seed.sql"]) {
    const text = await readFile(new URL(`../lib/db/${file}`, here), "utf8");
    await sql.unsafe(text);
    console.log(`applied ${file}`);
  }

  // Report what landed rather than claiming success. A seed that silently
  // inserted nothing looks identical to one that worked, right up until the
  // demo.
  const [counts] = await sql`
    select
      (select count(*) from stores)    as stores,
      (select count(*) from products)  as products,
      (select count(*) from variants)  as variants,
      (select count(*) from inventory) as inventory,
      (select count(*) from prices)    as prices,
      (select count(*) from orders)    as orders
  `;
  console.log("rows:", counts);
} finally {
  await sql.end();
}
