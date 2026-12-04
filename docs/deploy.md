# Deploying Keys

Touches the real Cloudflare account: Jatin runs it or says yes first.

## What's live

| Piece                     | Value                                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| Worker                    | `keys` on `keys.jatinkumar.dev` (custom domain, from `routes` in `wrangler.jsonc`)                        |
| R2 bucket                 | `keys-vault`                                                                                              |
| Access                    | the studio's shared application (team `niduslabs.cloudflareaccess.com`), `ACCESS_AUD` in `wrangler.jsonc` |
| workers.dev, preview URLs | off: both would skip Access, and passkeys only work on `keys.jatinkumar.dev`                              |
| Cost                      | R2 free allowance plus the Workers Paid plan the account has. A personal vault uses well under 1%         |

## Access settings

- **`keys.jatinkumar.dev` is on the shared Access application** (Zero Trust › Access › Applications). Any service token on that app gets full access.
  - Whole hostname, path empty, so `/api` is covered too.
  - Policy: your own email only, with a login you trust (GitHub or one-time PIN).
  - Session: 24 hours or less.

## Each release

```sh
pnpm check
pnpm build
npx wrangler deploy
```

## First real use

| #   | Where                  | Do                                                                                                                                                                                                                                                           |
| --- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Mac (Safari or Helium) | Open `https://keys.jatinkumar.dev`, sign in through Access, create the vault. The passkey is asked for twice                                                                                                                                                 |
| 2   | Mac                    | Print the recovery key. Type back the two groups it asks for                                                                                                                                                                                                 |
| 3   | iPhone                 | Open the site and unlock. The passkey syncs through iCloud Keychain                                                                                                                                                                                          |
| 4   | Mac, Import page       | Import `~/Work/personal/niduslabs/creds/`. Keep the originals until everything is checked                                                                                                                                                                    |
| 5   | Mac, Settings          | Download an encrypted backup. Keep it off the Mac                                                                                                                                                                                                            |
| 6   | Terminal               | `gh release download cli-latest -R jatindotdev/keys -p install.sh -O - \| sh` installs `keys` (needs `gh` signed in as jatindotdev and `node`; no build tools). Then `keys login` (needs the recovery key and the studio service token). `keys update` later |

- Passkeys made on localhost don't work on the real domain, and the other way round.

## Setting up from scratch

Only for a new account or a rebuild. All done for the live setup.

1. **Account:** set `account_id` in `wrangler.jsonc` to the account with the `jatinkumar.dev` zone (`npx wrangler whoami` lists them).
2. **Bucket:** `npx wrangler r2 bucket create keys-vault`
3. **Access:** add the hostname to an Access application (as above). Copy its AUD tag and the team domain (`<team>.cloudflareaccess.com`).
4. **Vars:** set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.jsonc`. Not secrets: the Worker checks every token's signature against Access's public keys.
5. **Create-only writes on real R2** (proven on the live account; results in `.claude/race/`). To rerun:

| Step                                   | Command                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| Throwaway bucket                       | `npx wrangler r2 bucket create keys-race-test`                                            |
| Point a copy of the config at it, then | `npx wrangler dev --remote`                                                               |
| Race                                   | `node ~/Work/personal/keys-spikes/scripts/race.mjs` (expect exactly one winner per round) |
| Clean up                               | `npx wrangler r2 bucket delete keys-race-test`                                            |
