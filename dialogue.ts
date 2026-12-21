type Language = "en" | "hi";
export type SearchMemory = {
  query?: string;
  constraints: Record<string, any>;
  quantity: number;
  language: Language;
  options: { id: string; name: string }[];
  pick?: string;
  version: number;
  replace?: string;
  awaitingBudget?: boolean;
  shown?: any[];
};
export function contextFor(s, conversation: string) {
  const key = "chat:" + conversation;
  const stored = s.dialogues?.[key];
  const history = Array.isArray(stored?.history)
    ? stored.history.slice(-6)
    : [];
  if (!stored || stored.version !== s.version)
    return { recent: [], search: undefined, history };
  return {
    recent: stored.recent || [],
    search: stored.search as SearchMemory | undefined,
    history,
  };
}
// History is model context, so retain only public menu fields and tool names.
function safeText(value: unknown) {
  return String(value || "")
    .slice(0, 1000)
    .replace(
      /\b(?:order|approval|challenge|token|address|otp|phone|email)\b[^.!?\n]*/gi,
      "[private]",
    )
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "[private]")
    .replace(/\b(?:\d[ -]?){6,}\b/g, "[private]")
    .replace(
      /\b\d+\s+[\w\s]+\s(?:street|st|road|rd|lane|ln|avenue|ave|drive|dr)\b[^,.!?]*/gi,
      "[private]",
    )
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "[private]");
}
export function remember(s, conversation: string, message: string, result) {
  const key = "chat:" + conversation;
  const previous = contextFor(s, conversation);
  const search =
    result.memory === null
      ? undefined
      : (result.memory ??
        (previous.search
          ? { ...previous.search, pick: undefined }
          : undefined));
  s.dialogues ??= {};
  const continued = result.traces?.some((t) => t.name === "add_to_cart")
    ? s.dialogues[key]?.recent
    : undefined;
  s.dialogues[key] = {
    version: s.version,
    search,
    history: [
      ...previous.history,
      {
        user: safeText(message),
        assistant: safeText(result.text),
        tools: (Array.isArray(result.agentTools)
          ? result.agentTools
          : result.traces || []
        )
          .slice(0, 12)
          .map((t) => ({
            name: safeText(t?.name).slice(0, 80),
            by: t.by,
            results: t.options
              ?.slice(0, 6)
              .map((d) => ({
                id: d.id,
                price: d.price,
                eta_minutes: d.eta_minutes,
              })),
          })),
        options: (Array.isArray(result.options) ? result.options : [])
          .slice(0, 8)
          .map((o) => ({
            name: safeText(o?.name).slice(0, 120),
            price: typeof o?.price === "number" ? o.price : undefined,
            restaurant: safeText(o?.restaurant).slice(0, 120),
            rating: o?.rating,
            eta_minutes: o?.eta_minutes,
          })),
      },
    ].slice(-6),
    recent: [...(continued || previous.recent), message.slice(0, 240)].slice(
      -5,
    ),
  };
  delete result.memory;
  delete result.agentTools;
}
const sweet =
  /\b(desserts?|sweets?|meeth[aiye]+|mithai|mitha|mittha|meetha|sweet dish)\b/i;
const recommend =
  /\b(recommend\w*|suggest\w*|choose for me|your pick|pick one|you decide|surprise me|tu bata\w*|tum bata\w*|aap bata\w*|best one|best option|kaunsa best)\b/i;
const browse =
  /\b(show|options?|choices?|ideas?|suggestions?|kuch|something|dikha\w*|aur bata\w*|what else|anything else|what about|how about)\b/i;
const hindi =
  /\b(bhai|meeth\w*|mitha|mithai|kuch|andar|bata\w*|kar|karo|dekho|dekhlo|dikha\w*|khila\w*|chahiye|wala|wali|haan|aur|tum|tu|aap|mujhe|bh?adh?\w*|kaunsa|kya|nahi|sasta|jaldi|teekha|bina)\b/i;
