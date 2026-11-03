import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.APOLLO_API_KEY = "test-key";
process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
process.env.ALLOWED_EMAILS = "manny@example.com";
process.env.ALLOWED_DOMAINS = "@adb.example";

const { isAllowed, profileOf, DEFAULT_SUPABASE_URL } = await import("../netlify/lib/auth.mjs");
const { ACTIONS, toQuery } = await import("../netlify/lib/apollo-actions.mjs");
const apollo = (await import("../netlify/functions/apollo.mjs")).default;
const me = (await import("../netlify/functions/me.mjs")).default;
const config = (await import("../netlify/functions/config.mjs")).default;

// Fake Supabase + Apollo. Tokens map to users; anything else is rejected like Supabase does.
const USERS = {
  "tok-manny": { id: "u1", email: "Manny@Example.com", user_metadata: { full_name: "Manny Ruiz", avatar_url: "https://lh3.googleusercontent.com/a/x" } },
  "tok-staff": { id: "u2", email: "ana@adb.example", user_metadata: { name: "Ana" } },
  "tok-stranger": { id: "u3", email: "someone@gmail.com", user_metadata: {} },
};
let apolloCalls;
const realFetch = globalThis.fetch;
beforeEach(() => {
  apolloCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    if (url === `${DEFAULT_SUPABASE_URL}/auth/v1/user`) {
      assert.equal(init.headers.apikey, "sb_publishable_test");
      const user = USERS[init.headers.authorization.replace("Bearer ", "")];
      return user ? new Response(JSON.stringify(user)) : new Response("{}", { status: 401 });
    }
    apolloCalls.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
});
afterEach(() => (globalThis.fetch = realFetch));

const post = (token, body) =>
  new Request("http://x/api/apollo", {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: JSON.stringify(body),
  });

test("allowlist: exact emails and domains, case-insensitive, fail closed", () => {
  assert.equal(isAllowed("manny@example.com"), true);
  assert.equal(isAllowed("MANNY@EXAMPLE.COM"), true);
  assert.equal(isAllowed("ana@adb.example"), true);
  assert.equal(isAllowed("ana@evil-adb.example"), false);
  assert.equal(isAllowed("someone@gmail.com"), false);
  assert.equal(isAllowed(undefined), false);
  const saved = [process.env.ALLOWED_EMAILS, process.env.ALLOWED_DOMAINS];
  delete process.env.ALLOWED_EMAILS; delete process.env.ALLOWED_DOMAINS;
  assert.equal(isAllowed("manny@example.com"), false, "no allowlist configured means nobody");
  [process.env.ALLOWED_EMAILS, process.env.ALLOWED_DOMAINS] = saved;
});

test("profile uses Google name and photo", () => {
  assert.deepEqual(profileOf(USERS["tok-manny"]), {
    id: "u1", email: "Manny@Example.com", name: "Manny Ruiz", avatar: "https://lh3.googleusercontent.com/a/x",
  });
  assert.equal(profileOf(USERS["tok-stranger"]).name, "someone@gmail.com");
});

test("/api/config exposes only the public Supabase settings", async () => {
  const body = await (await config()).json();
  assert.deepEqual(body, { supabaseUrl: DEFAULT_SUPABASE_URL, supabaseKey: "sb_publishable_test" });
  assert.equal(JSON.stringify(body).includes("test-key"), false, "Apollo key must never be exposed");
});

test("/api/me reports identity and approval", async () => {
  const ok = await me(new Request("http://x/api/me", { headers: { authorization: "Bearer tok-manny" } }));
  assert.equal(ok.status, 200);
  const m = await ok.json();
  assert.equal(m.name, "Manny Ruiz");
  assert.equal(m.allowed, true);

  const stranger = await (await me(new Request("http://x/api/me", { headers: { authorization: "Bearer tok-stranger" } }))).json();
  assert.equal(stranger.allowed, false);

  const bad = await me(new Request("http://x/api/me", { headers: { authorization: "Bearer forged" } }));
  assert.equal(bad.status, 401);
});

test("apollo proxy: signed-out 401, unapproved 403, approved forwarded with key", async () => {
  assert.equal((await apollo(post(null, { action: "profile" }))).status, 401);
  assert.equal((await apollo(post("forged", { action: "profile" }))).status, 401);

  const denied = await apollo(post("tok-stranger", { action: "profile" }));
  assert.equal(denied.status, 403);
  assert.equal(apolloCalls.length, 0, "unapproved users must not reach Apollo");

  assert.equal((await apollo(post("tok-staff", { action: "deleteEverything" }))).status, 400);

  const res = await apollo(post("tok-manny", { action: "createContact", params: { first_name: "Ana" } }));
  assert.equal(res.status, 200);
  assert.equal(apolloCalls[0].url, "https://api.apollo.io/api/v1/contacts");
  assert.equal(apolloCalls[0].init.headers["x-api-key"], "test-key");
  const sent = JSON.parse(apolloCalls[0].init.body);
  assert.equal(sent.first_name, "Ana");
  assert.equal("last_name" in sent, false, "undefined fields must not be sent (they would clear data on dedupe)");
});

test("apollo errors are passed through", async () => {
  globalThis.fetch = async (url) =>
    url.includes("supabase")
      ? new Response(JSON.stringify(USERS["tok-manny"]))
      : new Response(JSON.stringify({ error: "nope" }), { status: 429, headers: { "retry-after": "30" } });
  const limited = await apollo(post("tok-manny", { action: "profile" }));
  assert.equal(limited.status, 429);
});

test("query builder uses Apollo array syntax", () => {
  assert.equal(toQuery({ "person_titles[]": ["owner", "general manager"], page: 1, empty: "" }),
    "?person_titles%5B%5D=owner&person_titles%5B%5D=general+manager&page=1");
});

test("action builders validate input", () => {
  assert.throws(() => ACTIONS.enrichPerson.build({ id: "../../admin" }));
  assert.throws(() => ACTIONS.createDeal.build({}));
  assert.equal(ACTIONS.createDeal.build({ name: "X", amount: 1234.5 }).body.amount, "1234.50");
  assert.equal(ACTIONS.searchPeople.build({ perPage: 9999 }).path.includes("per_page=100"), true);
  assert.equal(ACTIONS.createContact.build({ first_name: "A" }).body.run_dedupe, true);
});
