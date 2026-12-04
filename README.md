# Keys

Jatin's personal vault for developer credentials: API keys, `.p8` and `.p12` files, keystores, service accounts, SSH and signing keys. It knows what each credential is, when it expires and which env var it goes in.

- A web app (installable PWA) on Cloudflare Workers and R2, plus a `keys` CLI for the Mac.
- **Not a product.** It's built for one person and one deployment. There's no support, no roadmap and no promise of stability. The code is public to read and learn from.

## Security model

- **End-to-end encrypted.** The vault is encrypted in the browser or the CLI with [age](https://age-encryption.org) before it leaves the device.
- **The Worker sees ciphertext only.** It stores encrypted objects in R2 and never gets a key.
- **Unlock with a passkey** (WebAuthn PRF) in the browser, or the **Mac's Secure Enclave** (Touch ID) in the CLI.
- **A recovery key** opens the vault when every passkey is lost. It's shown once and never stored.
- **Cloudflare Access** guards the whole site and API. That's a second wall, not the one that keeps the data safe.
- **Writes are create-only.** Each save adds a new vault version, so a bad write can't destroy the last good one.
- **No third-party requests,** and a strict CSP.

## Layout

- `src/`: the web app (React, Vite).
- `worker/`: the Cloudflare Worker (Hono): Access check, storage API, static assets.
- `cli/`: the `keys` CLI and its Secure Enclave helper (`cli/enclave/`).
- `shared/`: code both sides use.
- `docs/deploy.md`: how the live copy is deployed.

## Run it locally

Needs Node and pnpm.

```sh
pnpm install
cp .dev.vars.example .dev.vars   # skips the Access check on localhost
pnpm dev
```

- `pnpm check`: typecheck, lint, format check and tests.
- `pnpm build`: builds the app and the Worker.
- `pnpm build:cli`: builds the CLI (`cli/dist/keys.mjs`); the Enclave helper needs a Mac with Xcode.

To deploy your own copy, change `account_id`, the route and the Access values in `wrangler.jsonc`. `docs/deploy.md` has the steps.

## Reporting a security problem

See [SECURITY.md](SECURITY.md).
