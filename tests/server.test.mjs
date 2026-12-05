import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.APOLLO_API_KEY = "test-key";
process.env.ALLOWED_EMAILS = "manny@example.com";
process.env.ALLOWED_DOMAINS = "@adb.example";

const { isAllowed, isApproved, profileOf, getUser, DEFAULT_GOOGLE_CLIENT_ID, TOKENINFO_URL } = await import("../netlify/lib/auth.mjs");
const { ACTIONS, toQuery } = await import("../netlify/lib/apollo-actions.mjs");
const apollo = (await import("../netlify/functions/apollo.mjs")).default;
const me = (await import("../netlify/functions/me.mjs")).default;
const config = (await import("../netlify/functions/config.mjs")).default;

// Fake Google tokeninfo + Apollo. Tokens map to Google ID-token claims; anything else
// is rejected with 400 like Google does.
const AUD = DEFAULT_GOOGLE_CLIENT_ID;
const future = () => String(Math.floor(Date.now() / 1000) + 3600);
const claims = (sub, email, extra = {}) => ({ iss: "https://accounts.google.com", aud: AUD, sub, email, email_verified: "true", exp: future(), ...extra });
const TOKENS = {
  "tok-manny": claims("u1", "Manny@Example.com", { name: "Manny Ruiz", picture: "https://lh3.googleusercontent.com/a/x" }),
  "tok-staff": claims("u2", "ana@adb.example", { name: "Ana" }),
  "tok-stranger": claims("u3", "someone@gmail.com"),
  // Allowlisted address that Google says is NOT verified.
  "tok-unverified": claims("u4", "manny@example.com", { email_verified: "false" }),
  // Valid Google token, but minted for a different app.
  "tok-other-app": claims("u5", "manny@example.com", { aud: "123-other.apps.googleusercontent.com" }),
  "tok-expired": claims("u6", "manny@example.com", { exp: String(Math.floor(Date.now() / 1000) - 10) }),
};
const USERS = {};
for (const k of ["tok-manny", "tok-stranger", "tok-unverified"]) USERS[k] = await (async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async (url) => tokeninfo(url);
  try { return await getUser(k); } finally { globalThis.fetch = saved; }
})();
function tokeninfo(url) {
  const t = TOKENS[new URL(url).searchParams.get("id_token")];
  return t ? new Response(JSON.stringify(t)) : new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 });
}
const isGoogle = (url) => String(url).startsWith(TOKENINFO_URL);
let apolloCalls;
const realFetch = globalThis.fetch;
beforeEach(() => {
  apolloCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    if (isGoogle(url)) return tokeninfo(url);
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

test("/api/config exposes only the public Google client ID", async () => {
  const body = await (await config()).json();
  assert.deepEqual(body, { googleClientId: AUD });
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
    isGoogle(url)
      ? tokeninfo(url)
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

test("unverified email is not approved even if allowlisted", async () => {
  assert.equal(isApproved(USERS["tok-manny"]), true);
  assert.equal(isApproved(USERS["tok-unverified"]), false);
  const m = await (await me(new Request("http://x/api/me", { headers: { authorization: "Bearer tok-unverified" } }))).json();
  assert.equal(m.allowed, false);
  const res = await apollo(post("tok-unverified", { action: "profile" }));
  assert.equal(res.status, 403);
  assert.equal(apolloCalls.length, 0);
});

test("prototype keys are not actions", async () => {
  for (const action of ["toString", "constructor", "__proto__", "hasOwnProperty", 42, null]) {
    const res = await apollo(post("tok-manny", { action }));
    assert.equal(res.status, 400, `action ${String(action)} must be rejected`);
  }
  assert.equal(apolloCalls.length, 0);
});

test("Apollo 401 (bad API key) does not look like a signed-out user", async () => {
  globalThis.fetch = async (url) =>
    isGoogle(url)
      ? tokeninfo(url)
      : new Response(JSON.stringify({ error_details: { code: "AUTH.AUTHENTICATION.API_KEY_INVALID", message: "This API key is not valid." } }), { status: 401 });
  const res = await apollo(post("tok-manny", { action: "profile" }));
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.match(body.error, /API key is not valid/);
  assert.equal(body.status, 401);
});

test("Apollo error_details.message is surfaced; network failures are 502", async () => {
  globalThis.fetch = async (url) =>
    isGoogle(url)
      ? tokeninfo(url)
      : new Response(JSON.stringify({ error_details: { code: "X", message: "Name is required" } }), { status: 422 });
  const r = await apollo(post("tok-manny", { action: "createDeal", params: { name: "X" } }));
  assert.equal(r.status, 422);
  assert.equal((await r.json()).error, "Name is required");

  globalThis.fetch = async (url) => {
    if (isGoogle(url)) return tokeninfo(url);
    throw new TypeError("fetch failed");
  };
  assert.equal((await apollo(post("tok-manny", { action: "profile" }))).status, 502);
});

test("blank fields are never sent (empty values clear data on run_dedupe)", async () => {
  const res = await apollo(post("tok-manny", {
    action: "createContact",
    params: { first_name: "Ana", last_name: "  ", title: "", email: "", label_names: ["", "  "] },
  }));
  assert.equal(res.status, 200);
  const sent = JSON.parse(apolloCalls[0].init.body);
  assert.deepEqual(Object.keys(sent).sort(), ["first_name", "run_dedupe"]);
  assert.equal(ACTIONS.searchContacts.build({ keywords: "" }).body.q_keywords, undefined);
});

test("GET actions send no body; POST actions without a body send {}", async () => {
  for (const action of ["profile", "listDealStages", "listDeals", "listEmailAccounts"]) {
    await apollo(post("tok-manny", { action }));
  }
  await apollo(post("tok-manny", { action: "usageStats" }));
  for (const c of apolloCalls.slice(0, 4)) {
    assert.equal(c.init.method, "GET");
    assert.equal(c.init.body, undefined, `${c.url} must not carry a body`);
  }
  assert.equal(apolloCalls[4].init.method, "POST");
  assert.equal(apolloCalls[4].init.body, "{}");
});

// Paths, methods and parameter placement checked against docs.apollo.io (Dec 2026).
test("actions match Apollo's documented endpoints", () => {
  const b = (name, p = {}) => ACTIONS[name].build(p);
  const ID = "66e34b81740c50074e3d1bd4";
  assert.deepEqual(b("profile"), { method: "GET", path: "/users/api_profile" });

  const sp = b("searchPeople", { titles: ["owner"], locations: ["Miami, Florida"], includeSimilarTitles: false });
  assert.equal(sp.method, "POST");
  assert.ok(sp.path.startsWith("/mixed_people/api_search?"), "api_search, not the old mixed_people/search");
  assert.ok(sp.path.includes("person_titles%5B%5D=owner"));
  assert.ok(sp.path.includes("organization_locations%5B%5D=Miami%2C+Florida"));
  assert.ok(sp.path.includes("include_similar_titles=false"));
  assert.equal(sp.body, undefined, "people search filters go in the query string");

  assert.ok(b("searchOrganizations", { name: "Presidente" }).path.startsWith("/mixed_companies/search?q_organization_name=Presidente"));

  const en = b("enrichPerson", { id: ID });
  assert.deepEqual(en, { method: "POST", path: `/people/match?id=${ID}&reveal_personal_emails=false` });

  const cc = b("createContact", { first_name: "A" });
  assert.equal(cc.method, "POST");
  assert.equal(cc.path, "/contacts");

  const cs = b("searchContacts", { keywords: "chef" });
  assert.equal(cs.method, "POST");
  assert.equal(cs.path, "/contacts/search");
  assert.equal(cs.body.sort_by_field, "contact_created_at");

  assert.deepEqual(b("listDealStages"), { method: "GET", path: "/opportunity_stages" });
  assert.deepEqual(b("listDeals", { page: 2, perPage: 100 }), {
    method: "GET", path: "/opportunities/search?sort_by_field=amount&page=2&per_page=100",
  });
  const cd = b("createDeal", { name: "X", amount: 5, opportunity_stage_id: ID, closed_date: "2026-12-31" });
  assert.equal(cd.method, "POST");
  assert.equal(cd.path, "/opportunities");
  assert.deepEqual(Object.keys(cd.body).filter((k) => cd.body[k] !== undefined).sort(), ["amount", "closed_date", "name", "opportunity_stage_id"]);

  assert.deepEqual(b("listSequences"), { method: "POST", path: "/emailer_campaigns/search?page=1&per_page=100" });
  assert.deepEqual(b("listEmailAccounts"), { method: "GET", path: "/email_accounts" });

  const seq = "66e9e215ece19801b219997f";
  const add = b("addToSequence", { sequence_id: seq, contact_ids: [ID], email_account_id: "6633baaece5fbd01c791d7ca" });
  assert.equal(add.method, "POST");
  assert.equal(add.body, undefined);
  assert.equal(add.path,
    `/emailer_campaigns/${seq}/add_contact_ids?emailer_campaign_id=${seq}&contact_ids%5B%5D=${ID}&send_email_from_email_account_id=6633baaece5fbd01c791d7ca`);

  const t = b("createTask", { user_id: ID, contact_id: ID, type: "call", due_at: "2026-12-10T15:00:00Z" });
  assert.equal(t.method, "POST");
  assert.equal(t.path, "/tasks");
  for (const k of ["user_id", "contact_id", "type", "status", "due_at"]) assert.ok(t.body[k], `${k} is required by Apollo`);
  assert.equal(t.body.status, "scheduled");

  assert.deepEqual(b("usageStats"), { method: "POST", path: "/usage_stats/api_usage_stats" });
});

test("deal amount and task due date reject missing values", () => {
  assert.equal(ACTIONS.createDeal.build({ name: "X", amount: null }).body.amount, undefined);
  assert.equal(ACTIONS.createDeal.build({ name: "X", amount: "" }).body.amount, undefined);
  assert.equal(ACTIONS.createDeal.build({ name: "X", amount: 0 }).body.amount, "0.00");
  const ID = "66e34b81740c50074e3d1bd4";
  assert.throws(() => ACTIONS.createTask.build({ user_id: ID, contact_id: ID, due_at: null }), /Invalid due date/);
  assert.throws(() => ACTIONS.addToSequence.build({ sequence_id: ID, contact_ids: [], email_account_id: ID }), /No contacts/);
});

test("ALLOWED_EMAILS=* admits any verified account", () => {
  const prev = process.env.ALLOWED_EMAILS;
  process.env.ALLOWED_EMAILS = "*";
  try {
    assert.equal(isAllowed("someone@gmail.com"), true);
    assert.equal(isAllowed(undefined), false);
    assert.equal(isApproved({ email: "someone@gmail.com" }), false, "still requires a verified email");
  } finally {
    process.env.ALLOWED_EMAILS = prev;
  }
});

test("tokens for another app, expired, or unknown are rejected", async () => {
  for (const tok of ["tok-other-app", "tok-expired", "garbage"]) {
    const res = await apollo(post(tok, { action: "profile" }));
    assert.equal(res.status, 401, tok);
  }
  assert.equal(apolloCalls.length, 0);
});
