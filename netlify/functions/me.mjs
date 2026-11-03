// Who am I, and am I approved to use the app?
import { getUser, bearer, isAllowed, profileOf, json } from "../lib/auth.mjs";

export default async (req) => {
  let user;
  try {
    user = await getUser(bearer(req));
  } catch (e) {
    return json(500, { error: e.message });
  }
  if (!user) return json(401, { error: "Please sign in again." });
  return json(200, { ...profileOf(user), allowed: isAllowed(user.email) });
};

export const config = { path: "/api/me" };
