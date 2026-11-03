// Public Supabase settings for the browser. The publishable (anon) key is safe
// to expose: it only identifies the project; access is enforced server-side.
import { supabaseConfig, json } from "../lib/auth.mjs";

export default async () => {
  const { url, key } = supabaseConfig();
  if (!key) return json(500, { error: "SUPABASE_PUBLISHABLE_KEY is not set in Netlify environment variables." });
  return json(200, { supabaseUrl: url, supabaseKey: key });
};

export const config = { path: "/api/config" };
