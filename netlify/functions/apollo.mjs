import { verifyToken, bearer, json } from "../lib/auth.mjs";
import { ACTIONS, APOLLO_BASE } from "../lib/apollo-actions.mjs";

/** Drop undefined keys so Apollo doesn't receive `"field": null` (which can clear data). */
function clean(obj) {
  if (!obj) return undefined;
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

export default async (req) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  if (!verifyToken(bearer(req))) return json(401, { error: "Session expired. Please sign in again." });

  const key = process.env.APOLLO_API_KEY;
  if (!key) return json(500, { error: "APOLLO_API_KEY is not set in Netlify environment variables." });

  let payload;
  try {
    payload = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON" });
  }

  const action = ACTIONS[payload?.action];
  if (!action) return json(400, { error: `Unknown action: ${payload?.action}` });

  let request;
  try {
    request = action.build(payload.params || {});
  } catch (e) {
    return json(400, { error: e.message });
  }

  let res;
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
  } catch (e) {
    return json(502, { error: `Could not reach Apollo: ${e.message}` });
  }

  const text = await res.text();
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
    return json(res.status, { error: msg, status: res.status });
  }
  return json(200, data);
};

export const config = { path: "/api/apollo" };
