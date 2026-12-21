import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
async function api(path, body?, method = body ? "POST" : "GET") {
  const r = await fetch("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok)
    throw Error(
      (await r.json().catch(() => null))?.code?.replaceAll("_", " ") ||
        "Check your login or connection",
    );
  return r.json();
}
function Logo() {
  return (
    <strong className="logo">
      <i>✦</i> twiggy <em>genie</em>
    </strong>
  );
}
function Art() {
  return (
    <svg viewBox="0 0 400 330" aria-hidden="true">
      <circle cx="201" cy="164" r="150" fill="#ffc959" />
      <g
        transform="rotate(-9 200 160)"
        stroke="#262520"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          d="M151 101C114 65 194 58 155 22M203 92C171 64 247 50 213 12M250 102C223 79 282 62 264 41"
          fill="none"
          stroke="white"
          strokeWidth="10"
        />
        <path
          d="M54 164Q78 100 150 111Q194 73 237 114Q301 86 344 165"
          fill="#fff8df"
        />
        <path
          d="M224 156L346 50L353 57L257 158M258 155L369 80L374 89L285 157"
          fill="#fa5936"
        />
        <path
          d="M104 151Q92 85 167 119Q186 147 162 160M295 150Q326 97 269 126L247 154"
          fill="#75ad58"
        />
        <ellipse cx="201" cy="144" rx="51" ry="38" fill="#fff9df" />
        <circle cx="201" cy="144" r="18" fill="#ffac32" />
        <path d="M46 157H353Q332 282 204 284Q78 284 46 157Z" fill="#ff633c" />
        <rect x="37" y="150" width="325" height="23" rx="11" fill="#fff7dc" />
        <path d="M153 275L143 293H256L247 275" fill="#fff7dc" />
        <path
          d="M133 217q13 -26 26 0M236 217q13 -26 26 0M180 225q17 28 35 0"
          fill="none"
          strokeWidth="8"
        />
        <path
          d="M63 54l8 19 18 7-18 8-8 19-8-19-18-8 18-7ZM338 217l9 21 22 8-22 9-9 22-8-22-21-9 21-8Z"
          fill="#fff"
        />
      </g>
    </svg>
  );
}
function App() {
  const [user, U] = useState<any>(),
    [signup, S] = useState(false),
    [edit, E] = useState(false),
    [error, X] = useState(""),
    [cart, C] = useState<any>({ items: [], total: 0 }),
    [orders, O] = useState<any[]>([]),
    [history, H] = useState<any[]>([]),
    [busy, B] = useState(false),
    [draft, T] = useState(""),
    [menu, M] = useState<any[]>([]),
    [tab, A] = useState("Chat"),
    [query, Q] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const refresh = () => api("cart").then(C);
  useEffect(() => {
    api("profile")
      .then(U)
      .catch(() => U(null));
  }, []);
  useEffect(() => {
    if (!user) return;
    refresh();
    api("history").then(H);
    const stream = new EventSource("/api/events");
    stream.addEventListener("orders", (e) => O(JSON.parse(e.data)));
    return () => stream.close();
  }, [user]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [history, busy]);
  async function save(e) {
    e.preventDefault();
    X("");
    const f: any = Object.fromEntries(new FormData(e.currentTarget));
    try {
      if (Boolean(f.lat) !== Boolean(f.lng))
        throw Error("Enter both coordinates");
      const p = {
        ...f,
        lat: f.lat ? Number(f.lat) : undefined,
        lng: f.lng ? Number(f.lng) : undefined,
        budget: Number(f.budget) || null,
        allergens:
          f.allergens
            ?.split(",")
            .map((a) => a.trim())
            .filter(Boolean) || [],
      };
      if (user) await api("profile", p, "PATCH");
      else await api(signup ? "auth/signup" : "auth/login", p);
      U(await api("profile"));
      E(false);
    } catch (e: any) {
      X(e.message);
    }
  }
  async function chat(message: string) {
    if (!message.trim() || busy) return;
    B(true);
    A("Chat");
    T("");
    X("");
    const row: any = { message, text: "", traces: [] };
    const update = () => H([...history, { ...row }]);
    update();
    try {
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          conversation_id: "main",
          turn_id: crypto.randomUUID(),
        }),
      });
      if (!r.ok) throw Error();
      const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += value;
        const chunks = buf.split("\n\n");
        buf = chunks.pop()!;
        for (const chunk of chunks) {
          const [event, data] = chunk.split("\ndata: "),
            payload = JSON.parse(data);
          if (event === "event: delta") row.text += payload;
          if (event === "event: tool") row.traces.push(payload);
          if (event === "event: done") Object.assign(row, payload);
          update();
        }
      }
    } catch {
      X("Connection interrupted. Check your cart before trying again.");
    } finally {
      B(false);
      refresh();
    }
  }
  async function browse(q) {
    A("Explore");
    Q(q);
    try {
      M(
        (
          await api(
            "restaurants" + (q ? "?query=" + encodeURIComponent(q) : ""),
          )
        ).restaurants,
      );
    } catch (e: any) {
      X(e.message);
    }
  }
  function dish(d) {
    return (
      <div className="dish" key={d.id}>
        <div>
          <b>{d.name}</b>
          <small>
            {d.restaurant} · ★ {d.rating} · {d.eta_minutes} min
          </small>
          <small>
            {d.veg_type} · {d.allergens.join(", ") || "No listed allergens"}
          </small>
        </div>
        <button
          disabled={busy}
          onClick={() => chat((d.swap ? "Swap " : "Add ") + d.id)}
        >
          ₹{d.price} ＋
        </button>
      </div>
    );
  }
  if (user === undefined) return <Logo />;
  const form = (
    <form className="account" onSubmit={save}>
      <h2>
        {user
          ? "Delivery preferences"
          : signup
            ? "Create account"
            : "Welcome back"}
      </h2>
      {!user && (
        <>
          <label>
            Email
            <input
              name="email"
              type="email"
              autoComplete="email"
              required
              placeholder="you@example.com"
            />
          </label>
          <label>
            Password
            <input
              type="password"
              name="password"
              required
              minLength={8}
              placeholder="At least 8 characters"
            />
          </label>
        </>
      )}
      {(user || signup) && (
        <>
          <div className="row">
            <label>
              City
              <select name="city" defaultValue={user?.city}>
                {[
                  "Bengaluru",
                  "Mumbai",
                  "Pune",
                  "Delhi",
                  "Chennai",
                  "Hyderabad",
                ].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              Diet
              <select name="diet" defaultValue={user?.diet}>
                {["veg", "jain", "eggetarian", "nonveg"].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Delivery address
            <input
              required
              name="address"
              placeholder="Street or landmark"
              defaultValue={user?.address}
            />
          </label>
          <div className="row">
            <label>
              Latitude
              <input
                type="number"
                step="any"
                name="lat"
                defaultValue={user?.source === "coordinates" ? user.lat : ""}
                placeholder="Optional"
              />
            </label>
            <label>
              Longitude
              <input
                type="number"
                step="any"
                name="lng"
                defaultValue={user?.source === "coordinates" ? user.lng : ""}
                placeholder="Optional"
              />
            </label>
          </div>
          <label>
            Allergens
            <input
              name="allergens"
              placeholder="peanut, dairy, soy"
              defaultValue={user?.allergens.join(", ")}
            />
          </label>
          <label>
            Budget per order (₹)
            <input
              name="budget"
              type="number"
              min="1"
              defaultValue={user?.budget}
              placeholder="Optional"
            />
          </label>
          <small>ETAs default to simulated city centre coordinates.</small>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <button className="primary">
        {user ? "Save preferences" : signup ? "Create account" : "Sign in"} →
      </button>
      <button
        type="button"
        onClick={() => {
          X("");
          user ? E(false) : S(!signup);
        }}
      >
        {user
          ? "Close"
          : signup
            ? "Already a member? Sign in"
            : "New here? Create an account"}
      </button>
    </form>
  );
  if (!user)
    return (
      <main className="login">
        <section>
          <Logo />
          <Art />
          <h1>What’s cooking?</h1>
          <p>Tell Genie what you’re craving in English or Hinglish.</p>
          <small>India AI Open · Simulated food delivery</small>
        </section>
        {form}
      </main>
    );
  return (
    <main>
      <header>
        <Logo />
        <button onClick={() => E(true)}>
          ⌖ {user.city} · {user.diet} ▾
        </button>
        <button
          onClick={async () => {
            await api("auth/logout", {});
            location.reload();
          }}
        >
          Sign out
        </button>
      </header>
      {edit && <div className="overlay">{form}</div>}
      <a className="mobile" href="#cart">
        Your cart · {cart.items.length} items · ₹{cart.total} ↓
      </a>
      <div className="layout">
        <section className="panel">
          <nav>
            {["Chat", "Explore"].map((t) => (
              <button
                key={t}
                className={t === tab ? "active" : ""}
                onClick={() => (t === "Chat" ? A(t) : browse(""))}
              >
                {t}
              </button>
            ))}
            <small>Simulated delivery</small>
          </nav>
          {error && <p role="alert">{error}</p>}
          {tab === "Explore" ? (
            <>
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  browse(query);
                }}
              >
                <input
                  placeholder="Dish, cuisine or restaurant"
                  value={query}
                  onChange={(e) => Q(e.target.value)}
                />
                <button>Search</button>
              </form>
              <article>
                {!menu.length && "No matches for your preferences."}
                {menu.map((r) => (
                  <details key={r.id}>
                    <summary>
                      {r.name} · {r.cuisine} · ★ {r.rating}
                    </summary>
                    {r.matches.map(dish)}
                  </details>
                ))}
              </article>
            </>
          ) : (
            <>
              <article>
                {!history.length && (
                  <div className="welcome">
                    <Art />
                    <h1>What’s cooking?</h1>
                    <p>Tell me what you’re craving, in English or Hinglish.</p>
                    {[
                      "Dosa under ₹350",
                      "Kuch spicy chahiye",
                      "Jain lunch",
                    ].map((t) => (
                      <button key={t} onClick={() => chat(t)}>
                        {t}
                      </button>
                    ))}
                  </div>
                )}
                {history.map((r, i) => (
                  <div key={i}>
                    <p className="mine">{r.message}</p>
                    <small>
                      ✦ Genie {r.mode === "local" ? " · local mode" : ""}
                    </small>
                    {r.traces.map((t, j) => (
                      <small key={j}>
                        {t.name} {t.dish_id} {t.quantity} → {t.outcome}
                      </small>
                    ))}
                    <p>{r.text || "Checking…"}</p>
                    {r.options?.map(dish)}
                    {i === history.length - 1 &&
                      !busy &&
                      /Confirm this|Allow it/.test(r.text) && (
                        <>
                          <button onClick={() => chat("Yes")}>Yes</button>{" "}
                          <button onClick={() => chat("No")}>No</button>
                        </>
                      )}
                  </div>
                ))}
                <div ref={bottom} />
              </article>
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  chat(draft);
                }}
              >
                <input
                  aria-label="Message Genie"
                  placeholder="Ask Genie for a meal…"
                  value={draft}
                  onChange={(e) => T(e.target.value)}
                />
                <button className="primary" disabled={busy}>
                  Send ↑
                </button>
              </form>
            </>
          )}
        </section>
        <aside id="cart">
          <h2>
            Your cart <em>({cart.items.length})</em>
          </h2>
          <small>
            {user.address} · {user.city}
          </small>
          {!cart.items.length && (
            <p>Your cart is empty. Ask Genie or explore nearby menus.</p>
          )}
          {cart.items.map((d) => (
            <div className="dish" key={d.id}>
              <div>
                {d.name}
                <small>₹{d.line_total}</small>
              </div>
              <div className="step">
                <button
                  disabled={busy}
                  onClick={() =>
                    chat(
                      (d.quantity === 1
                        ? "remove"
                        : "set " + (d.quantity - 1)) +
                        " " +
                        d.id,
                    )
                  }
                >
                  −
                </button>
                {d.quantity}
                <button disabled={busy} onClick={() => chat("Add " + d.id)}>
                  +
                </button>
              </div>
            </div>
          ))}
          <h3>
            Total <span>₹{cart.total}</span>
          </h3>
          <small>
            {user.budget ? "Budget ₹" + user.budget : "No budget set"} ·{" "}
            {cart.eta_minutes || 0} min
          </small>
          <button
            className="primary"
            disabled={!cart.total || busy}
            onClick={() => chat("Preview")}
          >
            Review order →
          </button>
          <h2>Orders</h2>
          {!orders.length && <small>No orders yet</small>}
          {orders.map((o, i) => (
            <div key={o.order_id} className="order">
              <b>
                {o.status.replaceAll("_", " ")} · ₹{o.total}
              </b>
              <details>
                <summary>Delivery timeline</summary>
                {o.history.map((h) => (
                  <small key={h.status}>
                    {new Date(h.at).toLocaleTimeString()} ·{" "}
                    {h.status.replaceAll("_", " ")}
                  </small>
                ))}
              </details>
              <small>
                {o.items.map((d) => d.quantity + " × " + d.name).join(", ")}
              </small>
              {o.remaining_seconds > 0 && (
                <progress max={180} value={180 - o.remaining_seconds} />
              )}{" "}
              {!i && ["PLACED", "ACCEPTED"].includes(o.status) && (
                <button disabled={busy} onClick={() => chat("Cancel order")}>
                  Cancel order
                </button>
              )}
            </div>
          ))}
        </aside>
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
