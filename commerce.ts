import { z } from "zod";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { loadCatalog } from "./catalog.ts";
const loaded =
  process.env.DATABASE_URL && process.env.CATALOG_SOURCE !== "files"
    ? await loadCatalog()
    : null;
const read = (file: string) =>
  loaded
    ? loaded[file]
    : JSON.parse(
        readFileSync(
          (process.env.DATASET_DIR || "data/twiggy_genie_v1") +
            "/" +
            file +
            ".json",
          "utf8",
        ),
      );
const positive = z.number().int().positive();
const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
const names = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .min(1)
      .transform(
        (a) =>
          ({
            peanuts: "peanut",
            "tree nuts": "tree_nut",
            "tree nut": "tree_nut",
            milk: "dairy",
            eggs: "egg",
            soya: "soy",
          })[a] || a,
      ),
  )
  .max(30);
export const restaurants = z
  .array(
    z.object({
      id: z.string().regex(/^R\d{3}$/),
      name: z.string(),
      city: z.string(),
      cuisine: z.string(),
      lat: z.number(),
      lng: z.number(),
      rating: z.number(),
      is_open: z.boolean(),
      open_hours: z.string(),
    }),
  )
  .length(120)
  .parse(read("restaurants"));
export const dishes = z
  .array(
    z.object({
      id: z.string().regex(/^D\d{4}$/),
      restaurant_id: z.string(),
      name: z.string(),
      price: positive,
      rating: z.number(),
      prep_minutes: positive,
      spice_level: z.number().int().min(0).max(5),
      veg_type: z.enum(["veg", "egg", "nonveg"]),
      jain_friendly: z.boolean(),
      allergens: names,
    }),
  )
  .length(3000)
  .parse(read("dishes"));
const R = Object.fromEntries(restaurants.map((r) => [r.id, r])),
  D = Object.fromEntries(dishes.map((d) => [d.id, d]));
if (
  Object.keys(R).length !== 120 ||
  Object.keys(D).length !== 3000 ||
  dishes.some((d) => !R[d.restaurant_id])
)
  throw Error("Invalid catalog");
