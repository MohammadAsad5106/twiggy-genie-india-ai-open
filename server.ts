import { remember } from "./dialogue.ts";
import express from "express";
import cookies from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import {
  randomUUID,
  randomBytes,
  createHmac,
  argon2,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  schemas,
  execute,
  profile,
  destination,
  invalidate,
  orderState,
  fail,
} from "./commerce.ts";
import { reply } from "./chat.ts";
const env = process.env,
  port = Number(env.PORT || 3000),
  base =
    env.PUBLIC_BASE_URL ||
    env.RENDER_EXTERNAL_URL ||
    "http://localhost:" + port;
if (
  env.NODE_ENV === "production" &&
  (!env.DATABASE_URL ||
    !base.startsWith("https://") ||
    !env.SESSION_SECRET ||
    env.SESSION_SECRET.length < 32)
)
  throw Error("Production configuration missing");
const pool = env.DATABASE_URL
  ? new pg.Pool({ connectionString: env.DATABASE_URL })
  : null;
const local = pool ? null : new PGlite(env.LOCAL_DB || ".local-db");
const db: any = pool || local;
await db.query(
  "CREATE TABLE IF NOT EXISTS accounts(id uuid primary key,email text unique,password text,state json not null)",
);
await db.query(
  "CREATE TABLE IF NOT EXISTS sessions(digest text primary key,owner uuid references accounts,expires timestamptz)",
);
async function transaction(fn) {
  if (local) return local.transaction(fn);
  const client = await pool!.connect();
  try {
    await client.query("BEGIN");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
async function state(id, fn, write = true) {
  return transaction(async (tx) => {
    const s = (
      await tx.query(
        "SELECT state FROM accounts WHERE id=$1" + (write ? " FOR UPDATE" : ""),
        [id],
      )
    ).rows[0].state;
    const result = fn(s);
    if (write)
      await tx.query("UPDATE accounts SET state=$1 WHERE id=$2", [
        JSON.stringify(s),
        id,
      ]);
    return result;
  });
}
const digest = (t) =>
  createHmac("sha256", env.SESSION_SECRET || "local")
    .update(t)
    .digest("hex");
const password = (message, nonce = randomBytes(16).toString("hex")) =>
  new Promise<string>((resolve, reject) =>
    argon2(
      "argon2id",
      {
        message,
        nonce,
        memory: 32768,
        passes: 3,
        parallelism: 1,
        tagLength: 32,
      },
      (e, b) => (e ? reject(e) : resolve(nonce + "." + b.toString("hex"))),
    ),
  );
const app = express();
if (env.RENDER === "true") app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "24kb" }), cookies(), (req, res, next) => {
  if (req.headers.origin && req.headers.origin !== base)
    return res.sendStatus(403);
  if (req.method === "POST" && !req.is("json") && req.path !== "/mcp")
    return res.sendStatus(415);
  next();
});
app.get("/api/health", (_req, res) =>
  res.json({
    version: env.RENDER_GIT_COMMIT || "local",
    chat: env.GEMINI_API_KEY ? "gemini" : "local",
  }),
);
app.use(express.static("dist"));
const limiter = rateLimit({ windowMs: 60000, limit: 100 });
app.post(
  ["/api/auth/signup", "/api/auth/login", "/api/eval/token"],
  limiter,
  async (req, res) => {
    const evaluator = req.path === "/api/eval/token";
    const credentials = evaluator
      ? null
      : z
          .object({
            email: z.email().toLowerCase(),
            password: z.string().min(8).max(256),
          })
          .parse(req.body);
    let id = randomUUID();
    if (req.path.endsWith("login")) {
      const row = (
        await db.query("SELECT id,password FROM accounts WHERE email=$1", [
          credentials!.email,
        ])
      ).rows[0];
      if (
        !row ||
        !timingSafeEqual(
          Buffer.from(row.password),
          Buffer.from(
            await password(credentials!.password, row.password.split(".")[0]),
          ),
        )
      )
        return res.sendStatus(401);
      id = row.id;
    } else {
      const p = destination(
        profile.parse(req.body.profile || req.body),
        evaluator,
      );
      const s = {
        profile: p,
        evaluator,
        version: 0,
        lines: {},
        constraints: {},
        orders: [],
        receipts: {},
        turns: {},
      };
      await db.query("INSERT INTO accounts VALUES($1,$2,$3,$4)", [
        id,
        credentials?.email ?? null,
        credentials ? await password(credentials.password) : null,
        JSON.stringify(s),
      ]);
    }
    const token = randomBytes(32).toString("hex");
    await db.query(
      "INSERT INTO sessions VALUES($1,$2,now()+interval '7 days')",
      [digest(token), id],
    );
    if (evaluator) return res.json({ token });
    res
      .cookie("session", token, {
        httpOnly: true,
        secure: base.startsWith("https"),
        sameSite: "strict",
        maxAge: 604800000,
      })
      .json({ ok: true });
  },
);
app.use(async (req, res, next) => {
  const token =
    req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1] ||
    (req.path !== "/mcp" && req.cookies.session);
  if (!token) return res.sendStatus(401);
  const user = (
    await db.query(
      "SELECT owner FROM sessions WHERE digest=$1 AND expires>now()",
      [digest(token)],
    )
  ).rows[0];
  if (!user) return res.sendStatus(401);
  res.locals = { id: user.owner, token };
  res.set("Cache-Control", "no-store");
  next();
});
app.post("/api/auth/logout", async (req, res) => {
  await db.query("DELETE FROM sessions WHERE digest=$1", [
    digest(res.locals.token),
  ]);
  res.clearCookie("session").json({ ok: true });
});
app.get("/api/profile", async (req, res) =>
  res.json(await state(res.locals.id, (s) => s.profile, false)),
);
app.patch("/api/profile", async (req, res) =>
  res.json(
    await state(res.locals.id, (s) => {
      const previous = { ...s.profile };
      if (
        previous.source !== "coordinates" ||
        (req.body.city && req.body.city !== previous.city)
      ) {
        delete previous.lat;
        delete previous.lng;
      }
      const p = destination(
        profile.parse({ ...previous, ...req.body }),
        s.evaluator,
      );
      if (Object.keys(s.lines).length && p.city !== previous.city)
        fail("EMPTY_CART_FIRST");
      invalidate(s);
      delete s.ceiling;
      s.profile = p;
      return p;
    }),
  ),
);
const call = (id, name, args) =>
  state(
    id,
    (s) => execute(s, name, schemas[name].parse(args)),
    !["view_cart", "search_restaurants", "get_menu", "track_order"].includes(
      name,
    ),
  );
