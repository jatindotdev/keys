# Deploying from your own machine

For a maintainer who deploys with `cf` from a clone, instead of Deploy to Cloudflare and Workers Builds. Setting up Cloudflare and Access the first time: [self-host.md](self-host.md).

## How the config splits

- **`cloudflare.config.ts` is generic:** no account, no domain, no Access values. Deploy to Cloudflare starts from it.
  - `keep_bindings: ['plain_text', 'json']` under `unsafe`, so a deploy keeps vars set in the dashboard (cf has no `keep_vars`).
  - No `domains`, so a deploy leaves a dashboard custom domain alone.
- **Your `deploy.local.json` (gitignored) holds your deployment's own values:** `account_id`, the custom domain, `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.
  - `vite.config.ts` merges it over `cloudflare.config.ts` when it exists (the Cloudflare Vite plugin's `config` hook). `pnpm build` writes the result to `.cloudflare/output/v1/workers/default/worker.config.json`, which `cf deploy --prebuilt` uses.
  - So the commands stay the same, and each deploy re-asserts the domain and vars.
- **Why a local file, not a CI deploy job:** no Cloudflare API token in GitHub, and nothing deploys on push. The cost: the file lives on your machine only.

Its shape:

```json
{
  "account_id": "<your Cloudflare account ID>",
  "routes": [{ "pattern": "keys.example.com", "custom_domain": true }],
  "vars": {
    "ACCESS_TEAM_DOMAIN": "yourteam.cloudflareaccess.com",
    "ACCESS_AUD": "<your Access application's AUD tag>"
  }
}
```

- The AUD is in Zero Trust (the application's **Basic information**) and in the live Worker (the Worker's latest version, under Settings > Variables and Secrets).
- Neither Access value is a secret: the Worker checks every token's signature against Access's public keys.

## Keep a copy of the file

- Keys can hold it: a secure note named `Keys Deploy Config`, with the file's contents as its text.
- **Restore it** on a new machine, from the repo's folder:

```sh
keys get "Keys Deploy Config" text --out deploy.local.json
```

- Or rebuild it from the shape above.

## Each release

```sh
pnpm ship
```

- Stops without `deploy.local.json`, and prints only whether each of its values is present.
- Lists the commits going live since the last deploy (from the gitignored `.deployed-commit`; without it, the last 10). Warns about uncommitted changes and unpushed commits.
- Asks `Deploy to <domain>? (y/N)`. `pnpm ship --yes` skips the question; with no terminal and no `--yes` it stops.
- After deploying, prints the version id and saves the commit to `.deployed-commit`.

What it runs (`scripts/ship.ts`), stopping at the first failure:

```sh
pnpm check
pnpm build
cf deploy --prebuilt --dry-run   # bindings: the bucket and both Access vars
# your custom domain: read from .cloudflare/output/v1/workers/default/worker.config.json
cf deploy --prebuilt
```

- `pnpm build` without `deploy.local.json` builds the generic config: no route, no vars. `pnpm ship` stops on that build.
- `GET /api/version` reports the deployed commit and vault format. The CLI reads it before it saves, so deploy the app before installing a CLI that writes a newer format.

## Settings worth checking

- **workers.dev and preview URLs are off.** Both would skip Access, and passkeys only work on your custom domain.
- **Access covers the whole hostname:** path empty, so `/api` is covered too.
  - Policy: your own email only, with a login you trust (GitHub or one-time PIN).
  - Session: 24 hours or less.
  - Any service token in a Service Auth policy on the application can read and create everything; only a signed-in person can delete an unlock slot, or create or replace the recovery key.
- **`DEV_SKIP_ACCESS` isn't set.** It works only on `localhost` with no Access settings anyway; elsewhere the Worker ignores it and logs a warning.
- **Cost:** a personal vault stays far inside R2's free allowance.

## Create-only writes

Saves rely on R2 refusing a second write to the same name (`If-None-Match: *`). To check it on your own account:

1. Make a throwaway bucket: `npx wrangler r2 bucket create keys-race-test` (wrangler stays installed).
2. Point a copy of the config at it and run `npx wrangler dev --remote`.
3. Race several clients writing the same `vault/<n>.age`. Exactly one should win each round.
4. Delete the bucket: `npx wrangler r2 bucket delete keys-race-test`.