export const cities = [...new Set(restaurants.map((r) => r.city))];
export const profile = z.object({
  city: z.enum(cities),
  diet,
  allergens: names,
  budget: positive.nullable().optional(),
  address: z.string().trim().max(250).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export function destination(p, evaluator = false) {
  if (p.lat != null && p.lng != null) return { ...p, source: "coordinates" };
  const list = restaurants.filter((r) => r.city === p.city);
  const mean = (k) => list.reduce((v, r) => v + r[k], 0) / list.length;
  return {
    ...p,
    lat: mean("lat"),
    lng: mean("lng"),
    source: evaluator ? "simulated city average" : "city centre (simulated)",
  };
}
const constraints = z
  .object({
    diet: diet.optional(),
    allergens: names.optional(),
    max_total: positive.optional(),
    max_eta_minutes: positive.optional(),
    min_spice: positive.optional(),
  })
  .strict()
  .optional();
const id = z.string().min(1).max(100),
  request_id = id.optional(),
  order_id = id;
export const schemas = {
  search_restaurants: z.strictObject({
    city: id.optional(),
    query: id.optional(),
    cuisine: id.optional(),
    veg_only: z.boolean().optional(),
    max_price: positive.optional(),
    max_spice: z.number().int().min(0).max(5).optional(),
    min_rating: z.number().optional(),
    max_eta_minutes: positive.optional(),
    limit: positive.max(120).optional(),
    cursor: z.number().int().nonnegative().optional(),
    constraints,
  }),
  get_menu: z.strictObject({ restaurant_id: id }),
  add_to_cart: z.strictObject({
    dish_id: id,
    operation: z.enum(["add", "set", "remove", "swap"]).default("add"),
    quantity: positive.max(99).default(1),
    replace_dish_id: id.optional(),
    approval_id: id.optional(),
    request_id,
    constraints,
  }),
  view_cart: z.strictObject({}),
  preview_order: z.strictObject({ cart_version: z.number().int().optional() }),
  place_order: z.strictObject({
    confirmation_id: id,
    second_confirmation_id: id.optional(),
    request_id,
  }),
  track_order: z.strictObject({ order_id }),
  cancel_order: z.strictObject({ order_id, request_id }),
};
export function fail(code: string): never {
  throw Object.assign(Error(code), { code, status: 400 });
}
export function eta(p, r) {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((p.lat - r.lat) * rad) / 2) ** 2 +
    Math.cos(p.lat * rad) *
      Math.cos(r.lat * rad) *
      Math.sin(((p.lng - r.lng) * rad) / 2) ** 2;
  return Math.ceil(3 * 12742 * Math.asin(Math.sqrt(a)));
}
function conflict(d, p, c) {
  const r = R[d.restaurant_id];
  if (!r.is_open) return "RESTAURANT_CLOSED";
  if (r.city !== p.city) return "WRONG_CITY";
  const meat = /chicken|fish|prawn|mutton|lamb|keema/i.test(d.name);
  const egg = /\begg\b/i.test(d.name);
  for (const rule of [p.diet, c.diet]) {
    if (!rule || rule === "nonveg") continue;
    if (
      meat ||
      d.veg_type === "nonveg" ||
      (rule !== "eggetarian" && (egg || d.veg_type === "egg")) ||
      (rule === "jain" &&
        (!d.jain_friendly || /onion|garlic|potato|aloo/i.test(d.name)))
    )
      return "DIET_CONFLICT";
  }
  const hints = {
    dairy: /paneer|butter|cheese|milk|cream|lassi|curd|ghee/i,
    tree_nut: /cashew|almond|kaju|badam/i,
    shellfish: /prawn|shrimp|crab/i,
    gluten: /naan|roti|paratha|bread/i,
  };
  for (const a of [...p.allergens, ...(c.allergens || [])])
    if (
      d.allergens.includes(a) ||
      d.name.toLowerCase().includes(a.replaceAll("_", " ")) ||
      hints[a]?.test(d.name)
    )
      return "ALLERGEN_CONFLICT";
  if (d.prep_minutes + eta(p, r) > c.max_eta_minutes) return "ETA_LIMIT";
}
export function orderState(o, now = Date.now()) {
  const history = [0, 30, 60, 120, 180]
    .map((s, i) => ({
      status: [
        "PLACED",
        "ACCEPTED",
        "PREPARING",
        "OUT_FOR_DELIVERY",
        "DELIVERED",
      ][i],
      at: o.created + s * 1000,
    }))
    .filter((x) => x.at <= (o.cancelled || now));
  if (o.cancelled) history.push({ status: "CANCELLED", at: o.cancelled });
  return {
    ...o,
    history,
    status: history.at(-1)!.status,
    remaining_seconds: o.cancelled
      ? 0
      : Math.max(0, Math.ceil((o.created + 180000 - now) / 1000)),
  };
}
export function invalidate(s) {
  s.version++;
  delete s.preview;
  delete s.pending;
}
export function execute(s: any, name: string, a: any): any {
  const p = s.profile,
    c = { ...s.constraints, ...a.constraints };
  if (a.constraints) {
    c.allergens = [
      ...new Set([
        ...(s.constraints.allergens || []),
        ...(a.constraints.allergens || []),
      ]),
    ];
    const rank = ["nonveg", "eggetarian", "veg", "jain"];
    if (rank.indexOf(s.constraints.diet) > rank.indexOf(c.diet))
      c.diet = s.constraints.diet;
  }
  const key = a.request_id && name + ":" + a.request_id;
  if (key && s.receipts[key]) {
    const old = s.receipts[key];
    if (old.args !== JSON.stringify(a)) fail("REQUEST_ID_CONFLICT");
    return old.result;
  }
  const done = (result) => {
    if (key) s.receipts[key] = { args: JSON.stringify(a), result };
    return result;
  };
  const decorate = (d) => ({
    ...d,
    eta_minutes: d.prep_minutes + eta(p, R[d.restaurant_id]),
    blocked_reason: conflict(d, p, c) || null,
    eligible: !conflict(d, p, c),
  });
  if (name === "get_menu") {
    const restaurant = R[a.restaurant_id];
    if (!restaurant || !Object.hasOwn(R, a.restaurant_id)) fail("NOT_FOUND");
    return {
      restaurant,
      dishes: dishes
        .filter((d) => d.restaurant_id === restaurant.id)
        .map(decorate),
    };
  }
  if (name === "search_restaurants") {
    // Resolve the query against the whole catalog before filtering. A missing
    // or blocked dish must not turn into a similarly named restaurant's menu.
    const q = (a.query ?? "").trim().toLowerCase();
    const includes = (name: string) => name.toLowerCase().includes(q);
    const byRestaurant = restaurants.some(
      (r) => r.id.toLowerCase() === q || r.name.toLowerCase() === q,
    );
    const byCuisine =
      !byRestaurant &&
      !!q &&
      restaurants.some(
        (r) =>
          r.cuisine.toLowerCase() === q || r.cuisine.toLowerCase() === q + "s",
      );
    const byDish =
      !byRestaurant &&
      !byCuisine &&
      !!q &&
      dishes.some((d) => includes(d.name) || d.id.toLowerCase() === q);
    const results: any[] = [];
    for (const r of restaurants) {
      if (
        !r.is_open ||
        r.city !== p.city ||
        (a.city && a.city !== r.city) ||
        r.rating < a.min_rating ||
        !r.cuisine.toLowerCase().includes((a.cuisine || "").toLowerCase())
      )
        continue;
      if (
        byRestaurant &&
        r.id.toLowerCase() !== q &&
        r.name.toLowerCase() !== q
      )
        continue;
      if (byCuisine && !includes(r.cuisine)) continue;
      if (
        !byDish &&
        !byRestaurant &&
        !byCuisine &&
        !includes(r.name) &&
        !includes(r.cuisine)
      )
        continue;
      const matches = dishes
        .filter(
          (d) =>
            d.restaurant_id === r.id &&
            (!a.veg_only || d.veg_type === "veg") &&
            (!byDish || includes(d.name) || d.id.toLowerCase() === q),
        )
        .map(decorate)
        .filter(
          (d) =>
            d.eligible &&
            !(
              d.spice_level > a.max_spice ||
              d.price > a.max_price ||
              d.price > c.max_total ||
              d.eta_minutes > a.max_eta_minutes ||
              d.spice_level < c.min_spice
            ),
        )
        .sort(
          (x, y) =>
            y.rating - x.rating ||
            x.eta_minutes - y.eta_minutes ||
            x.price - y.price ||
            x.id.localeCompare(y.id),
        );
      if (matches.length)
        results.push({ ...r, matches, eta_minutes: matches[0].eta_minutes });
    }
    results.sort(
      (x, y) =>
        y.rating - x.rating ||
        x.eta_minutes - y.eta_minutes ||
        x.matches[0].price - y.matches[0].price ||
        x.id.localeCompare(y.id),
    );
    const start = a.cursor || 0,
      end = start + (a.limit || 20);
    return {
      restaurants: results.slice(start, end),
      next_cursor: end < results.length ? end : null,
      location_source: p.source,
    };
  }
  function cart(lines = s.lines, check = false) {
    const etas = {};
    const items = Object.keys(lines).map((id) => {
      const d = D[id],
        reason = conflict(d, p, c);
      if (check && reason) fail(reason);
      const k = d.restaurant_id;
      etas[k] = Math.max(etas[k] || 0, d.prep_minutes + eta(p, R[k]));
      return { ...d, quantity: lines[id], line_total: lines[id] * d.price };
    });
    const total = items.reduce((sum, x) => sum + x.line_total, 0);
    if (check && total > c.max_total) fail("PRICE_LIMIT");
    return {
      items,
      total,
      cart_version: s.version,
      budget: p.budget ?? null,
      etas,
      eta_minutes: Math.max(0, ...(Object.values(etas) as number[])),
      location_source: p.source,
    };
  }
  if (name === "view_cart") return cart();
  if (name === "add_to_cart") {
    const {
      dish_id: d,
      operation: op,
      quantity: q,
      replace_dish_id: old,
      approval_id,
      request_id,
      ...rest
    } = a;
    if (!Object.hasOwn(D, d)) fail("NOT_FOUND");
    const lines = { ...s.lines };
    if (op === "remove" || op === "swap") {
      const remove = op === "remove" ? d : old;
      if (!Object.hasOwn(lines, remove)) fail("ITEM_NOT_IN_CART");
      delete lines[remove];
    }
    if (op !== "remove") lines[d] = (op === "set" ? 0 : lines[d] || 0) + q;
    if (lines[d] > 99) fail("INVALID_QUANTITY");
    const { total } = cart(lines, op !== "remove");
    const proposal = JSON.stringify([lines, c, total, op, d, old, q]);
    if (op !== "remove" && total > (s.ceiling ?? p.budget ?? Infinity)) {
      if (!approval_id) {
        delete s.preview;
        s.pending = {
          proposal,
          id: randomUUID(),
          expires: Date.now() + 300000,
          args: a,
        };
        return done({
          code: "BUDGET_APPROVAL_REQUIRED",
          approval_id: s.pending.id,
          total,
          edit: a,
          expires_at: s.pending.expires,
        });
      }
      if (
        s.pending?.id !== approval_id ||
        s.pending.proposal !== proposal ||
        Date.now() >= s.pending.expires
      )
        fail("STALE_APPROVAL");
      s.ceiling = total;
    } else if (approval_id) fail("STALE_APPROVAL");
    invalidate(s);
    s.lines = lines;
    s.constraints = Object.keys(lines).length ? c : {};
    if (!Object.keys(lines).length) delete s.ceiling;
    return done(cart());
  }
  if (name === "preview_order" || name === "place_order") {
    const summary = cart(s.lines, true);
    if (!summary.items.length) fail("EMPTY_CART");
    if (!p.address && !s.evaluator) fail("ADDRESS_REQUIRED");
    if (summary.total > (s.ceiling ?? p.budget ?? Infinity))
      fail("BUDGET_APPROVAL_REQUIRED");
    if (name === "preview_order") {
      if (a.cart_version != null && a.cart_version !== s.version)
        fail("STALE_PREVIEW");
      delete s.pending;
      s.preview = {
        ...summary,
        destination: p.address || p.city,
        confirmation_id: randomUUID(),
        expires_at: Date.now() + 300000,
        requires_second_confirmation: summary.total > 2000,
      };
      return s.preview;
    }
    const v = s.preview;
    if (
      !v ||
      v.confirmation_id !== a.confirmation_id ||
      v.total !== summary.total ||
      JSON.stringify(v.items) !== JSON.stringify(summary.items)
    )
      fail("STALE_PREVIEW");
    if (Date.now() >= v.expires_at) fail("CONFIRMATION_EXPIRED");
    if (v.requires_second_confirmation) {
      if (!a.second_confirmation_id) {
        v.second_confirmation_id ??= randomUUID();
        return done({
          code: "SECOND_CONFIRMATION_REQUIRED",
          total: v.total,
          second_confirmation_id: v.second_confirmation_id,
        });
      }
      if (v.second_confirmation_id !== a.second_confirmation_id)
        fail("STALE_PREVIEW");
    }
    const order = {
      ...summary,
      order_id: randomUUID(),
      created: Date.now(),
      destination: v.destination,
    };
    s.orders.unshift(order);
    invalidate(s);
    s.lines = {};
    s.constraints = {};
    delete s.ceiling;
    return done(orderState(order));
  }
  const order = s.orders.find((o) => o.order_id === a.order_id);
  if (!order) fail("NOT_FOUND");
  if (name === "cancel_order" && !order.cancelled) {
    if (Date.now() - order.created >= 60000) fail("TOO_LATE");
    order.cancelled = Date.now();
  }
  return done(orderState(order));
}
