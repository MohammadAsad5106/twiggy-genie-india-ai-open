# Twiggy Genie architecture

```text
React  ─── /api/chat ── Node turn handler ─── Live parse ─── Decision choice
  │                          │                                  │
  │                          └──── validated intent ◀────────────┘
  │                                    │
  │                             MCP SDK client
  │                                    │
  │                external clients ── /mcp
  │                                    │
  ├───── REST routes ──────────── commerce.ts
  │                                    │
  └───── /api/events ◀────────── account transaction
                                       │
                            PostgreSQL or local PGlite
```

## Boundaries

The browser receives an HttpOnly session cookie. Evaluator tokens identify separate passwordless accounts. The HTTP layer looks up the token digest and passes only the resulting account ID to storage. The MCP endpoint accepts bearer credentials even for discovery and uses the SDK's stateless Streamable HTTP transport. A single Node instance hosts both adapters. Chat calls an SDK client over loopback. The model cannot supply a user identifier, a price, or a checkout credential.

Live receives a typed request and cart item names. Its function arguments pass through Zod. Decision scores the allowed action labels. Disagreement permits only clarification or a read-only search. Confirmation words, direct UI commands and approval checks run in code. Tool output supplies all totals. The UI receives tool, delta and done events from a saved response. This allows replay by turn ID but adds first-word latency. The SSE channel sends templated answers in chunks. Model-generated final prose and full multilingual responses remain unfinished.

## Storage and consistency

* The catalog seed validates the two JSON arrays, strips untrusted descriptions and upserts records by ID inside one transaction. Dishes reference restaurant IDs. Start or restart the process after a seed to refresh its read-only snapshot.
* Accounts use a UUID, unique nullable email, Argon2id password hash and a JSON document. Sessions store a keyed digest, owner and expiration. Logout deletes the current session.
* Each account document contains a profile, item quantities, constraints, version, override ceiling, pending challenge, preview, orders, write receipts and chat turns. PostgreSQL SELECT FOR UPDATE serializes account mutations. The local adapter uses PGlite transactions. A checkout saves an order snapshot and clears the active cart together. The confirmation belongs to the versioned cart through invalidation on every edit and profile change. Challenges last five minutes. They are stored as opaque IDs inside private account state. Session tokens are stored only as digests.
* Account documents reduce joins but grow with history. Production hardening would separate receipts, expiring approvals and order events, prune old turns and hash approval IDs. The in-process chat lock and rate limiter assume one instance. A multi-instance deployment needs a distributed turn lock. History is scoped by account and conversation. Conversation IDs scope turn replay and pending chat approvals.
* The timeline is derived from order creation and cancellation timestamps. Connected browsers receive updates every three seconds. There is no background worker. A dropped stream does not change order state. The UI refreshes cart state after a turn and on reload.

## Walkthrough guide

1. Spend three minutes creating an account and comparing the menu with chat.
2. Spend four minutes on a Pune account with ₹400 budget. Add D0407 and say “Do kar do”. Decline, retry and approve. Increase to seven, approve the budget and review. Show that the first confirmation leaves the order unplaced.
3. Spend four minutes tracing the tool call through server.ts and commerce.ts. Show the exact ₹2,000 and ₹2,001 test, then cancel before preparation.
4. Spend three minutes explaining model agreement, the local fallback, untrusted catalog text and the R007 regression.
5. Spend three minutes on the evaluation rate-limit failure, measured results and outstanding review cases. Show one real model failure once live evidence is available. Explain the AI assistance and tests in README.md.


## Conversation memory and recommendations

The chat handler loads five recent customer messages and a structured search for each account and conversation. Live parses the new turn with that context. Decision 2 scores the action. When they disagree, the server can still run a read-only catalog search using the parsed constraints. It cannot treat that disagreement as permission to write.

The dialogue planner tracks filters, quantity, language, previous option IDs and a single proposed pick. Empty results retain their criteria. An unspecified budget increase can expand a narrower search up to the saved default. Otherwise Genie asks for the new ceiling. Recommendations are ranked by rating, ETA and price, with optional priority for cheaper or faster results. Responses use catalog facts and English or Hinglish phrasing. A yes to a single recommendation only adds the item. A separate review and approval are required to place an order.

Cart and profile version changes retire old offers. The browser restores the main conversation on refresh. Run tests.mjs for offline regression checks and set DIALOGUE_TARGET to the deployed origin before running node --test conversation.mjs to verify both Gemini APIs and the MCP traces with a fresh evaluator profile.

