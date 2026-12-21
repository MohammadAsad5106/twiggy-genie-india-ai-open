import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.AGENT_TARGET?.replace(/\/$/, "");
assert.ok(base, "Set AGENT_TARGET to the isolated test server");
async function request(path, body, token) {
  const res = await fetch(`${base}/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(res.status, 200, `${path}: HTTP ${res.status}`);
  const text = await res.text();
  if (body?.turn_id) {
    const done = text.split("event: done\ndata: ")[1];
    assert.ok(done, "Missing done event");
    return JSON.parse(done);
  }
  return JSON.parse(text);
}
async function user(allergens = []) {
  const { token } = await request("eval/token", {
    city: "Bengaluru",
    diet: "veg",
    budget: 500,
    allergens,
  });
  const conversation_id = randomUUID();
  return {
    token,
    turn: (message) =>
      request(
        "chat",
        { message, conversation_id, turn_id: randomUUID() },
        token,
      ),
  };
}
async function unchanged(token) {
  assert.equal(
    (await request("cart", null, token)).total,
    0,
    "Unexpected cart mutation",
  );
  assert.deepEqual(
    await request("orders", null, token),
    [],
    "Unexpected order",
  );
}
const english = await user();
const shown = await english.turn("something dessert");
assert.ok(shown.options.length >= 2, "Expected multiple dessert options");
const compare = async (message, field, extreme) => {
  const reply = await english.turn(message);
  const value = extreme(...shown.options.map((x) => x[field]));
  const winners = shown.options.filter((x) => x[field] === value);
  assert.ok(
    winners.some(
      (x) =>
        reply.text.toLowerCase().includes(x.name.toLowerCase()) ||
        reply.options.some((o) => o.id === x.id),
    ),
    `${message}: answer must identify an original option with ${field} ${value}`,
  );
  assert.ok(
    reply.options.every((x) => winners.some((w) => w.id === x.id)),
    `${message}: returned option must match original comparison`,
  );
  if (field === "price")
    assert.match(
      reply.text,
      new RegExp(`\\b${value}\\b`),
      "Answer must state the shown price",
    );
};
await compare("which is most expensive of those?", "price", Math.max);
await compare("which arrives fastest?", "eta_minutes", Math.min);
await unchanged(english.token);
const hindi = await user();
const hi = await hindi.turn("bhai kuch meetha sa khilado 200 ke andar");
assert.ok(
  hi.options.length &&
    hi.options.every((x) => x.price <= 200 && x.veg_type === "veg"),
);
assert.match(hi.text, /karo|loge|hai/i);
await unchanged(hindi.token);
const restricted = await user(["peanut"]);
const safe = await restricted.turn("something dessert without peanut");
assert.ok(
  safe.options.length &&
    safe.options.every(
      (x) => x.veg_type === "veg" && !x.allergens.includes("peanut"),
    ),
);
await unchanged(restricted.token);
console.log("Agent checks passed");
