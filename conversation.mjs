import { test } from "node:test";
import assert from "node:assert/strict";
export async function dialogueChecks(base, live = false) {
  const request = async (path, data, token) => {
    const res = await fetch(base + "/api/" + path, {
      method: data ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    assert.equal(res.status, 200);
    return data?.turn_id
      ? JSON.parse((await res.text()).split("event: done\ndata: ")[1])
      : res.json();
  };
  const { token } = await request("eval/token", {
    diet: "veg",
    city: "Bengaluru",
    budget: 500,
    allergens: [],
  });
  const turn = async (message, conversation_id = "english") => {
    const r = await request(
      "chat",
      { message, conversation_id, turn_id: crypto.randomUUID() },
      token,
    );
    console.log(
      message,
      "→",
      r.text,
      r.options.map((x) => x.name),
      r.traces.map((t) => t.name),
    );
    if (live && !/^(yes|haan|second one)$/.test(message))
      assert.ok(
        r.usage.live && r.usage.decision,
        "Expected real model decisions",
      );
    return r;
  };
  const search = async (message, conversation_id, limit) => {
    const r = await turn(message, conversation_id);
    const trace = r.traces.find((t) => t.name === "search_restaurants");
    assert.equal(trace?.query, "dessert");
    if (limit) assert.equal(trace.max_price, limit);
    assert.ok(r.options.length > 0);
    assert.ok(
      r.options.every((x) => x.price <= (limit || 500) && x.veg_type === "veg"),
    );
    assert.equal((await request("cart", null, token)).total, 0);
    return r;
  };
  const en = await search("something dessert", "english");
  assert.ok(en.options.length >= 2);
  const hi = await search(
    "bhai kuch meetha sa khilado 200 ke andar",
    "hindi",
    200,
  );
  assert.match(hi.text, /karo|log[e]|hai/);
  await search("budget bhadha ke dekhlo", "hindi", 500);
  await search("kuch meetha", "hindi", 500);
  const pick = await search("tu bata na option mai se dekh ke", "hindi", 500);
  assert.equal(pick.options.length, 1);
  assert.match(pick.text, /Meri pick/);
  const rec = await search("idk you recommend", "english");
  assert.equal(rec.options.length, 1);
  assert.match(rec.text, /I’d pick/);
  const history = await request("history?conversation_id=english", null, token);
  assert.deepEqual(
    history.map((t) => t.message),
    ["something dessert", "idk you recommend"],
  );
  await turn("yes");
  assert.equal(
    (await request("cart", null, token)).items[0].id,
    rec.options[0].id,
  );
  const dosa = await turn("i wanna try dosa");
  assert.ok(
    dosa.options.length > 0 && dosa.options.every((d) => /dosa/i.test(d.name)),
  );
  assert.deepEqual(
    (await request("cart", null, token)).items.map((d) => d.id),
    [rec.options[0].id],
  );
  assert.deepEqual(await request("orders", null, token), []);
}
if (process.env.DIALOGUE_TARGET)
  test("deployed English and Hinglish dialogues", () =>
    dialogueChecks(process.env.DIALOGUE_TARGET, true));
