import pg from "pg";
export async function seed(db, restaurants, dishes) {
  await db.query(
    "CREATE TABLE IF NOT EXISTS restaurants(id text primary key, record json not null)",
  );
  await db.query(
    "CREATE TABLE IF NOT EXISTS dishes(id text primary key, restaurant_id text references restaurants(id), record json not null)",
  );
  await db.query(
    "INSERT INTO restaurants SELECT x->>'id', x FROM json_array_elements($1::json) AS x ON CONFLICT(id) DO UPDATE SET record=excluded.record",
    [JSON.stringify(restaurants)],
  );
  await db.query(
    "INSERT INTO dishes SELECT x->>'id',x->>'restaurant_id',x FROM json_array_elements($1::json) AS x ON CONFLICT(id) DO UPDATE SET restaurant_id=excluded.restaurant_id,record=excluded.record",
    [JSON.stringify(dishes)],
  );
}
export async function loadCatalog() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT (SELECT json_agg(record ORDER BY id) FROM restaurants) AS restaurants, (SELECT json_agg(record ORDER BY id) FROM dishes) AS dishes",
    );
    return rows[0];
  } finally {
    await client.end();
  }
}
