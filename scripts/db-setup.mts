/**
 * Applies the retailer's schema and demo seed data to RETAILER_DATABASE_URL.
 * Run with: npm run db:setup
 */
import { readFile } from "node:fs/promises";
import { Pool } from "pg";

const retailerUrl = process.env.RETAILER_DATABASE_URL;
if (!retailerUrl) {
  console.error(
    "RETAILER_DATABASE_URL is not set. Start a local DB with `npm run db:local` or set an external Postgres URL in .env.local.",
  );
  process.exit(1);
}

const here = new URL(".", import.meta.url);
const pool = new Pool({ connectionString: retailerUrl, max: 1 });

try {
  for (const file of ["schema.sql", "seed.sql"]) {
    const sql = await readFile(new URL(`../lib/db/${file}`, here), "utf8");
    await pool.query(sql);
    console.log(`applied lib/db/${file}`);
  }

  const { rows } = await pool.query(`
    select
      (select count(*)::int from stores)    as stores,
      (select count(*)::int from products)  as products,
      (select count(*)::int from variants)  as variants,
      (select count(*)::int from inventory) as inventory,
      (select count(*)::int from prices)    as prices,
      (select count(*)::int from orders)    as orders
  `);
  console.log("retailer rows:", rows[0]);
} finally {
  await pool.end();
}
