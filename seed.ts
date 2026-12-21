import pg from "pg";
import { seed } from "./catalog.ts";
if (!process.env.DATABASE_URL)
  throw Error("Set DATABASE_URL to seed PostgreSQL");
process.env.CATALOG_SOURCE = "files";
const { restaurants, dishes } = await import("./commerce.ts");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  await db.query("BEGIN");
  await seed(db, restaurants, dishes);
  await db.query("COMMIT");
  console.log("Catalog updated", restaurants.length, dishes.length);
} catch (err) {
  await db.query("ROLLBACK");
  throw err;
} finally {
  await db.end();
}