const routes = [
  "GET /restaurants",
  "GET /restaurants/:restaurant_id/menu",
  "POST /cart/items",
  "GET /cart",
  "POST /orders/preview",
  "POST /orders",
  "GET /orders/:order_id",
  "POST /orders/:order_id/cancel",
];
Object.keys(schemas).forEach((name, i) => {
  const [method, path] = routes[i].split(" ");
  app[method === "GET" ? "get" : "post"]("/api" + path, async (req, res) => {
    const args = {
      ...(method === "GET" ? req.query : req.body),
      ...req.params,
    };
    for (const k of [
      "limit",
      "cursor",
      "min_rating",
      "max_price",
      "max_spice",
      "max_eta_minutes",
    ])
      if (typeof args[k] === "string") args[k] = Number(args[k]);
    if (args.veg_only === "true" || args.veg_only === "false")
      args.veg_only = args.veg_only === "true";
    res.json(await call(res.locals.id, name, args));
  });
});
app.post("/mcp", async (req, res) => {
  const server = new McpServer({ name: "twiggy", version: "1.0.0" });
  for (const [name, inputSchema] of Object.entries(schemas)) {
    const dish = z.looseObject({
      id: z.string(),
      name: z.string(),
      restaurant_id: z.string(),
      price: z.number(),
      veg_type: z.string(),
      allergens: z.array(z.string()),
      spice_level: z.number(),
    });
    const item = dish.extend({ quantity: z.number(), line_total: z.number() });
    const cartFields = {
      items: z.array(item),
      total: z.number(),
      cart_version: z.number(),
      eta_minutes: z.number(),
    };
    const orderFields = {
      ...cartFields,
      order_id: z.string(),
      status: z.string(),
      history: z.array(z.object({ at: z.number(), status: z.string() })),
    };
    const fields: any = {
      search_restaurants: {
        restaurants: z.array(
          z.looseObject({
            id: z.string(),
            name: z.string(),
            matches: z.array(dish),
            eta_minutes: z.number(),
          }),
        ),
        next_cursor: z.number().nullable(),
      },
      get_menu: {
        dishes: z.array(
          dish.extend({
            eligible: z.boolean(),
            blocked_reason: z.string().nullable(),
          }),
        ),
      },
      view_cart: cartFields,
      add_to_cart: {
        total: z.number(),
        items: z.array(item).optional(),
        code: z.string().optional(),
        approval_id: z.string().optional(),
      },
      preview_order: {
        ...cartFields,
        confirmation_id: z.string(),
        expires_at: z.number(),
        requires_second_confirmation: z.boolean(),
      },
      place_order: {
        total: z.number(),
        order_id: z.string().optional(),
        second_confirmation_id: z.string().optional(),
      },
      track_order: orderFields,
      cancel_order: orderFields,
    };
    server.registerTool(
      name,
      {
        description:
          name.replaceAll("_", " ") +
          ". Simulated orders only. Ask before using approval or confirmation IDs.",
        inputSchema: inputSchema as any,
        outputSchema: z.looseObject(fields[name]),
      },
      async (args: any) => {
        try {
          const result = await call(res.locals.id, name, args);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch (e: any) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: e.status === 400 ? e.message : "INVALID_REQUEST",
              },
            ],
          };
        }
      },
    );
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.all("/mcp", (req, res) => res.sendStatus(405));
app.get("/api/orders", async (req, res) =>
  res.json(
    await state(
      res.locals.id,
      (s) => s.orders.map((o) => orderState(o)),
      false,
    ),
  ),
);
app.get("/api/history", async (req, res) =>
  res.json(
    await state(
      res.locals.id,
      (s) =>
        Object.entries(s.turns)
          .filter(
            ([key]) =>
              key.slice(0, -37) === (req.query.conversation_id || "main"),
          )
          .slice(-30)
          .map(([, turn]) => turn),
      false,
    ),
  ),
);
app.get("/api/events", async (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
  let closed = false;
  res.on("close", () => (closed = true));
  while (!closed) {
    if (
      !(
        await db.query(
          "SELECT 1 FROM sessions WHERE digest=$1 AND expires>now()",
          [digest(res.locals.token)],
        )
      ).rows.length
    ) {
      res.end();
      break;
    }
    const orders = await state(
      res.locals.id,
      (s) => s.orders.map((o) => orderState(o)),
      false,
    );
    res.write("event: orders\ndata: " + JSON.stringify(orders) + "\n\n");
    await new Promise((r) => setTimeout(r, 3000));
  }
});
const busy = new Set();
app.post(
  "/api/chat",
  rateLimit({
    windowMs: 60000,
    limit: 60,
    keyGenerator: (req, res) => res.locals.id,
  }),
  async (req, res) => {
    const { turn_id, message, conversation_id } = z
      .object({
        turn_id: z.uuid(),
        conversation_id: z.string().min(1).max(80),
        message: z.string().trim().min(1).max(1000),
      })
      .parse(req.body);
    const { id, token } = res.locals;
    if (busy.has(id)) return res.sendStatus(409);
    busy.add(id);
    try {
      const s = await state(id, (s) => s, false);
      const key = conversation_id + ":" + turn_id;
      let result = s.turns[key];
      if (!result) {
        if (s.receipts["add_to_cart:" + turn_id])
          result = {
            text: "Your previous edit was processed. Check your cart.",
            traces: [],
            options: [],
          };
        else {
          const clear = () =>
            state(id, (s) => {
              delete s.preview;
              delete s.pending;
            });
          result = await reply({
            s,
            message,
            token,
            port,
            turn_id,
            clear,
            conversation_id,
          });
        }
        result.message = message;
        await state(id, (s) => {
          if (result.challenge)
            s.prompt = { conversation_id, challenge: result.challenge };
          else delete s.prompt;
          delete result.challenge;
          if (result.replace)
            result.memory = {
              options: result.options.map(({ id, name }) => ({ id, name })),
              quantity: result.quantity,
              replace: result.replace,
              constraints: result.constraints,
              version: s.version,
              language: "en",
            };
          remember(s, conversation_id, message, result);
          s.turns[key] = result;
        });
      }
      res.set({
        "Content-Type": "text/event-stream",
        "X-Accel-Buffering": "no",
      });
      const send = (event, data) =>
        res.write(
          "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n",
        );
      for (const trace of result.traces) send("tool", trace);
      for (const word of result.text.match(/\S+\s*/g) || []) {
        send("delta", word);
        await new Promise((r) => setTimeout(r, 15));
      }
      send("done", result);
      res.end();
    } finally {
      busy.delete(id);
    }
  },
);
app.use((err, req, res, next) => {
  if (res.headersSent) return res.end();
  const status =
    err instanceof z.ZodError
      ? 400
      : err.code === "23505"
        ? 409
        : err.status || 500;
  if (status === 500) console.error(err.name, err.code);
  res.status(status).json({
    code:
      status === 409
        ? "EMAIL_TAKEN"
        : err.status === 400 && /^[A-Z_]+$/.test(err.message)
          ? err.message
          : status === 400
            ? "INVALID_INPUT"
            : "SERVICE_UNAVAILABLE",
  });
});
app.listen(port, env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1", () =>
  console.log("Ready " + base),
);
