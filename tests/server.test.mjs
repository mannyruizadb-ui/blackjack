import { test } from "node:test";
import assert from "node:assert/strict";

process.env.APP_PASSWORD = "test-password";
process.env.APOLLO_API_KEY = "test-key";

const { issueToken, verifyToken, passwordMatches } = await import("../netlify/lib/auth.mjs");
const { ACTIONS, toQuery } = await import("../netlify/lib/apollo-actions.mjs");
const apollo = (await import("../netlify/functions/apollo.mjs")).default;
const login = (await import("../netlify/functions/login.mjs")).default;

test("tokens verify, expire, and reject tampering", () => {
  const t = issueToken();
  assert.equal(verifyToken(t), true);
  assert.equal(verifyToken(t, Date.now() + 13 * 3600 * 1000), false);
  assert.equal(verifyToken(t.replace(/.$/, (c) => (c === "A" ? "B" : "A"))), false);
  assert.equal(verifyToken("999999999999999.abc"), false);
  assert.equal(verifyToken(undefined), false);
});

test("password check", () => {
  assert.equal(passwordMatches("test-password"), true);
  assert.equal(passwordMatches("nope"), false);
  assert.equal(passwordMatches(undefined), false);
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

test("login issues a token only for the right password", async () => {
  const bad = await login(new Request("http://x/api/login", { method: "POST", body: JSON.stringify({ password: "x" }) }));
  assert.equal(bad.status, 401);
  const ok = await login(new Request("http://x/api/login", { method: "POST", body: JSON.stringify({ password: "test-password" }) }));
  assert.equal(ok.status, 200);
  assert.ok((await ok.json()).token);
});

test("apollo proxy requires auth, rejects unknown actions, forwards with key", async () => {
  const unauth = await apollo(new Request("http://x/api/apollo", { method: "POST", body: "{}" }));
  assert.equal(unauth.status, 401);

  const headers = { authorization: `Bearer ${issueToken()}` };
  const unknown = await apollo(new Request("http://x/api/apollo", { method: "POST", headers, body: JSON.stringify({ action: "deleteEverything" }) }));
  assert.equal(unknown.status, 400);

  const realFetch = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  try {
    const res = await apollo(new Request("http://x/api/apollo", {
      method: "POST", headers, body: JSON.stringify({ action: "createContact", params: { first_name: "Ana" } }),
    }));
    assert.equal(res.status, 200);
    assert.equal(seen.url, "https://api.apollo.io/api/v1/contacts");
    assert.equal(seen.init.headers["x-api-key"], "test-key");
    const sent = JSON.parse(seen.init.body);
    assert.equal(sent.first_name, "Ana");
    assert.equal("last_name" in sent, false, "undefined fields must not be sent (they would clear data on dedupe)");

    globalThis.fetch = async () => new Response(JSON.stringify({ error: "nope" }), { status: 429, headers: { "retry-after": "30" } });
    const limited = await apollo(new Request("http://x/api/apollo", { method: "POST", headers, body: JSON.stringify({ action: "profile" }) }));
    assert.equal(limited.status, 429);
  } finally {
    globalThis.fetch = realFetch;
  }
});
