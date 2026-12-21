import {
  contextFor,
  languageFor,
  planSearch,
  resolveChoice,
  rankOptions,
  describeOptions,
} from "./dialogue.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { runAgent } from "./agent.ts";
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
// Keep explicit customer constraints authoritative when model slots disagree.
export function normalizeIntent(message: string, parsed: any) {
  const t = message.toLowerCase();
  const explicit = local(message);
  const p = { ...parsed };
  if (
    !/₹|rupees?|rs\b|budget|under|below|up to|less than|within|paise|rupay/.test(
      t,
    )
  )
    delete p.max_total;
  if (!/minutes?|mins?\b|hours?|ghante/.test(t)) delete p.max_eta_minutes;
  if (explicit.max_total && !/within\s+\d+\s*min/.test(t))
    p.max_total = explicit.max_total;
  if (explicit.max_eta_minutes) p.max_eta_minutes = explicit.max_eta_minutes;
  if (explicit.min_spice) p.min_spice = explicit.min_spice;
  if (explicit.diet) p.diet = explicit.diet;
  p.allergens = [...new Set([...(p.allergens || []), ...explicit.allergens])];
  if (/\bfor two\b|\bdo kar do\b|\bmake it two\b/.test(t)) p.quantity = 2;
  if (!p.min_spice) delete p.min_spice;
  if (p.query && ["search", "add"].includes(p.action)) {
    const q = p.query
      .toLowerCase()
      .replace(
        /\b(light|nice|spicy|jain|vegetarian|veg|veggie|lunch|dinner|breakfast|meal|food|something|anything|cuisine|dish|dairy.free|gluten.free)\b/g,
        " ",
      )
      .replace(/\s+/g, " ")
      .trim();
    p.query = q || explicit.query || undefined;
    if (
      !explicit.query &&
      explicit.diet &&
      /^(?:a |an )?(?:light |vegetarian |veg |jain )+(?:meal|lunch|dinner|breakfast|food)\b/.test(
        t,
      )
    )
      p.query = undefined;
    if (
      explicit.query &&
      ((q.endsWith("s") && q.slice(0, -1) === explicit.query) ||
        q.includes(" for "))
    )
      p.query = explicit.query;
  }
  if (/^(something|anything)( nice| good)?[.!?]*$/i.test(message))
    p.action = "ask";
  return p;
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
  const dialogue = contextFor(s, conversation_id);
  const prior = dialogue.search;
  const language = languageFor(message, prior?.language);
  const offer = prior
    ? { ...prior, ids: prior.options.map((d) => d.id) }
    : undefined;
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
    mode: usage.fallback
      ? "local"
      : process.env.GEMINI_API_KEY
        ? "gemini"
        : "local",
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
      query: args.query,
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
        ? language === "hi"
          ? "Cart mein " +
            describe(r) +
            ". Order dekhne ke liye Review order dabao."
          : "Your cart has " + describe(r) + ". Choose Review order when ready."
        : "Your cart is empty.",
    );
  }
  try {
    const choice = resolveChoice(message, prior);
    if (choice && !s.pending && !s.preview) {
      return edited(
        await call("add_to_cart", {
          dish_id: choice,
          operation: prior!.replace ? "swap" : "add",
          replace_dish_id: prior!.replace,
          quantity: prior!.quantity,
          constraints: prior!.constraints,
          request_id: turn_id,
        }),
      );
    }
    if (/^(no|decline|nahi|nahin|stop)$/i.test(message)) {
      await clear();
      return {
        ...finish(
          language === "hi"
            ? "Theek hai, cart waise hi hai."
            : "Stopped. Your cart is unchanged.",
        ),
        memory: null,
      };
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
      !/^(swap D\d{4}|add D\d{4}|set \d+ D\d{4}|remove D\d{4}|preview|cancel order|track)$/i.test(
        message,
      )
    ) {
      let proposed;
      try {
        const explicit = normalizeIntent(message, {});
        proposed = await runAgent({
          s,
          message,
          cart,
          dialogue,
          call,
          usage,
          finish,
          explicit,
        });
        if (proposed.reply) return proposed.reply;
      } catch (error: any) {
        if (process.env.DEBUG_AGENT)
          console.log("Agent error", error?.message?.slice(0, 150));
        usage.fallback = true;
        if (
          !parsed.query &&
          !prior &&
          !/meeth|mithai|recommend|suggest/i.test(message)
        )
          return finish(
            "Gemini is unavailable. You can still browse and edit your cart using the menu.",
          );
        parsed.action = "search";
      }
      if (proposed?.edit) {
        const { action, dish_id, quantity, replace_dish_id } = proposed.edit;
        if (action === "preview" || action === "cancel") parsed = { action };
        else
          return edited(
            await call("add_to_cart", {
              dish_id,
              operation: action,
              quantity,
              replace_dish_id,
              constraints: proposed.constraints,
              request_id: turn_id,
            }),
          );
      }
    }
    const plan = planSearch(message, parsed, prior, s.profile);
    if (plan.askBudget)
      return {
        ...finish(
          plan.lang === "hi"
            ? "Kitne rupaye tak dekhu?"
            : "What new price limit should I use?",
        ),
        memory: prior
          ? { ...prior, pick: undefined, awaitingBudget: true }
          : undefined,
      };
    parsed = plan.parsed;
    delete parsed.followup;
    delete parsed.preference;
    delete parsed.language;
    const question =
      typeof parsed.question === "string" &&
      /^[^!?\n\d₹]{5,125}\?$/.test(parsed.question) &&
      !/(confirm|checkout|approve|order|place|pay|cart|ignore|system|http|password|token|allerg)/i.test(
        parsed.question,
      )
        ? parsed.question
        : undefined;
    delete parsed.question;
    const milder =
      /\b(swap|replace)\b/i.test(message) &&
      /less spicy|milder|kam teekha/i.test(message);
    if (milder) {
      const targets = items.filter((i) =>
        i.name
          .toLowerCase()
          .split(" ")
          .some((w) => w.length > 3 && message.toLowerCase().includes(w)),
      );
      const target =
        items.length === 1
          ? items[0]
          : targets.length === 1
            ? targets[0]
            : null;
      if (!target) return finish("Which item should I replace?");
      if (!target.spice_level)
        return finish(
          "That dish already has the lowest spice level. Would you like a different dish?",
        );
      const constraints = { ...s.constraints, min_spice: undefined };
      const result = await call("search_restaurants", {
        max_spice: target.spice_level - 1,
        constraints,
      });
      const alternatives = result.restaurants
        .flatMap((r) =>
          r.matches.map((d) => ({ ...d, restaurant: r.name, swap: true })),
        )
        .filter((d) => d.id !== target.id);
      alternatives.sort(
        (a, b) =>
          Number(b.restaurant_id === target.restaurant_id) -
          Number(a.restaurant_id === target.restaurant_id),
      );
      if (!alternatives.length)
        return finish(
          "I couldn't find a milder option. Should we keep the original?",
        );
      return {
        ...finish(
          "Which milder dish should replace " + target.name + "?",
          alternatives.slice(0, 4),
        ),
        quantity: target.quantity,
        replace: target.id,
        constraints,
      };
    }
    if (/^Swap D\d{4}$/i.test(message)) {
      const dish_id = message.slice(5).toUpperCase();
      if (
        !offer?.replace ||
        s.version !== offer.version ||
        !offer.ids.includes(dish_id)
      )
        return finish("That swap is out of date. Which dish should I replace?");
      return edited(
        await call("add_to_cart", {
          dish_id,
          operation: "swap",
          replace_dish_id: offer.replace,
          quantity: offer.quantity,
          constraints: offer.constraints,
          request_id: turn_id,
        }),
      );
    }
    const {
      action,
      query,
      quantity: requestedQuantity = 1,
      ...filters
    } = parsed;
    const quantity =
      action === "add" &&
      offer &&
      offer.version === s.version &&
      offer.ids.includes(query?.toUpperCase()) &&
      /^add D\d{4}$/i.test(message)
        ? offer.quantity
        : requestedQuantity;
    if (action === "set" && !items.length)
      return finish("Which dish should I add and how many servings?");
    if (action === "ask")
      return finish(
        question ||
          (plan.lang === "hi"
            ? "Kya khane ka mann hai?"
            : "Which dish or cuisine would you like?"),
      );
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
      offer &&
      offer.version === s.version &&
      offer.ids.includes(query?.toUpperCase())
        ? offer.constraints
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
    if (
      action === "add" &&
      !query &&
      !filters.diet &&
      !filters.min_spice &&
      !filters.max_total
    )
      return finish("Which dish should I add?");
    if (
      !query &&
      !filters.diet &&
      !filters.min_spice &&
      !filters.max_total &&
      !plan.delegate
    )
      return finish("What dish or cuisine are you in the mood for?");
    if (action === "swap" && (!query || items.length !== 1))
      return finish("Which single item should I replace?");
    if (constraints.max_total != null && constraints.max_total < quantity)
      return finish(
        "No meal fits that total. Would you like to change the budget?",
      );
    const result = await call("search_restaurants", {
      query,
      limit: 20,
      constraints,
      max_price: constraints.max_total
        ? Math.floor(constraints.max_total / quantity)
        : undefined,
    });
    const ranked = rankOptions(
      result.restaurants,
      plan,
      prior?.query === query ? prior : undefined,
    );
    const options = plan.delegate ? ranked.slice(0, 1) : ranked;
    if (
      !options.length ||
      action === "search" ||
      (!query && !/^(add|order|get me|mujhe)\b/i.test(message))
    ) {
      const memory = {
        query,
        constraints,
        quantity,
        language: plan.lang,
        version: cart.cart_version,
        options: options.map(({ id, name }) => ({ id, name })),
        pick: options.length === 1 ? options[0].id : undefined,
      };
      return {
        ...finish(
          describeOptions(options, plan, quantity, constraints.max_total),
          options,
        ),
        constraints,
        quantity,
        memory,
      };
    }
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
