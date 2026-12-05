import { requireAllowedUser, json } from "../lib/auth.mjs";
import { ACTIONS, APOLLO_BASE } from "../lib/apollo-actions.mjs";

/** Drop undefined keys so Apollo doesn't receive `"field": null` (which can clear data). */
function clean(obj) {
  if (!obj) return undefined;
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

export default async (req) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  const auth = await requireAllowedUser(req);
  if (auth.response) return auth.response;

  const key = process.env.APOLLO_API_KEY;
  if (!key) return json(500, { error: "APOLLO_API_KEY is not set in Netlify environment variables." });

  let payload;
  try {
    payload = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON" });
  }

  // Own keys only: "toString", "constructor" etc. would otherwise resolve via the prototype.
  const name = typeof payload?.action === "string" ? payload.action : "";
  const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
  if (!action) return json(400, { error: `Unknown action: ${String(payload?.action).slice(0, 50)}` });

  let request;
  try {
    request = action.build(payload.params || {});
  } catch (e) {
    return json(400, { error: e.message });
  }

  let res, text;
  try {
    res = await fetch(APOLLO_BASE + request.path, {
      method: request.method,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-cache",
        "x-api-key": key,
      },
      body: request.body ? JSON.stringify(clean(request.body)) : request.method === "POST" ? "{}" : undefined,
    });
    text = await res.text();
  } catch (e) {
    return json(502, { error: `Could not reach Apollo: ${e.message}` });
  }
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 500) };
  }

  if (!res.ok) {
    const msg =
      data?.error_details?.message || data?.error || data?.message ||
      (res.status === 403 ? "Your Apollo API key doesn't have access to this endpoint (it may need a master key)." : null) ||
      (res.status === 429 ? `Apollo rate limit hit. Retry in ${res.headers.get("retry-after") || "a few"} seconds.` : null) ||
      `Apollo returned ${res.status}`;
    // A 401 from Apollo means ADB's API key is bad, not the user's session. Passing it
    // through would make the browser sign the user out, so report it as a gateway error.
    if (res.status === 401) {
      return json(502, { error: `Apollo rejected the API key (${msg}). Check APOLLO_API_KEY in Netlify.`, status: 401 });
    }
    return json(res.status, { error: msg, status: res.status });
  }
  return json(200, data);
};

export const config = { path: "/api/apollo" };