export function languageFor(message: string, previous?: Language): Language {
  if (hindi.test(message)) return "hi";
  if (
    /\b(you|show|something|please|i|the|recommend|what|which|give|want|some|any)\b/i.test(
      message,
    )
  )
    return "en";
  return previous || "en";
}
export function resolveChoice(text: string, prior?: SearchMemory) {
  if (!prior?.options.length) return;
  const t = text
    .toLowerCase()
    .trim()
    .replace(/[.!?]+$/, "");
  if (
    /^(yes|haan|ha|yes please|haan kar do|add it|add that|go with that|wohi|wahi|yehi|wahi add kar do|add kar do)$/.test(
      t,
    ) &&
    prior.pick
  )
    return prior.pick;
  const m = t.match(
    /^(?:(?:add|choose|go with|i want|option) )?(?:the )?(first|second|third|fourth|pehla|pehli|dusra|doosra|teesra|[1-4])(?: one| option| wala| wali)?(?: please| add kar do| kar do)?$/,
  );
  if (m) {
    const index =
      Number(m[1]) ||
      {
        first: 1,
        pehla: 1,
        pehli: 1,
        second: 2,
        dusra: 2,
        doosra: 2,
        third: 3,
        teesra: 3,
        fourth: 4,
      }[m[1]];
    return index ? prior.options[index - 1]?.id : undefined;
  }
  const named = prior.options.filter(
    (d) =>
      t.replace(/^add /, "").replace(/ (please|add kar do)$/, "") ===
      d.name.toLowerCase(),
  );
  return named.length === 1 ? named[0].id : undefined;
}

