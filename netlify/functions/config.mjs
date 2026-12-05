// Public sign-in settings for the browser. The Google OAuth client ID is public
// by design; access is enforced server-side.
import { googleClientId, json } from "../lib/auth.mjs";

export default async () => json(200, { googleClientId: googleClientId() });

export const config = { path: "/api/config" };
