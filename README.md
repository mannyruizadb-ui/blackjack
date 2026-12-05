# ADB Sales Hub

Internal sales app for **America's Dust Busters / Star Linen Service**, built on the [Apollo.io API](https://docs.apollo.io/).

| Tab | What it does | Apollo endpoints | Credits |
| --- | --- | --- | --- |
| Dashboard | Open pipeline, won value, contact count, recent contacts | `users/api_profile`, `contacts/search`, `opportunities/search` | 0 |
| Find prospects | Search Miami-Dade restaurant, condo, healthcare and office decision-makers | `mixed_people/api_search` | 0 |
| Enrich & save | Reveal full name and work email, then save as an Apollo contact (deduped) | `people/match`, `contacts` | ~1 per person found |
| Contacts | Search saved contacts, add to a sequence, create call/email tasks | `contacts/search`, `emailer_campaigns/*`, `email_accounts`, `tasks` | 0 |
| Proposal | Price an account (rental + replacement), check savings vs. the current vendor, print to PDF, create an Apollo deal for the annual value | `opportunity_stages`, `opportunities` | 0 |
| Pipeline | Deals grouped by stage with totals | `opportunity_stages`, `opportunities/search` | 0 |
| Settings | Price book, default sending mailbox, API usage | `email_accounts`, `usage_stats/api_usage_stats` | 0 |

## Architecture

```
browser (public/) ──► Supabase Auth ──► Google           "Sign in with Google" (PKCE)
                  ──► /api/config  (functions/config.mjs)  public Supabase URL + publishable key
                  ──► /api/me      (functions/me.mjs)      name, photo, email, approved?
                  ──► /api/apollo  (functions/apollo.mjs)  verifies Supabase token + allowlist,
                                                           runs one allowlisted action with x-api-key
                                                           └─► https://api.apollo.io/api/v1/...
```

- **The Apollo key never reaches the browser.** It lives only in Netlify environment variables.
- **The proxy is not open.** The browser can only trigger the actions in `netlify/lib/apollo-actions.mjs`, and every input is validated there.
- **Google sign-in through Supabase.** After signing in, the dashboard greets you by name with your Google photo.
- **Signing in isn't the same as access.** Any Google account can sign in, but only emails in `ALLOWED_EMAILS` / `ALLOWED_DOMAINS` can use Apollo. Everyone else sees a "not approved yet" screen. If neither variable is set, nobody gets access.
- **No build step.** Plain HTML, CSS and ES modules, plus Node functions. `public/vendor/supabase.js` is supabase-js 2.45.4 (UMD), served from the site so the CSP can stay `script-src 'self'`.
- Proposal math (`public/js/proposal.js`) uses integer cents and is unit-tested.

## Deploy on Netlify

1. In Netlify: **Add new project → Import from Git → GitHub →** pick this repo, branch `main`. The build settings come from `netlify.toml`, so leave the form as it is.
2. Under **Project configuration → Environment variables**, add:
   - `APOLLO_API_KEY`: from <https://developer.apollo.io/#/keys>. A **master key** is the simplest choice; otherwise enable every endpoint listed in the table above.
   - `SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY` (optional, set both or neither): override the built-in defaults, which point at the **ADB Inventory** project (`https://qciicvpafzgjsrqsvxwy.supabase.co`) and its publishable key. A key set without the URL is ignored.
   - `ALLOWED_EMAILS`: comma-separated Google emails allowed in (`*` = any verified Google account — they can spend Apollo credits), and/or `ALLOWED_DOMAINS` (e.g. `adbmiami.com`) for a whole Google Workspace domain.
3. In Supabase → **Authentication → URL Configuration**, set **Site URL** to `https://adbleadgen.netlify.app` and add `https://adbleadgen.netlify.app/**` (and `http://localhost:8888/**` for local dev) to **Redirect URLs**.
4. In Supabase → **Authentication → Providers → Google**, make sure it's enabled with your Google client ID and secret. In Google Cloud, the OAuth client's authorized redirect URI must be `https://qciicvpafzgjsrqsvxwy.supabase.co/auth/v1/callback`.
5. Trigger a deploy. Every push to `main` redeploys.

## Develop locally

```bash
npm i -g netlify-cli
cp .env.example .env   # fill in real values
netlify dev            # http://localhost:8888
npm test               # unit tests (Node ≥ 18, no dependencies)
```

## Known limits

- **Your Apollo plan decides what works.** Free plans need a work-email account, and some endpoints (users, usage stats) need a master key. The app shows Apollo's error message when an endpoint is unavailable.
- **Proposal drafts and the price book are stored in each browser** (localStorage), not shared across the team. The deal you push to Apollo is the shared record.
- **Mobile phone reveal is not used.** It costs 8 credits per person and Apollo returns it asynchronously through a webhook.
- **Records created with an API key are owned by the workspace's oldest admin** (Apollo's rule). The dashboard shows which user that is.
