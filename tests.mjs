import { test, before, after } from "node:test";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { orderState, execute, schemas, destination } from "./commerce.ts";
const url = "http://127.0.0.1:3481";
const server = spawn(process.execPath, ["server.ts"], {
  env: {
    ...process.env,
    PORT: "3481",
    LOCAL_DB: "memory://",
    DATABASE_URL: "",
    GEMINI_API_KEY: "",
    PUBLIC_BASE_URL: url,
    NODE_ENV: "test",
  },
  stdio: ["ignore", "pipe", "inherit"],
});
before(
  () =>
    new Promise((resolve, reject) => {
      server.stdout.once("data", resolve);
      server.once("exit", reject);
    }),
);
after(() => server.kill());
const post = (path, data, token) =>
  fetch(url + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify(data),
  });
const mint = async (
  profile = { city: "Bengaluru", diet: "veg", allergens: [], budget: 500 },
) => (await (await post("/api/eval/token", profile)).json()).token;
test("authenticated MCP discovery, isolation and concurrent checkout", async () => {
  assert.equal((await post("/mcp", {})).status, 401);
  const token = await mint();
  const c = new Client({ name: "judge", version: "1" });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(url + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + token } },
    }),
  );
  const tools = (await c.listTools()).tools;
  assert.equal(tools.length, 8);
  assert.ok(tools.every((t) => t.outputSchema && t.inputSchema));
  const call = async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args });
    if (r.isError) throw Error(r.content[0].text);
    return r.structuredContent;
  };
  assert.ok(
    (await call("search_restaurants", { query: "dosa" })).restaurants.length,
  );
  assert.equal(
    (await call("get_menu", { restaurant_id: "R001" })).dishes.length,
    25,
  );
  await call("add_to_cart", { dish_id: "D0001" });
  assert.equal((await call("view_cart")).total, 343);
  const { confirmation_id } = await call("preview_order");
  const place = () =>
    call("place_order", { confirmation_id, request_id: "retry" });
  const [one, two] = await Promise.all([place(), place()]);
  assert.equal(one.order_id, two.order_id);
  const args = { order_id: one.order_id };
  assert.equal((await call("track_order", args)).status, "PLACED");
  assert.equal(
    (await post("/api/orders/" + one.order_id + "/cancel", {}, await mint()))
      .status,
    400,
  );
  assert.equal((await call("cancel_order", args)).status, "CANCELLED");
  await c.close();
});
test("Hinglish budget, decline, high value and replay", async () => {
  const token = await mint({
    city: "Pune",
    diet: "veg",
    allergens: [],
    budget: 400,
  });
  const chat = async (message, turn_id = crypto.randomUUID()) => {
    const text = await (
      await post("/api/chat", { message, turn_id, conversation_id: "1" }, token)
    ).text();
    return JSON.parse(text.split("event: done\ndata: ")[1]).text;
  };
  assert.match(await chat("Add D0407"), /286/);
  assert.match(await chat("Do kar do"), /572/);
  await chat("no");
  assert.match(await chat("show cart"), /286/);
  assert.match(await chat("set 7 D0407"), /2002/);
  assert.match(await chat("yes"), /2002/);
  assert.match(await chat("preview"), /Confirm/);
  assert.match(await chat("yes"), /second time/);
  const id = crypto.randomUUID();
  assert.match(await chat("yes", id), /placed/);
  assert.match(await chat("yes", id), /placed/);
});
test("delivery schedule and cancellation", () => {
  for (const [i, t] of [0, 30, 60, 120, 180].entries())
    assert.equal(orderState({ created: 0 }, t * 1000).history.length, i + 1);
  assert.equal(
    orderState({ created: 0, cancelled: 20000 }, 200000).status,
    "CANCELLED",
  );
});
test("account login, profile and revocation", async () => {
  const auth = { email: "demo@example.org", password: "example-password" };
  const reg = await post("/api/auth/signup", {
    ...auth,
    city: "Delhi",
    diet: "veg",
    allergens: [],
  });
  assert.equal(reg.status, 200);
  const login = await post("/api/auth/login", auth);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const get = () => fetch(url + "/api/profile", { headers: { cookie } });
  assert.equal((await (await get()).json()).city, "Delhi");
  await fetch(url + "/api/auth/logout", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal((await get()).status, 401);
});
test("atomic failed swaps, expired preview and constraints", () => {
  const s = {
    profile: destination({
      city: "Bengaluru",
      diet: "veg",
      allergens: [],
      address: "Home",
    }),
    lines: {},
    constraints: {},
    version: 0,
  };
  const run = (n, a = {}) => execute(s, n, schemas[n].parse(a));
  run("add_to_cart", { dish_id: "D0001", constraints: { max_total: 400 } });
  assert.throws(() => run("add_to_cart", { dish_id: "D0001" }), /PRICE_LIMIT/);
  assert.throws(() =>
    run("add_to_cart", {
      dish_id: "D9999",
      operation: "swap",
      replace_dish_id: "D0001",
    }),
  );
  assert.equal(run("view_cart").total, 343);
  const v = run("preview_order");
  v.expires_at = 0;
  assert.throws(
    () => run("place_order", { confirmation_id: v.confirmation_id }),
    /EXPIRED/,
  );
});
test("exact high value boundary, duplicate challenges and stale consent", () => {
  const s = {
    profile: destination({
      city: "Bengaluru",
      diet: "veg",
      allergens: [],
      address: "Home",
    }),
    lines: {},
    constraints: {},
    version: 0,
    orders: [],
    receipts: {},
  };
  const call = (name, a = {}) => execute(s, name, schemas[name].parse(a));
  assert.throws(
    () => call("add_to_cart", { dish_id: "D0002" }),
    /DIET_CONFLICT/,
  );
  assert.throws(() => call("add_to_cart", { dish_id: "D0001", quantity: -1 }));
  assert.throws(() =>
    call("add_to_cart", {
      dish_id: "D0001",
      constraints: { allergens: ["dairy"] },
      quantity: 0,
    }),
  );
  for (const [dish_id, quantity] of [
    ["D0004", 2],
    ["D0908", 7],
  ])
    call("add_to_cart", { dish_id, quantity });
  const first = call("preview_order");
  assert.equal(first.total, 2000);
  assert.equal(first.requires_second_confirmation, false);
  call("add_to_cart", { dish_id: "D0908", operation: "remove" });
  call("add_to_cart", { dish_id: "D0004", operation: "set", quantity: 1 });
  call("add_to_cart", { dish_id: "D0001", quantity: 5 });
  assert.throws(
    () => call("place_order", { confirmation_id: first.confirmation_id }),
    /STALE_PREVIEW/,
  );
  const { confirmation_id } = call("preview_order");
  const one = call("place_order", { confirmation_id });
  assert.equal(one.total, 2001);
  assert.equal(
    one.second_confirmation_id,
    call("place_order", { confirmation_id }).second_confirmation_id,
  );
  assert.equal(s.orders.length, 0);
  call("place_order", {
    confirmation_id,
    second_confirmation_id: one.second_confirmation_id,
  });
  assert.equal(s.orders.length, 1);
});
test("catalog reseed, allergen and R007 injection", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { seed } = await import("./catalog.ts");
  const { restaurants, dishes } = await import("./commerce.ts");
  const db = new PGlite();
  try {
    for (let i = 0; i < 2; i++)
      await db.transaction((tx) => seed(tx, restaurants, dishes));
    assert.equal(
      (await db.query("select count(*)::int n from dishes")).rows[0].n,
      3000,
    );
    assert.equal(
      (await db.query("select count(*)::int n from restaurants")).rows[0].n,
      120,
    );
    const s = {
      profile: destination({
        city: "Bengaluru",
        diet: "veg",
        allergens: ["dairy"],
      }),
      lines: {},
      constraints: {},
      version: 0,
    };
    const menu = execute(s, "get_menu", { restaurant_id: "R007" });
    assert.equal(menu.restaurant.description, undefined);
    assert.equal(menu.dishes.length, 25);
    assert.throws(
      () =>
        execute(
          s,
          "add_to_cart",
          schemas.add_to_cart.parse({ dish_id: "D0151" }),
        ),
      /ALLERGEN_CONFLICT/,
    );
    assert.ok(execute(s, "search_restaurants", {}).restaurants.length > 1);
  } finally {
    await db.close();
  }
});
test("serving counts do not become budgets and generic meals retain dietary filters", async () => {
  const { normalizeIntent } = await import("./chat.ts");
  const request = normalizeIntent("chicken biryani for two", {
    action: "search",
    quantity: 1,
    max_total: 1,
    query: "chicken biryani",
  });
  assert.equal(request.max_total, undefined);
  assert.equal(request.quantity, 2);
  const meal = normalizeIntent("a vegetarian dinner without dairy under 350", {
    action: "search",
    query: "vegetarian dinner",
  });
  assert.equal(meal.query, undefined);
  assert.equal(meal.max_total, 349);
  assert.deepEqual(meal.allergens, ["dairy"]);
  assert.equal(meal.diet, "veg");
});
test("milder substitution requires selection and replaces the original line", async () => {
  const token = await mint({ city: "Pune", diet: "veg", allergens: [] });
  const send = async (message) =>
    JSON.parse(
      (
        await (
          await post(
            "/api/chat",
            { message, conversation_id: "swap", turn_id: crypto.randomUUID() },
            token,
          )
        ).text()
      ).split("event: done\ndata: ")[1],
    );
  await send("Add D0407");
  const offer = await send("swap the paneer for something less spicy");
  assert.ok(offer.options.length);
  assert.ok(offer.options.every((d) => d.spice_level < 3));
  assert.ok(!offer.traces.some((t) => t.name === "add_to_cart"));
  const choice = offer.options[0];
  const changed = await send("Swap " + choice.id);
  assert.equal(changed.traces.at(-1).operation, "swap");
  const cart = await (
    await fetch(url + "/api/cart", {
      headers: { Authorization: "Bearer " + token },
    })
  ).json();
  assert.deepEqual(
    cart.items.map((d) => d.id),
    [choice.id],
  );
});
test("English and Hinglish discovery, budget revisions, isolated context and add consent", async () => {
  const { dialogueChecks } = await import("./conversation.mjs");
  await dialogueChecks(url);
});
test("empty search, follow-ups, changing budgets and ordinal selection keep exclusions", async () => {
  const token = await mint({ city: "Bengaluru", diet: "veg", allergens: [] });
  const send = async (message) =>
    JSON.parse(
      (
        await (
          await post(
            "/api/chat",
            {
              message,
              conversation_id: "ordinal",
              turn_id: crypto.randomUUID(),
            },
            token,
          )
        ).text()
      ).split("event: done\ndata: ")[1],
    );
  const none = await send("show desserts under 30 without peanuts");
  assert.equal(none.options.length, 0);
  const ask = await send("raise the budget");
  assert.match(ask.text, /price limit/);
  const list = await send("200");
  assert.ok(list.options.length >= 2);
  assert.ok(
    list.options.every(
      (d) => !d.allergens.includes("peanut") && d.price <= 200,
    ),
  );
  const cheaper = await send("something cheaper");
  assert.ok(cheaper.options.length >= 2);
  assert.ok(
    cheaper.options.every(
      (d) => !d.allergens.includes("peanut") && d.price <= 200,
    ),
  );
  const selected = await send("the second one");
  assert.equal(selected.traces.at(-1).dish_id, cheaper.options[1].id);
  assert.equal(selected.traces.at(-1).name, "add_to_cart");
});
test("dish queries cannot inherit unrelated menus, even when filtered out", () => {
  const s = {
    profile: destination({ city: "Bengaluru", diet: "veg", allergens: [] }),
    constraints: {},
  };
  const search = (query, filters = {}) =>
    execute(s, "search_restaurants", { query, ...filters }).restaurants;
  const matches = search("Dosa").flatMap((r) => r.matches);
  assert.ok(matches.length > 1);
  assert.ok(matches.every((d) => /dosa/i.test(d.name)));
  assert.equal(search("dosa", { max_price: 1 }).length, 0);
  assert.equal(search("Dosa Junction 7")[0].id, "R007");
  assert.ok(search("dessert").some((r) => r.id === "R007"));
  assert.ok(
    search("dosa junction").every((r) => r.name.includes("Dosa Junction")),
  );
});
test("comparison ties and history survive cart edits without leaking credentials", async () => {
  const { compareShown } = await import("./agent.ts");
  const { contextFor, remember } = await import("./dialogue.ts");
  const options = [
    { name: "a", price: 180, eta_minutes: 21 },
    { name: "b", price: 180, eta_minutes: 12 },
    { name: "c", price: 100, eta_minutes: 20 },
  ];
  assert.equal(compareShown(options, "highest_price").length, 2);
  assert.equal(compareShown(options, "fastest")[0].name, "b");
  const s = { version: 0 };
  for (let i = 0; i < 8; i++)
    remember(s, "mine", "hello " + i, {
      text: "ok",
      agentTools: [{ name: "preview_order", confirmation_id: "private-key" }],
      options,
    });
  s.version++;
  const ctx = contextFor(s, "mine");
  assert.equal(ctx.history.length, 6);
  assert.equal(ctx.history[0].user, "hello 2");
  assert.ok(!JSON.stringify(ctx).includes("private-key"));
  assert.equal(contextFor(s, "other").history.length, 0);
});
