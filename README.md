# Twiggy Genie

A simulated meal ordering app for India AI Open Round 2. React, TypeScript, Node, PostgreSQL and eight authenticated MCP tools. No real purchases or deliveries.

## Run locally

Use Node 24.24 and npm. Extract the challenge archive so data/twiggy_genie_v1 contains restaurants.json, dishes.json and intents.json. The original dataset and local databases are excluded from Git. The app reads only the first two files. The evaluation runner alone reads intents.json.

```sh
npm ci
npm run build
npm start
```

Open http://localhost:3000. This workspace has the extracted data and a verified local test user **judge@twiggy.example** with password **LocalTwiggy!2026**. For fresh installations choose Create account and use a fictitious address. No shared account is seeded on deployment. On this Windows machine npm was missing from PATH. After installation you can also launch directly with `node server.ts`.

Local defaults use persistent PGlite in .local-db and a limited rule parser. Try “Dosa under ₹350”, “Add D0001”, “Do kar do”, “No” and “Preview”. Approve only after reviewing the quote. For the ₹2,002 example create a Pune vegetarian account with ₹400 budget, add D0407 and type “set 7 D0407”. Approve the one-time override, then click Review order. Placement requires two separate confirmations above ₹2,000.

Diet filters combine account settings, request exclusions and selected name checks. Catalog metadata can be incomplete. This simulator cannot guarantee allergen safety. Prices are whole rupees without extra fees. ETA uses great-circle distance at 20 km/h rounded up plus longest preparation per restaurant. The latest arrival determines the cart ETA. Without coordinates, estimates use the city's restaurant centroid. Status advances at 0, 30, 60, 120 and 180 seconds. Cancellation closes at 60 seconds.

## MCP

Mint a fresh evaluator identity per run.

```sh
curl -X POST http://localhost:3000/api/eval/token -H 'Content-Type: application/json' -d '{"diet":"veg","allergens":[],"city":"Bengaluru","budget":500}'
```

Use the returned token as `Authorization: Bearer <token>` on the Streamable HTTP endpoint `/mcp`. The client must include the header on initialization and discovery. Same-origin browser sessions use cookies for REST. Tokens expire after seven days. No personal OAuth connector is implemented.

| Tool | Example arguments |
| --- | --- |
| search_restaurants | `{"query":"dosa","max_price":350}` |
| get_menu | `{"restaurant_id":"R001"}` |
| add_to_cart | `{"dish_id":"D0001","quantity":1}` |
| view_cart | `{}` |
| preview_order | `{}` |
| place_order | `{"confirmation_id":"<preview ID>","request_id":"checkout-1"}` |
| track_order | `{"order_id":"<order ID>"}` |
| cancel_order | `{"order_id":"<order ID>"}` |

An add operation can also set, remove or swap. On BUDGET_APPROVAL_REQUIRED ask the customer before resending the same edit with approval_id and a new request_id. Show the preview, wait for approval and call place_order. On SECOND_CONFIRMATION_REQUIRED ask again and supply both IDs with a new request_id. Reuse a request ID only for an identical retry. See commerce.ts for Zod schemas and server.ts for the REST mapping.

## Verification and evaluation

```sh
npm test
npm run browser
npm run evaluate
```

The first command starts an isolated server and exercises all eight tools using a separate SDK client. Browser and evaluation commands target a running service at EVAL_BASE_URL. The browser smoke test uses installed Chrome and creates an isolated account. The evaluator creates fresh profiles, records the initial response and, where applicable, selects the first suggestion, previews and answers yes or no in separate runs. Results overwrite results.json. Retain a copy before rerunning.

### Local measurements on 21 December 2026

Seven tests passed. Chrome verified signup, cart, confirmation, reload, cancellation and page width at 375 px. The 40 supplied requests produced 48 runs including eight additional decline branches. **23/40 primary cases passed automated checks (57.5%)**. Fourteen need review and three were blocked. Including decline branches, 28/48 passed, 14 need review and six were blocked. All 48 received initial responses. The scorer detected zero violations in its implemented checks. It does not independently audit every database event. No live Gemini requests were made. Local model cost was ₹0 total and ₹0 per run. Live costs and task success remain unmeasured.

| Metric across 48 runs | Local result |
| --- | ---: |
| Tool calls per run | 2.85 |
| Mean latency including scripted turns | 353 ms |
| p95 latency | 1,081 ms |

See [run details](results.json) for the commit, request IDs, traces and timings. Cases 5, 15 and 29 had no eligible matching dish, so checkout branches could not run. The 14 review cases returned no match. A refusal can be appropriate for an excluded allergen but a failed lookup alone does not establish the reason. Case 6 names an absent restaurant. A separate regression exercises the actual R007 injection. Other tests check ₹2,000 versus ₹2,001 and a Pune ₹2,002 order.

The first run shared one IP quota across account creation and chat. Eleven branches hit HTTP 429 starting at request 31. Separating signup limits from per-account chat quotas removed all 11 rate-limit blocks on rerun. This is local engineering evidence. The live evaluation requirement remains open.

## Deployment and remaining work

Copy .env.example to .env for local configuration. Set DATABASE_URL to the managed PostgreSQL connection string, including TLS settings. Run `npm run seed` locally with the official files and that connection string. The seed validates and upserts catalog rows in a transaction. Restart after catalog changes. The hosted process reads PostgreSQL directly, so it needs no bundled challenge data. Account and session tables are created on startup.

render.yaml describes one free Node web service. Supply the same DATABASE_URL, the exact HTTPS PUBLIC_BASE_URL without a trailing slash, a random SESSION_SECRET of at least 32 characters and GEMINI_API_KEY. Set LIVE_MODEL and DECISION_MODEL to accessible IDs. Verify free, card-free eligibility before provisioning. Do not put credentials in Git. Set EVAL_BASE_URL locally to the deployed service for the browser and evaluation scripts.

With a key, natural-language turns use the Google SDK Live function declaration and Decisions choice API. UI commands and consent stay deterministic. Model access, quotas, audio-mode function calls, usage accounting and behavior are unverified. Replies are currently rendered from templates and delivered as SSE chunks. Local Hinglish coverage is limited. Full Live-written responses, independent event auditing, personal OAuth, hosted idle testing, public repository and contest submission remain open. Verify HTTPS, discovery, initial request after 20 idle minutes, browser flow and at least 25 real model cases before submission. Keep service available through 31 January 2027.

[Architecture and walkthrough](ARCHITECTURE.md)

## AI usage log

Codex generated the implementation, fixtures for tests, evaluation script and documentation from the supplied plan. It inspected the supplied JSON and installed SDK definitions, compiled TypeScript, ran the MCP client, executed the 40-request local suite and drove Chrome. The checks exposed zero spice levels outside the dataset README range, a shared rate limit and a browser locator matching two cancellation labels. The implementation accepts spice levels 0–5, scopes chat limits per account and checks the specific order heading.

## Draft three-line summary

Twiggy Genie turns English and Hinglish meal requests into a reviewable cart.  
Eight authenticated MCP tools share dietary checks, budget approvals and checkout with the web app.  
Customers confirm twice above ₹2,000 and can follow or cancel simulated deliveries.

