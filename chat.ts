import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { GoogleGenAI, Modality } from "@google/genai";
import { z } from "zod";
const actions = [
  "search",
  "add",
  "set",
  "remove",
  "swap",
  "preview",
  "track",
  "cancel",
  "ask",
  "cart",
] as const;
const intent = z.object({
  action: z.enum(actions),
  query: z.string().max(100).optional(),
  quantity: z.number().int().min(1).max(99).optional(),
  diet: z.enum(["veg", "jain", "eggetarian"]).optional(),
  allergens: z.array(z.string()).optional(),
  max_total: z.number().int().positive().optional(),
  max_eta_minutes: z.number().int().positive().optional(),
  min_spice: z.number().optional(),
});
async function parseLive(message, items, usage) {
  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    apiVersion: "v1beta",
  });
  const context = JSON.stringify({ message, items: items.map((x) => x.name) });
  const { promise, resolve, reject } = Promise.withResolvers<any>();
  promise.catch(() => {});
  const session = await ai.live.connect({
    model: process.env.LIVE_MODEL || "gemini-4-live",
    config: {
      responseModalities: [Modality.AUDIO],
      systemInstruction:
        "Call parse_meal once to extract the English or Hinglish request. Query is just the singular dish or cuisine. Under N means max_total N minus one. Use set for do kar do. Never approve anything. Use ask for ambiguity. Use preview for checkout.",
      tools: [
        {
          functionDeclarations: [
            {
              name: "parse_meal",
              parametersJsonSchema: z.toJSONSchema(intent),
            },
          ],
        },
      ],
    },
    callbacks: {
      onmessage: (m) => {
        if (m.usageMetadata) usage.live = m.usageMetadata;
        const call = m.toolCall?.functionCalls?.[0];
        if (call?.name === "parse_meal") resolve(call.args);
      },
      onerror: reject,
      onclose: (e) => reject(Error(e.reason)),
    },
  });
  const timer = setTimeout(() => reject(Error("timeout")), 15000);
  try {
    session.sendRealtimeInput({ text: context });
    const parsed = intent.parse(await promise);
    const criteria = Object.fromEntries(
      actions
        .filter(
          (x) =>
            items.length || !["set", "remove", "swap", "preview"].includes(x),
        )
        .map((x) => [x, x.replace("preview", "review cart before checkout")]),
    );
    const decision = await ai.decisions.create({
      api_version: "v1beta",
      model: process.env.DECISION_MODEL || "gemini-decision-2",
      input: JSON.stringify({ context, parsed }),
      questions: {
        route: {
          type: "choice",
          criteria,
          instructions:
            "Choose the requested meal action. Ask if unclear. Add for an explicit request to order food.",
        },
      },
    });
    usage.decision = decision.usage;
    const a = decision.answers?.route;
    return a && "choice" in a && a.choice === parsed.action
      ? parsed
      : { action: "ask" };
  } finally {
    clearTimeout(timer);
    session.close();
  }
}
function local(message: string) {
  const t = message.toLowerCase();
  const limit = t.match(/(under|below|up to|within)\s*₹?(\d+)/);
  const mins = t.match(/(\d+)\s*min/);
  const qty = t.match(/(?:order|add|set|make it|for)\s+(\d+|two)/);
  const quantity = /do kar do|\btwo\b/.test(t) ? 2 : Number(qty?.[1] || 1);
  const query = t
    .split(/\b(?:with|instead of)\b/)
    .at(-1)!
    .match(
      /d\d{4}|spice house \d+|paneer biryani|chicken biryani|egg fried rice|kadai paneer|prawn curry|fried rice|biryani|paneer|dosa|pizza|burger|chinese|dessert|idli|thali|pasta|chai|dal|roti|noodles|momos|sandwich|chole|tikka|samosa|paratha|rice|chaat/,
    )?.[0];
  const action = /track|status/.test(t)
    ? "track"
    : /cancel order/.test(t)
      ? "cancel"
      : /preview|checkout|place order|review order/.test(t)
        ? "preview"
        : /make it|do kar do|^set /.test(t)
          ? "set"
          : /remove/.test(t)
            ? "remove"
            : /swap|replace/.test(t)
              ? "swap"
              : /show cart/.test(t)
                ? "cart"
                : /^(add|order|get me|mujhe)\b/.test(t)
                  ? "add"
                  : "search";
  return {
    action,
    query,
    quantity,
    max_total: limit
      ? Number(limit[2]) - Number(["under", "below"].includes(limit[1]))
      : undefined,
    max_eta_minutes: mins ? Number(mins[1]) : undefined,
    min_spice: /spicy|teekha/.test(t) ? 4 : undefined,
    diet: /jain/.test(t) ? "jain" : /\bveg/.test(t) ? "veg" : undefined,
    allergens: [
      "peanut",
      "soy",
      "dairy",
      "gluten",
      "shellfish",
      "tree_nut",
      "egg",
    ].filter((a) =>
      new RegExp("(?:no |without |allergic to )" + a + "|" + a + " free").test(
        t,
      ),
    ),
  };
}
export async function reply({
  s,
  message,
  token,
  port,
  turn_id,
  clear,
  conversation_id,
}) {
  const client = new Client({ name: "genie", version: "1" });
  const traces: any[] = [],
    usage: any = {};
  let challenge: string | undefined;
  const finish = (text, options: any[] = []) => ({
    text,
    options,
    challenge,
    traces,
    usage,
    mode: process.env.GEMINI_API_KEY ? "gemini" : "local",
  });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL("http://127.0.0.1:" + port + "/mcp"),
      { requestInit: { headers: { Authorization: "Bearer " + token } } },
    ),
  );
  async function call(name, args: any = {}) {
    const r = await client.callTool({ name, arguments: args });
    const data: any = r.structuredContent;
    const outcome = r.isError
      ? (r.content as any)[0].text
      : data?.code ||
        data?.status ||
        (data?.restaurants
          ? data.restaurants.length + " restaurants"
          : "₹" + data?.total);
    traces.push({
      name,
      dish_id: args.dish_id,
      max_price: args.max_price,
      max_eta_minutes: args.constraints?.max_eta_minutes,
      quantity: args.quantity,
      operation: args.operation,
      outcome,
    });
    if (r.isError || !data) throw Error(outcome);
    challenge =
      data.approval_id || data.second_confirmation_id || data.confirmation_id;
    return data;
  }
  const describe = (r) =>
    r.items.map((i) => i.quantity + " × " + i.name).join(", ") +
    " · ₹" +
    r.total;
  function edited(r) {
    if (r.code)
      return finish(
        "This edit brings the total to ₹" +
          r.total +
          ". Allow it just this once? Your saved budget stays the same.",
      );
    return finish(
      r.items.length
        ? "Your cart has " + describe(r) + ". Choose Review order when ready."
        : "Your cart is empty.",
    );
  }
  try {
    if (/^(no|decline|nahi|nahin|stop)$/i.test(message)) {
      await clear();
      return finish("Stopped. Your cart is unchanged.");
    }
    if (/^(yes|confirm|haan|ha|approve)$/i.test(message)) {
      if (s.receipts["place_order:" + turn_id]) {
        const prior = s.receipts["place_order:" + turn_id].result;
        return finish(
          prior.code
            ? "₹" +
                prior.total +
                " exceeds ₹2,000. Confirm this order a second time?"
            : "Order placed for ₹" + prior.total + ".",
        );
      }
      const expected =
        s.pending?.id ||
        s.preview?.second_confirmation_id ||
        s.preview?.confirmation_id;
      if (
        expected &&
        (s.prompt?.conversation_id !== conversation_id ||
          s.prompt?.challenge !== expected)
      )
        return finish("Please review the current cart here before approving.");
      if (s.pending)
        return edited(
          await call("add_to_cart", {
            ...s.pending.args,
            approval_id: s.pending.id,
            request_id: turn_id,
          }),
        );
      if (!s.preview)
        return finish("Please review your cart before confirming.");
      const { confirmation_id, second_confirmation_id } = s.preview;
      const r = await call("place_order", {
        confirmation_id,
        second_confirmation_id,
        request_id: turn_id,
      });
      return finish(
        r.code
          ? "₹" + r.total + " exceeds ₹2,000. Confirm this order a second time?"
          : "Order placed for ₹" +
              r.total +
              ". You can follow its progress here.",
      );
    }
    if (s.pending || s.preview) await clear();
    const cart = await call("view_cart"),
      items = cart.items;
    let parsed: any = local(message);
    if (
      process.env.GEMINI_API_KEY &&
      !/^(add D\d{4}|set \d+ D\d{4}|remove D\d{4}|preview|cancel order|track)$/i.test(
        message,
      )
    ) {
      try {
        parsed = await parseLive(message, items, usage);
      } catch {
        return finish(
          "Gemini is unavailable. You can still browse and edit your cart using the menu.",
        );
      }
    }
    const {
      action,
      query,
      quantity: requestedQuantity = 1,
      ...filters
    } = parsed;
    const quantity =
      action === "add" &&
      s.suggestion?.version === s.version &&
      s.suggestion.ids.includes(query?.toUpperCase()) &&
      /^add D\d{4}$/i.test(message)
        ? s.suggestion.quantity
        : requestedQuantity;
    if (action === "ask")
      return finish("Which dish or cuisine would you like?");
    if (action === "cart") return edited(cart);
    if (action === "preview") {
      const v = await call("preview_order", {
        cart_version: cart.cart_version,
      });
      return finish(
        describe(v) +
          " to " +
          v.destination +
          " · about " +
          v.eta_minutes +
          " min. Confirm this simulated order?",
      );
    }
    if (["track", "cancel"].includes(action)) {
      if (!s.orders.length) return finish("There are no orders yet.");
      const r = await call(action + "_order", {
        order_id: s.orders[0].order_id,
        ...(action === "cancel" ? { request_id: turn_id } : {}),
      });
      return finish(
        "Latest order · " + r.status.replaceAll("_", " ") + " · ₹" + r.total,
      );
    }
    const suggested =
      s.suggestion?.version === s.version &&
      s.suggestion.ids.includes(query?.toUpperCase())
        ? s.suggestion.constraints
        : {};
    const constraints: any = {
      ...s.constraints,
      ...suggested,
      ...JSON.parse(JSON.stringify(filters)),
    };
    constraints.allergens = [
      ...new Set([
        ...(s.constraints.allergens || []),
        ...(suggested.allergens || []),
        ...(filters.allergens || []),
      ]),
    ];
    const selected = items.filter(
      (i) =>
        !query ||
        i.id === query.toUpperCase() ||
        i.name.toLowerCase().includes(query.toLowerCase()),
    );
    if (["remove", "set"].includes(action)) {
      if (selected.length !== 1) return finish("Which dish should I change?");
      return edited(
        await call("add_to_cart", {
          operation: action,
          dish_id: selected[0].id,
          quantity,
          request_id: turn_id,
          constraints,
        }),
      );
    }
    if (action === "add" && !query && !filters.diet && !filters.min_spice)
      return finish("Which dish should I add?");
    if (!query && !filters.diet && !filters.min_spice && !filters.max_total)
      return finish("What dish or cuisine are you in the mood for?");
    if (action === "swap" && (!query || items.length !== 1))
      return finish("Which single item should I replace?");
    const result = await call("search_restaurants", {
      query,
      limit: 6,
      constraints,
      max_price: constraints.max_total
        ? Math.floor(constraints.max_total / quantity)
        : undefined,
    });
    const options = result.restaurants
      .flatMap((r) =>
        r.matches.slice(0, 2).map((d) => ({ ...d, restaurant: r.name })),
      )
      .slice(0, 4);
    if (!options.length)
      return finish(
        "No eligible match in " +
          s.profile.city +
          ". Would you like to try another dish?",
      );
    if (action === "search")
      return {
        ...finish(
          quantity > 1
            ? "These fit your request for " +
                quantity +
                " servings. Which would you like?"
            : "These fit your request. Which would you like?",
          options,
        ),
        constraints,
        quantity,
      };
    return edited(
      await call("add_to_cart", {
        dish_id: options[0].id,
        quantity,
        operation: action === "swap" ? "swap" : "add",
        replace_dish_id: action === "swap" ? items[0].id : undefined,
        constraints,
        request_id: turn_id,
      }),
    );
  } catch (e: any) {
    return finish(
      "I couldn’t complete that step. " +
        (/^[A-Z_]+$/.test(e.message)
          ? e.message.replaceAll("_", " ").toLowerCase()
          : "Please check your cart and try again."),
    );
  } finally {
    await client.close();
  }
}
