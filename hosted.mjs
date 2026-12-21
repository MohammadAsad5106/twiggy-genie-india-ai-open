import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const url = process.env.EVAL_BASE_URL;
if (!url) throw Error("Specify EVAL_BASE_URL");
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
