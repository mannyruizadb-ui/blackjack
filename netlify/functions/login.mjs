import { passwordMatches, issueToken, json } from "../lib/auth.mjs";

export default async (req) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  if (!process.env.APP_PASSWORD) {
    return json(500, { error: "APP_PASSWORD is not set in Netlify environment variables." });
  }
  let body = {};
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON" });
  }
  if (!passwordMatches(body.password)) {
    await new Promise((r) => setTimeout(r, 600)); // slow down guessing
    return json(401, { error: "Wrong password" });
  }
  return json(200, { token: issueToken() });
};

export const config = { path: "/api/login" };
