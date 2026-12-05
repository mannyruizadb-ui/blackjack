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
browser (public/) ──► accounts.google.com               "Sign in with Google" → signed ID token
                  ──► /api/config  (functions/config.mjs)  public Google OAuth client ID
                  ──► /api/me      (functions/me.mjs)      name, photo, email, approved?
                  ──► /api/apollo  (functions/apollo.mjs)  verifies the Google ID token + allowlist,
                                                           runs one allowlisted action with x-api-key
                                                           └─► https://api.apollo.io/api/v1/...
```

- **The Apollo key never reaches the browser.** It lives only in Netlify environment variables.
- **The proxy is not open.** The browser can only trigger the actions in `netlify/lib/apollo-actions.mjs`, and every input is validated there.
- **Google sign-in, verified by our own function.** No auth service in between: the server has Google check each ID token and that it was issued for this app's client ID. Tokens last about an hour, then you sign in again. After signing in, the dashboard greets you by name with your Google photo.
- **Signing in isn't the same as access.** Any Google account can sign in, but only emails in `ALLOWED_EMAILS` / `ALLOWED_DOMAINS` can use Apollo. Everyone else sees a "not approved yet" screen. If neither variable is set, nobody gets access.
- **No build step.** Plain HTML, CSS and ES modules, plus Node functions. No third-party scripts, so the CSP stays `script-src 'self'`.
- Proposal math (`public/js/proposal.js`) uses integer cents and is unit-tested.

## Deploy on Netlify

1. In Netlify: **Add new project → Import from Git → GitHub →** pick this repo, branch `main`. The build settings come from `netlify.toml`, so leave the form as it is.
2. Under **Project configuration → Environment variables**, add:
   - `APOLLO_API_KEY`: from <https://developer.apollo.io/#/keys>. A **master key** is the simplest choice; otherwise enable every endpoint listed in the table above.
   - `GOOGLE_CLIENT_ID` (optional): the OAuth client ID from Google Cloud project **adb-sales-hub**. The current one is built in; set this only if you replace the client.
   - `ALLOWED_EMAILS`: comma-separated Google emails allowed in (`*` = any verified Google account — they can spend Apollo credits), and/or `ALLOWED_DOMAINS` (e.g. `adbmiami.com`) for a whole Google Workspace domain.
3. In Google Cloud (project **adb-sales-hub**) → **Google Auth Platform → Clients**, the web client must list `https://adbleadgen.netlify.app` under **Authorized JavaScript origins** and `https://adbleadgen.netlify.app/` under **Authorized redirect URIs** (add `http://localhost:8888` / `http://localhost:8888/` for local dev). The app is published, so any Google account can sign in; `ALLOWED_EMAILS` decides who gets past the sign-in screen.
4. Trigger a deploy. Every push to `main` redeploys.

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
