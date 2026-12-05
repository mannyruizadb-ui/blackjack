// Google sign-in via Supabase Auth.
//
// Signing in proves WHO someone is. It doesn't mean they may use ADB's Apollo
// credits: any Google account can sign in. Apollo access is limited to the
// emails/domains in ALLOWED_EMAILS / ALLOWED_DOMAINS. With neither set,
// nobody gets access (fail closed). ALLOWED_EMAILS="*" lets ANY verified Google
// account in (and spend Apollo credits), so use it only deliberately.
import crypto from "node:crypto";

export const DEFAULT_SUPABASE_URL = "https://qciicvpafzgjsrqsvxwy.supabase.co";

// The publishable key is public by design (it only names the project; access
// is enforced server-side), so the defaults can live in code.
export const DEFAULT_SUPABASE_KEY = "sb_publishable_eCymslJpUvFmrKHBgmzHhA_LYsmKEBi";

/**
 * URL and key always travel as a pair: an env key is only used together with an
 * env SUPABASE_URL, so a stale key left in Netlify can't point at a dead project.
 */
export function supabaseConfig() {
  const envUrl = (process.env.SUPABASE_URL || "").trim();
  if (!envUrl) return { url: DEFAULT_SUPABASE_URL, key: DEFAULT_SUPABASE_KEY };
  return {
    url: envUrl.replace(/\/+$/, ""),
    key: process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "",
  };
}

const csv = (v) => (v || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

export function isAllowed(email) {
  if (!email) return false;
  const e = email.toLowerCase();
  const emails = csv(process.env.ALLOWED_EMAILS);
  const domains = csv(process.env.ALLOWED_DOMAINS).map((d) => d.replace(/^@/, ""));
  return emails.includes("*") || emails.includes(e) || domains.includes(e.split("@")[1]);
}

/**
 * Allowlisted AND verified. If the Supabase project ever has email/password
 * sign-up enabled without confirmation, anyone could register an allowlisted
 * address; Google sign-ins always carry email_confirmed_at.
 */
export function isApproved(user) {
  return Boolean(user?.email_confirmed_at) && isAllowed(user?.email);
}

// Cache verified tokens briefly so every Apollo call doesn't round-trip to Supabase.
const cache = new Map();
const CACHE_MS = 60 * 1000;

/** Returns the Supabase user for an access token, or null if it's invalid/expired. */
export async function getUser(token) {
  if (!token) return null;
  const { url, key } = supabaseConfig();
  if (!key) throw new Error("SUPABASE_PUBLISHABLE_KEY is not set in Netlify environment variables.");

  const id = crypto.createHash("sha256").update(token).digest("hex");
  const hit = cache.get(id);
  if (hit && hit.until > Date.now()) return hit.user;

  const res = await fetch(`${url}/auth/v1/user`, {
    headers: { apikey: key, authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const user = await res.json();
  if (!user?.id) return null;

  if (cache.size > 500) cache.clear();
  cache.set(id, { user, until: Date.now() + CACHE_MS });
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
