# Deploying Keys

Jatin's own deploy. Anyone else's: [self-host.md](self-host.md).

Touches the real Cloudflare account: Jatin runs it or says yes first.

## How the config splits

- **`wrangler.jsonc` is generic:** no account, no route, no Access values. Deploy to Cloudflare and strangers start from it.
  - `keep_vars: true`, so a deploy keeps vars set in the dashboard.
  - No routes, so a deploy leaves a dashboard custom domain alone.
- **`deploy.local.json` (gitignored) holds Jatin's values:** `account_id`, the `keys.jatinkumar.dev` custom domain, `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.
  - `vite.config.ts` merges it over `wrangler.jsonc` when it exists. `pnpm build` writes the result to `dist/keys/wrangler.json`, which `wrangler deploy` uses.
  - So the commands stay the same, and the deploy re-asserts the domain and vars.
- **Why a local file, not a CI deploy job:** no Cloudflare API token in GitHub, nothing deploys on push, and the commands don't change. The cost: the file lives on this Mac only.
- **Lost the file?** Rebuild it from "What's live" below. Its shape:

```json
{
  "account_id": "<from npx wrangler whoami>",
  "routes": [{ "pattern": "keys.jatinkumar.dev", "custom_domain": true }],
  "vars": {
    "ACCESS_TEAM_DOMAIN": "niduslabs.cloudflareaccess.com",
    "ACCESS_AUD": "<the shared app's AUD>"
  }
}
```

- The AUD is in Zero Trust (the shared application's **Basic information**) and in the live Worker (`npx wrangler versions view <id> --name keys`).

## What's live

- **Worker:** `keys` on `keys.jatinkumar.dev` (custom domain, from `routes` in `deploy.local.json`).
- **R2 bucket:** `keys-vault`.
- **Access:** the studio's shared application (team `niduslabs.cloudflareaccess.com`), `ACCESS_AUD` in `deploy.local.json`.
- **workers.dev, preview URLs:** off.
  - Both would skip Access, and passkeys only work on `keys.jatinkumar.dev`.
- **Cost:** R2 free allowance plus the Workers Paid plan the account has.
  - A personal vault uses well under 1%.

## Access settings

- **`keys.jatinkumar.dev` is on the shared Access application** (Zero Trust › Access › Applications). Any service token on that app gets full access.
  - Whole hostname, path empty, so `/api` is covered too.
  - Policy: your own email only, with a login you trust (GitHub or one-time PIN).
  - Session: 24 hours or less.

## Each release

```sh
pnpm check
pnpm build
npx wrangler deploy --dry-run   # bindings: keys-vault and both Access vars
npx wrangler triggers deploy --dry-run   # keys.jatinkumar.dev (custom domain)
npx wrangler deploy
```

- `pnpm build` without `deploy.local.json` builds the generic config: no route, no vars. Check the dry run before deploying.

## First real use

1. **Mac (Safari or Helium):** open `https://keys.jatinkumar.dev`, sign in through Access, create the vault.
   - The passkey is asked for twice.
2. **Mac:** print the recovery key.
   - Type back the two groups it asks for.
3. **iPhone:** open the site and unlock.
   - The passkey syncs through iCloud Keychain.
4. **Mac, Import page:** import `~/Work/personal/niduslabs/creds/`.
   - Keep the originals until everything is checked.
5. **Mac, Settings:** download an encrypted backup.
   - Keep it off the Mac.
6. **Terminal:** install `keys`.
   - While the repo is private: `gh release download cli-latest -R jatindotdev/keys -p install.sh -O - | sh` (needs `gh` signed in as jatindotdev).
   - Once it's public: `curl -fsSL https://github.com/niduslabs-dev/keys/releases/download/cli-latest/install.sh | sh`.
   - Needs `node`; no build tools.
   - Then `keys login --url https://keys.jatinkumar.dev` (needs the recovery key and the studio service token).
   - `keys update` later. It tries the public URL first and falls back to `gh`, so it works either way.

- Passkeys made on localhost don't work on the real domain, and the other way round.

## Setting up from scratch

Only for a new account or a rebuild. All done for the live setup.

1. **Account:** set `account_id` in `deploy.local.json` to the account with the `jatinkumar.dev` zone (`npx wrangler whoami` lists them).
2. **Bucket:** the first `npx wrangler deploy` creates `keys-vault` if it's missing.
3. **Access:** add the hostname to an Access application (as above). Copy its AUD tag and the team domain (`<team>.cloudflareaccess.com`).
4. **Vars:** set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `deploy.local.json`. Not secrets: the Worker checks every token's signature against Access's public keys.
5. **Create-only writes on real R2** (proven on the live account; results in `.claude/race/`). To rerun:

| Step                                   | Command                                             |
| -------------------------------------- | --------------------------------------------------- |
| Throwaway bucket                       | `npx wrangler r2 bucket create keys-race-test`      |
| Point a copy of the config at it, then | `npx wrangler dev --remote`                         |
| Race                                   | `node ~/Work/personal/keys-spikes/scripts/race.mjs` |
| Clean up                               | `npx wrangler r2 bucket delete keys-race-test`      |

- The race should end with exactly one winner per round.
