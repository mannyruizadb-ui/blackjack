// Google sign-in, verified directly with Google (no third-party auth service).
//
// The browser signs in with Google and gets a signed ID token (a JWT). Every
// server call sends it as a Bearer token; we have Google check it and confirm
// it was issued for OUR client ID. Signing in proves WHO someone is. Apollo
// access is limited to ALLOWED_EMAILS / ALLOWED_DOMAINS; with neither set,
// nobody gets in (fail closed). ALLOWED_EMAILS="*" lets ANY verified Google
// account in (and spend Apollo credits), so use it only deliberately.
import crypto from "node:crypto";

// Public by design: the OAuth client ID is visible in every Google sign-in URL.
export const DEFAULT_GOOGLE_CLIENT_ID = "775948470441-vj69p3a48csu38b0dc07j50q02q61e2h.apps.googleusercontent.com";
export const TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";

export function googleClientId() {
  return (process.env.GOOGLE_CLIENT_ID || DEFAULT_GOOGLE_CLIENT_ID).trim();
}

const csv = (v) => (v || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

export function isAllowed(email) {
  if (!email) return false;
  const e = email.toLowerCase();
  const emails = csv(process.env.ALLOWED_EMAILS);
  const domains = csv(process.env.ALLOWED_DOMAINS).map((d) => d.replace(/^@/, ""));
  return emails.includes("*") || emails.includes(e) || domains.includes(e.split("@")[1]);
}

/** Allowlisted AND Google says the email is verified. */
export function isApproved(user) {
  return Boolean(user?.email_confirmed_at) && isAllowed(user?.email);
}

// Cache verified tokens briefly so every Apollo call doesn't round-trip to Google.
const cache = new Map();
const CACHE_MS = 60 * 1000;
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

/**
 * Returns the user for a Google ID token, or null if it's invalid, expired, or
 * issued for another app. Shape: { id, email, email_confirmed_at, user_metadata }.
 */
export async function getUser(token) {
  if (!token) return null;
  const id = crypto.createHash("sha256").update(token).digest("hex");
  const hit = cache.get(id);
  if (hit && hit.until > Date.now()) return hit.user;

  const res = await fetch(`${TOKENINFO_URL}?id_token=${encodeURIComponent(token)}`);
  if (!res.ok) return null; // Google rejects bad signatures and expired tokens with 400
  const t = await res.json().catch(() => null);
  if (!t?.sub || t.aud !== googleClientId() || !ISSUERS.has(t.iss)) return null;
  const exp = Number(t.exp) * 1000;
  if (!(exp > Date.now())) return null;

  const user = {
    id: t.sub,
    email: t.email || "",
    email_confirmed_at: t.email_verified === true || t.email_verified === "true" ? new Date().toISOString() : null,
    user_metadata: { full_name: t.name || "", avatar_url: t.picture || "" },
  };
  if (cache.size > 500) cache.clear();
  cache.set(id, { user, until: Math.min(Date.now() + CACHE_MS, exp) });
  return user;
}

export function profileOf(user) {
  const m = user?.user_metadata || {};
  return {
    id: user?.id,
    email: user?.email,
    name: m.full_name || m.name || user?.email || "",
    avatar: m.avatar_url || m.picture || "",
  };
}

export function bearer(req) {
  const h = req.headers.get("authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7) : null;
}

export function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/** Shared guard: resolves to { user } or { response } to return immediately. */
export async function requireAllowedUser(req) {
  let user;
  try {
    user = await getUser(bearer(req));
  } catch (e) {
    return { response: json(500, { error: e.message }) };
  }
  if (!user) return { response: json(401, { error: "Please sign in again." }) };
  if (!isApproved(user)) {
    return { response: json(403, { error: `${user.email} isn't approved to use ADB Sales Hub yet.`, code: "not_allowed" }) };
  }
  return { user };
}