// Resolve language and references before deciding whether a write is appropriate.
export function planSearch(
  message: string,
  parsed: any,
  prior: SearchMemory | undefined,
  profile,
) {
  const t = message.toLowerCase(),
    p = { ...parsed };
  const lang = languageFor(t, p.language || prior?.language);
  const price =
    (prior?.awaitingBudget && t.match(/^₹?\s*(\d+)\s*(?:rs|rupees?)?$/)) ||
    t.match(
      /(?:under|below|less than|up to|within|budget(?: of)?|raise (?:it|the budget) to|increase (?:it|the budget) to)\s*(?:rs\.?|₹)?\s*(\d+)(?!\d|\s*min)/i,
    ) ||
    t.match(
      /(?:₹|rs\.?)?\s*(\d+)\s*(?:rupees?|rs|₹)?\s*(?:ke |k )?(?:andar|tak|se kam|mein|me\b)/i,
    );
  const raise =
    Boolean(prior?.awaitingBudget && price) ||
    (p.preference === "raise_budget" && !sweet.test(t)) ||
    /(?:budget|limit).*(?:increase|raise|bh?adh?a|upar)|(?:increase|raise|stretch|higher|bigger|double).*budget|spend more|more expensive|bh?adh?a.*budget/i.test(
      t,
    );
  const delegate =
    recommend.test(t) || (p.preference === "recommend" && !browse.test(t));
  const more =
    p.preference === "alternatives" ||
    /\b(other|another|different|else|aur|more options)\b/.test(t);
  const cheaper =
    p.preference === "cheaper" ||
    /\b(cheaper|cheapest|sasta|sasti|lowest price|kam price)\b/.test(t);
  const fast =
    p.preference === "faster" || /\b(fastest|faster|quickest|jaldi)\b/.test(t);
  const discovery =
    /\b(?:wanna try|want to try|like to try|try karna)\b/i.test(t) ||
    delegate ||
    p.preference === "browse" ||
    browse.test(t) ||
    cheaper ||
    fast ||
    raise;
  const direct = /^(?:add|set|swap|remove) (?:\d+ )?d\d{4}$/i.test(t);
  const explicitEdit =
    /\b(add|remove|swap|replace|make it|do kar do|set|hatao|cancel|checkout|preview|track|show cart)\b/.test(
      t,
    );
  if (
    direct ||
    explicitEdit ||
    (["preview", "cart", "track", "cancel", "set", "swap", "remove"].includes(
      p.action,
    ) &&
      !discovery &&
      !sweet.test(t))
  )
    return { parsed: p, lang };
  const follow =
    !!prior &&
    (discovery ||
      more ||
      price ||
      p.followup ||
      /\b(those|these|same|instead|without|bina|only|no |under|less than)\b/.test(
        t,
      ));
  const named = p.query?.trim().toLowerCase();
  const generic =
    !named ||
    /^(?:options?|anything|something|nice|food|meal|recommendations?|dish|cheap|best|sweet|meetha|more|other|any|cheaper|fastest|expensive)$/.test(
      named,
    );
  const category =
    sweet.test(t) &&
    !/\b(sweet corn|sweet potato|sweet and sour|sweet lassi|sweet lime)\b/.test(
      t,
    );
  const namedNew =
    named &&
    !generic &&
    t.includes(named) &&
    !["budget", "options", "option", "suggestion", "desserts"].includes(named);
  if (category && (!namedNew || sweet.test(named))) p.query = "dessert";
  else if (follow && (!namedNew || raise)) p.query = prior!.query;
  else if (generic) p.query = undefined;
  if (follow) {
    const old = prior!.constraints;
    for (const k of ["diet", "max_eta_minutes", "min_spice"])
      if (p[k] == null) p[k] = old[k];
    p.allergens = [
      ...new Set([...(old.allergens || []), ...(p.allergens || [])]),
    ];
    if (old.max_total && !price && !raise) p.max_total = old.max_total;
    if (!/\b(for|servings?|people|portions?|qty)\b/.test(t))
      p.quantity = prior!.quantity;
  }
  if (price)
    p.max_total =
      Number(price[1]) - Number(/under|below|less than|se kam/.test(price[0]));
  if (raise && !price) {
    const ceiling = prior?.constraints.max_total;
    if (ceiling && profile.budget > ceiling) p.max_total = profile.budget;
    else return { parsed: p, lang, askBudget: true };
  }
  if (
    (category || discovery || follow || (p.query && p.action === "ask")) &&
    !/^((please )?order|buy|place)\b/.test(t)
  )
    p.action = "search";
  if (
    p.action === "search" &&
    !p.query &&
    !p.diet &&
    !p.max_total &&
    !p.min_spice &&
    !delegate &&
    !follow
  )
    p.action = "ask";
  return { parsed: p, lang, delegate, more, cheaper, fast, raise };
}
export function rankOptions(restaurants, plan, previous?: SearchMemory) {
  const seen = new Set(previous?.options.map((d) => d.id));
  const all = restaurants.flatMap((r) =>
    r.matches.map((d) => ({ ...d, restaurant: r.name })),
  );
  const score = (d) => d.rating * 10 - d.eta_minutes * 0.12 - d.price * 0.009;
  all.sort(
    (a, b) =>
      (plan.more ? Number(seen.has(a.id)) - Number(seen.has(b.id)) : 0) ||
      (plan.cheaper
        ? a.price - b.price
        : plan.fast
          ? a.eta_minutes - b.eta_minutes
          : 0) ||
      score(b) - score(a) ||
      a.id.localeCompare(b.id),
  );
  if (plan.delegate && previous && !plan.more && !plan.cheaper && !plan.fast)
    all.sort((a, b) => Number(seen.has(b.id)) - Number(seen.has(a.id)));
  const names = new Set();
  return all
    .filter((d) => {
      const name = d.name.replace(/\s*\([^)]*\)$/, "").toLowerCase();
      if (names.has(name)) return false;
      names.add(name);
      return true;
    })
    .slice(0, 4);
}
export function describeOptions(options, plan, quantity, ceiling) {
  const hi = plan.lang === "hi",
    d = options[0];
  const limit = ceiling
    ? hi
      ? "₹" + ceiling + " tak"
      : "up to ₹" + ceiling
    : "";
  const opening = plan.raise
    ? hi
      ? "Ab " + limit + " dekhte hain. "
      : "Looking " + limit + " this time. "
    : "";
  if (!d)
    return (
      opening +
      (hi
        ? "Is baar koi match nahi mila. Budget ya dish badlein?"
        : "I couldn’t find a match. Would you like to change the budget or try a different dish?")
    );
  const price = "₹" + d.price * quantity;
  const label = (quantity > 1 ? quantity + " × " : "") + d.name;
  const reason = price + " · ★ " + d.rating + " · " + d.eta_minutes + " min";
  if (plan.delegate)
    return (
      opening +
      (hi
        ? "Meri pick " +
          label +
          " hai. " +
          price +
          " mein " +
          d.rating +
          " stars, aur lagbhag " +
          d.eta_minutes +
          " min mein aa jayega. Cart mein daal doon?"
        : "I’d pick " +
          label +
          " from " +
          d.restaurant +
          ". It’s rated " +
          d.rating +
          "/5, costs " +
          price +
          " and should arrive in about " +
          d.eta_minutes +
          " minutes. Want me to add it?")
    );
  return (
    opening +
    (hi
      ? label +
        " try karo (" +
        reason +
        "). " +
        (options.length > 1 ? "Inmein se kya loge?" : "Cart mein daal doon?")
      : label +
        " looks good (" +
        reason +
        "). " +
        (options.length > 1
          ? "Which one would you like?"
          : "Want me to add it?"))
  );
}
