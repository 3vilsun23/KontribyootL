# Kontributomy

A minimalist website that is rewritten by strangers, one opportunity at a time. Cloudflare Workers + D1, GitHub OAuth, GitHub Actions. Everything fits inside Cloudflare's and GitHub's free tiers.

## How it works

| Piece | Job |
|---|---|
| `public/index.html`, `style.css`, `app.js` | The protected original: name, description, charter. Opportunity, Hall of Fame and layers are rendered from the API. |
| `src/worker.js` | API, GitHub OAuth, atomic claims, PR callbacks, admin API, security headers. Serves `public/` too. |
| `schema.sql` | D1 tables. A partial UNIQUE index makes double-claiming impossible; triggers make the Hall append-only. |
| `.github/workflows/validate-pr.yml` | Checks every PR against the Worker's reservations; closes or flags bad ones. |
| `.github/workflows/pr-closed.yml` | On merge, tells the Worker to mark the claim accepted and write the Hall entry. |
| `public/c/<id>/` | Where each accepted contribution lives. |

**Lifecycle:** you open an opportunity (admin API) → visitor clicks *Claim* → GitHub OAuth → Worker inserts a claim row (the first INSERT wins, the database rejects the rest) → contribution ID + 48h → contributor opens a PR adding `public/c/<id>/` → Action verifies author's GitHub **id**, the contribution ID, the window and the touched paths → you review and merge → Action calls the Worker → claim accepted, Hall entry written (if the contributor consented) → you deploy and it goes live.

**What is protected:** the Action closes any PR from anyone but you that touches a path outside its own `public/c/<id>/` folder. Add branch protection (below) so that this is also enforced by GitHub. Only you can merge or deploy. Contributions are served with `Content-Security-Policy: sandbox`, so their JavaScript runs in an opaque origin and cannot use visitors' cookies or call your API.

## Deploy

You need a Cloudflare account (free), a GitHub account, and Node 20+.

1. **Create the public repo** on GitHub and push this folder to `main`. Edit `.github/CODEOWNERS` (your username).
2. **Install and log in:** `npm install` then `npx wrangler login`.
3. **Create the database:** `npx wrangler d1 create kontributomy`. Copy the `database_id` into `wrangler.toml`, and set `OWNER_LOGIN` and `REPO` there.
4. **Load the schema:** `npm run db:init:remote`.
5. **Create a GitHub OAuth App** (Settings, Developer settings, OAuth Apps). Homepage URL: your site URL. Callback URL: `https://YOUR-SITE/api/auth/callback`. Your site URL is shown after the first deploy (`https://kontributomy.<account>.workers.dev`) or is your custom domain. If you don't know it yet, deploy once first (step 7), then come back and edit the app.
6. **Set the secrets:**
   ```
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   npx wrangler secret put SESSION_SECRET   # openssl rand -hex 32
   npx wrangler secret put ACTION_SECRET    # openssl rand -hex 32
   npx wrangler secret put ADMIN_TOKEN      # openssl rand -hex 32
   ```
7. **Deploy:** `npm run deploy`.
8. **Connect GitHub Actions** (repo Settings, Secrets and variables, Actions): variable `WORKER_URL` = your site URL (no trailing slash); secret `ACTION_SECRET` = the same value as in step 6. Optional: variable `OWNER_LOGIN` if the repo belongs to an organization. For auto-deploy after merges, also add secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; otherwise run `npm run deploy` yourself after merging.
9. **Protect `main`** (Settings, Branches, add a rule for `main`): require a pull request, require review from Code Owners, require the status check `validate`, and do not allow others to push. Under Actions, General, keep "Read repository contents" as the default token permission.
10. **Open your first opportunity:**
    ```
    curl -X POST https://YOUR-SITE/api/admin/opportunities \
      -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
      -d '{"title":"Build something that plays","brief":"A tiny game, toy or instrument. Anything, as long as it opens in a browser."}'
    ```

## Running it day to day

```
# who holds what
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://YOUR-SITE/api/admin/claims
# withdraw an opportunity nobody should claim
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://YOUR-SITE/api/admin/opportunities/1/cancel
# manual overrides if you ever need them (the merge Action normally does accept)
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://YOUR-SITE/api/admin/claims/hc-xxxxxxxxxx/accept
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://YOUR-SITE/api/admin/claims/hc-xxxxxxxxxx/reject
```

Review rule of thumb: read the JavaScript in every contribution before merging. The sandbox protects your site and your visitors' accounts, but it cannot stop a contribution being annoying, deceptive or malicious toward people who open it (phishing forms, crypto miners, unwanted popups). Rejecting is always fine. Closing a PR yourself marks the claim rejected; the opportunity then opens again.

## Local development

```
cp .dev.vars.example .dev.vars        # fill in values; use a separate OAuth app with callback http://localhost:8787/api/auth/callback
npm run db:init:local
npm run dev
```

## Notes and limits

- Expired reservations are released lazily whenever the site is loaded or someone claims. No cron is needed.
- One active reservation per GitHub user, and GitHub accounts younger than `MIN_ACCOUNT_AGE_DAYS` cannot claim.
- The Hall shows only people who ticked the consent box. Counts of accepted contributions and contributors include everyone accepted.
- Sandboxed contributions cannot use `localStorage` or cookies and cannot call the site API. If you ever want to allow that for a particular contribution, that is a deliberate decision to make yourself: add `allow-same-origin` to `SANDBOX_CSP` only for trusted, reviewed paths.
- Consider adding a free Cloudflare rate-limiting rule on `/api/auth/*`.
