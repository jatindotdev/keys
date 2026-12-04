# Deploying Keys

Everything here touches the real Cloudflare account, so Jatin runs it or says yes first. Keys needs one R2 bucket, one Worker on `keys.jatinkumar.dev`, and one Cloudflare Access application covering the whole hostname. Cost: R2's free allowance (10 GB, 1M writes, 10M reads a month) and the Workers Paid plan the account already has; a personal vault uses well under 1% of either.

## Once

1. **Account.** In `wrangler.jsonc`, set `account_id` to the account that holds the `jatinkumar.dev` zone (`npx wrangler whoami` lists them).
2. **Bucket.** `npx wrangler r2 bucket create keys-vault`
3. **Access application** (dashboard: Zero Trust › Access › Applications › Add › Self-hosted):
   - Domain `keys.jatinkumar.dev`, path empty (the whole hostname, including `/api`).
   - Policy: Allow, include your own email only. A login method you trust (GitHub or a one-time PIN).
   - Session length: 24 hours or less.
   - Copy the **Application Audience (AUD) tag**, and the team domain (`<team>.cloudflareaccess.com`).
4. **Vars.** In `wrangler.jsonc`, set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. They aren't secrets: they identify the application, and the Worker checks every token's signature against Access's public keys.
5. **Check create-only writes on real R2** (the spike proved them only on the local emulator). With a throwaway bucket: `npx wrangler r2 bucket create keys-race-test`, point a copy of the config at it, run `npx wrangler dev --remote`, then `node ~/Work/personal/keys-spikes/scripts/race.mjs` against it. Expect exactly one winner per round. Delete the bucket afterwards: `npx wrangler r2 bucket delete keys-race-test`.

## Each release

```sh
pnpm check
pnpm build
npx wrangler deploy
```

The custom domain is created on the first deploy (`routes` in `wrangler.jsonc`). `workers_dev` and preview URLs stay off, since both would skip Access, and passkeys only work on `keys.jatinkumar.dev` anyway.

## First real use

1. Open `https://keys.jatinkumar.dev`, sign in through Access, and create the vault on your Mac (Safari or Helium). You'll be asked for the passkey twice.
2. Print the recovery key. Type back the two groups it asks for.
3. On your iPhone, open the site and unlock: the passkey syncs through iCloud Keychain.
4. Import `~/Work/personal/niduslabs/creds/` from the Import page. Keep the originals until you've checked everything is there.
5. Download an encrypted backup from Settings and keep it off the Mac.

Passkeys made on localhost don't work on the real domain, and the other way round.
