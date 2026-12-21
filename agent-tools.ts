import type { FunctionDeclaration } from "@google/genai";

const constraintSchema = {
  type: "object",
  properties: {
    diet: { type: "string", enum: ["veg", "jain", "eggetarian"] },
    allergens: { type: "array", items: { type: "string" } },
    max_total: { type: "number" },
    max_eta_minutes: { type: "number" },
    min_spice: { type: "number" },
  },
};
export const declarations: FunctionDeclaration[] = [
  {
    name: "search_restaurants",
    description: "Search available dishes and restaurants.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        cuisine: { type: "string" },
        veg_only: { type: "boolean" },
        max_price: { type: "number" },
        max_spice: { type: "number" },
        min_rating: { type: "number" },
        max_eta_minutes: { type: "number" },
        quantity: { type: "integer" },
        sort: {
          type: "string",
          enum: ["highest_price", "lowest_price", "fastest", "best"],
        },
        constraints: constraintSchema,
      },
    },
  },
  {
    name: "get_menu",
    description: "Read a restaurant menu.",
    parametersJsonSchema: {
      type: "object",
      properties: { restaurant_id: { type: "string" } },
      required: ["restaurant_id"],
    },
  },
  {
    name: "view_cart",
    description: "Read the current cart.",
    parametersJsonSchema: { type: "object", properties: {} },
  },
  {
    name: "track_order",
    description: "Read the latest order status.",
    parametersJsonSchema: { type: "object", properties: {} },
  },
];
const compact = (d: any) =>
  Object.fromEntries(
    [
      "id",
      "name",
      "restaurant_id",
      "restaurant",
      "price",
      "rating",
      "eta_minutes",
      "veg_type",
      "allergens",
      "spice_level",
      "eligible",
      "blocked_reason",
      "quantity",
      "line_total",
    ]
      .filter((k) => d[k] !== undefined)
      .map((k) => [k, d[k]]),
  );
export async function readTool(
  name: string,
  args: any,
  call: (name: string, args?: any) => Promise<any>,
  s: any,
): Promise<{ data: any; options: any[] }> {
  args ||= {};
  if (name === "search_restaurants") {
    const constraints = {
      ...(s.constraints || {}),
      ...(args.constraints || {}),
    };
    constraints.allergens = [
      ...new Set([
        ...(s.constraints?.allergens || []),
        ...(args.constraints?.allergens || []),
      ]),
    ];
    const input: any = { constraints, limit: 120 };
    for (const k of [
      "query",
      "cuisine",
      "veg_only",
      "max_price",
      "max_spice",
      "min_rating",
      "max_eta_minutes",
    ])
      if (args[k] !== undefined) input[k] = args[k];
    if (constraints.max_total != null && args.quantity > 1)
      input.max_price = Math.min(
        input.max_price ?? Infinity,
        Math.floor(constraints.max_total / args.quantity),
      );
    let cursor: number | null = 0;
    const all: any[] = [];
    do {
      const result = await call(name, { ...input, cursor });
      all.push(
        ...result.restaurants.flatMap((r: any) =>
          r.matches.map((d: any) => ({
            ...d,
            restaurant: r.name,
            eta_minutes: d.eta_minutes ?? r.eta_minutes,
          })),
        ),
      );
      cursor = result.next_cursor;
    } while (cursor != null);
    const score = (d: any) =>
      d.rating * 10 - d.eta_minutes * 0.12 - d.price * 0.009;
    all.sort(
      (a, b) =>
        (args.sort === "highest_price"
          ? b.price - a.price
          : args.sort === "lowest_price"
            ? a.price - b.price
            : args.sort === "fastest"
              ? a.eta_minutes - b.eta_minutes
              : 0) ||
        score(b) - score(a) ||
        a.id.localeCompare(b.id),
    );
    const seen = new Set<string>();
    const options = all
      .filter((d) => {
        const key = d.name.replace(/\s*\([^)]*\)$/, "").toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 6);
    return { data: { dishes: options.map(compact) }, options };
  }
  if (name === "get_menu") {
    const result = await call(name, { restaurant_id: args.restaurant_id });
    const options = result.dishes
      .filter((d: any) => d.eligible)
      .map((d: any) => ({
        ...d,
        restaurant: result.restaurant.name,
        eta_minutes: d.eta_minutes ?? result.restaurant.eta_minutes,
      }));
    return {
      data: {
        restaurant: result.restaurant.name,
        dishes: options.map(compact),
      },
      options,
    };
  }
  if (name === "view_cart") {
    const r = await call(name);
    return {
      data: {
        items: r.items.map(compact),
        total: r.total,
        cart_version: r.cart_version,
        eta_minutes: r.eta_minutes,
      },
      options: [],
    };
  }
  if (name === "track_order") {
    if (!s.orders?.length)
      return { data: { status: "no_orders" }, options: [] };
    const r = await call(name, { order_id: s.orders[0].order_id });
    return {
      data: {
        status: r.status,
        total: r.total,
        eta_minutes: r.eta_minutes,
        items: r.items.map(compact),
      },
      options: [],
    };
  }
  throw new Error("Unsupported read tool");
}
