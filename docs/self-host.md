# Self-hosting Keys

From nothing to an unlocked vault on your own Cloudflare account. About 15 minutes.

Examples use `keys.example.com`. Use your own hostname.

Dashboard menus move now and then. If a name below doesn't match, the dashboard's search (top of the sidebar) finds the page by name.

## What you need

- **A Cloudflare account with a domain on it** (the domain's DNS is on Cloudflare).
- **R2 turned on.** Dashboard › R2 Object Storage. If it isn't on yet, Cloudflare asks you to enable it, which needs a payment method. A vault stays far inside the free allowance (10 GB).
- **Cloudflare Zero Trust** for Access. The Free plan covers up to 50 users.
- **A browser whose passkeys support PRF:** macOS 15 or later, or Chrome 132 or later.
- **For the CLI:** a Mac, Node, and `curl`.

## 1. Deploy

1. Click **Deploy to Cloudflare** in the [README](../README.md).
2. Sign in to Cloudflare and connect GitHub (or GitLab) when asked.
3. On the setup page:
   - **Git repository:** the name of your copy of Keys. Cloudflare creates it in your account.
   - **Worker name:** `keys` is fine.
   - **Build and deploy commands:** leave what's filled in (`npx cf build` and `npx cf deploy --prebuilt`).
4. Click **Create and deploy**. Wait for the build to finish.

What you have now:

- A Worker with no address yet. `workers.dev` and preview URLs are off on purpose: they would skip Access.
- An R2 bucket for the vault, `keys-vault`. The first build creates it.
- Your copy of the repo, connected to Workers Builds, so a push to its main branch deploys.

## 2. Custom domain

1. Dashboard › **Workers & Pages** › your Worker › **Settings** › **Domains & Routes** › **Add** › **Custom domain**.
2. Type `keys.example.com`. Click **Add domain**.
   - Cloudflare makes the DNS record and the certificate. It can take a few minutes.
3. Open `https://keys.example.com`. It should say `{"error":"unauthorized"}`.
   - That's right: Keys refuses every request until Access is set up.

## 3. Access application and policy

Access decides who reaches Keys at all. Keys checks Access's signed token on every request, so the page, the app files and `/api` are all covered.

1. Dashboard › **Zero Trust**. The first time, pick a team name and the Free plan.
2. **Access controls** › **Applications** › **Add an application** › **Self-hosted** (older dashboards: **Access** › **Applications**).
3. **Basic information:**
   - **Application name:** `Keys`.
   - **Session duration:** 24 hours or less.
4. **Public hostname:** subdomain `keys`, domain `example.com`.
   - Leave **Path** empty. Then Access covers the whole hostname, `/api` included.
   - Don't add a second hostname for `/api`; it's already covered.
5. **Policy** for you. **Add a policy** (or **Create new policy**):
   - **Policy name:** `Me`.
   - **Action:** Allow.
   - **Include:** Emails, your own email only.
6. **Login methods:** one you trust, such as GitHub or One-time PIN.
7. Save the application.

Check: open `https://keys.example.com` in a private window. Cloudflare's sign-in page should come first.

## 4. Copy the team domain and the AUD into the Worker

Keys needs both to check Access's token. They aren't secrets: Keys checks each token's signature against Access's public keys.

1. **Team domain:** Zero Trust › **Settings** › **Team name and domain**. It looks like `yourteam.cloudflareaccess.com`.
2. **AUD:** Zero Trust › **Access controls** › **Applications** › `Keys` › **Configure** › **Basic information** (or **Overview**): **Application Audience (AUD) Tag**, a long hex string.
3. Dashboard › **Workers & Pages** › your Worker › **Settings** › **Variables and Secrets** › **Add**:
   - **Type:** Text. **Variable name:** `ACCESS_TEAM_DOMAIN`. **Value:** `yourteam.cloudflareaccess.com`, no `https://`.
   - **Add** again. **Type:** Text. **Variable name:** `ACCESS_AUD`. **Value:** the AUD tag.
4. Click **Deploy**.

Later deploys keep both values (`keep_bindings` under `unsafe` in `cloudflare.config.ts`). They also keep the custom domain, since the config has no `domains`.

## 5. First open

On your main computer, in a browser from the list above:

1. Open `https://keys.example.com` and sign in through Access.
2. **Name for this passkey:** keep the suggested name or type one.
3. **Create vault.** Your passkey is asked for twice: once to make it, once to unlock.
   - The passkey belongs to `keys.example.com`. It won't work on any other hostname, so pick the hostname you'll keep.
4. **Save your recovery key.** Print it, download it or copy it, and keep it offline.
   - It opens the vault if every passkey is lost. Keys shows it only now.
   - Tick **I saved my recovery key**.
   - If Keys says your recovery key isn't ready, the vault works anyway. Create the key in **Settings** › **Recovery key**.
5. **Check your recovery key:** type the groups it asks for.
6. You're in. On another device, open the same address: a synced passkey (iCloud Keychain, Google Password Manager) unlocks it, or add one in **Settings**.

## 6. The CLI (macOS)

The CLI reaches Keys with an Access service token, since it can't sign in through a browser.

### Make a service token

1. Zero Trust › **Access controls** › **Service credentials** › **Service Tokens** › **Create Service Token** (older dashboards: **Access** › **Service auth**).
2. **Name:** `Keys CLI`. **Duration:** your choice; a year is fine.
3. Copy the **Client ID** and **Client Secret** now. The secret is shown only once.

### Let the token in

1. Zero Trust › **Access controls** › **Applications** › `Keys` › **Configure** › **Policies** › **Add a policy**.
2. **Policy name:** `CLI`.
3. **Action:** Service Auth.
4. **Include:** Service Token, `Keys CLI`.
5. Save.

### Install and log in

```sh
curl -fsSL https://github.com/jatindotdev/keys/releases/download/cli-latest/install.sh | sh
keys login --url https://keys.example.com
```

- The installer puts `keys` in `~/.local/bin`. Add that to your `PATH` if it says so.
- `keys login` asks for:
  - **Access service token client id** and **Client secret**: the token from above;
  - **Recovery key**: the one you saved, to open the vault once;
  - Touch ID: to make this Mac's unlock key in the Secure Enclave.
- The Mac shows up in **Settings** as `CLI on <your Mac>`. Remove it there to cut it off.
- Try it: `keys ls`.
- The installer checks every file against the release's checksums. Details: [security-model.md](security-model.md#installing-the-cli).

### Build the CLI from source

Instead of the installer, if you'd rather run what you built.

- **Needs:** a Mac with Xcode's command-line tools (`xcode-select --install`), Node 24 or later, and pnpm (`corepack enable` sets up the version in `package.json`).
- **Build:**

```sh
git clone https://github.com/jatindotdev/keys.git
cd keys
pnpm install
pnpm build:cli
```

- **What you get,** in `cli/dist/`:
  - `keys.mjs`: the CLI, one Node file;
  - `Keys.app`: the Secure Enclave helper, ad-hoc signed. It must stay next to `keys.mjs`.
- **Put it on your PATH** with a small launcher (use your clone's full path):

```sh
mkdir -p ~/.local/bin
printf '#!/bin/sh\nexec node "%s/cli/dist/keys.mjs" "$@"\n' "$PWD" > ~/.local/bin/keys
chmod 755 ~/.local/bin/keys
```

- Then `keys login --url https://keys.example.com` as above.
- `keys --version` says it's a repo build. It doesn't check for updates or update itself.
- **Updating:**

```sh
git pull
pnpm install
pnpm build:cli
keys lock   # so the next command unlocks with the new build
```

## Updating

- **CLI:** `keys update`. Built from source: see [Build the CLI from source](#build-the-cli-from-source).
- **Web app:** pull the new release into your copy of the repo and push. Workers Builds deploys it.

```sh
git remote add upstream https://github.com/jatindotdev/keys.git   # once
git pull upstream main
git push
```

- The custom domain and the Access variables stay as they are.
- **Update the web app before the CLI** when both changed. A CLI that would save a newer vault format than your app reads stops with "Your Keys app is older than this CLI. Redeploy it first." Reading still works.
- Open Keys afterwards. It offers to reload into the new version.

## When something's wrong

- **"Your newest copy is damaged":** open the older copy it offers, check it, then **Make it the newest**. What happens and why: [A damaged newest copy](security-model.md#a-damaged-newest-copy).
- **"The server has an older vault" or "Your newest copy changed":** expected after you restore a backup into the bucket. If you didn't, someone else can write to it: check who has your Cloudflare account and R2 credentials before you go on. The CLI's answer is `keys accept`.
- **`{"error":"unauthorized"}` after signing in:** `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is missing or wrong. Check both in the Worker's **Variables and Secrets**, with no `https://` in the team domain.
- **No Cloudflare sign-in page:** the Access application doesn't cover the hostname. Check its public hostname, with the path empty.
- **The passkey isn't offered or fails:** the browser lacks PRF support, or the passkey was made on another hostname.
- **`keys login` says Access refused it:** the service token isn't in a Service Auth policy on the application, or it has expired.
