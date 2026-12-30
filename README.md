<div align="center">

  <img src="docs/icon.png" width="128" alt="Keys app icon" />

  <h1>Keys: Credential vault for developers</h1>

  <p><b>A vault that knows what a .p8 is.</b></p>

  <p>
    Drop in a .p8, a keystore or a .env file. Keys knows what it is, when it expires and which env var it goes in.<br/>
    End-to-end encrypted, on your own Cloudflare account.
  </p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-AC5327" alt="License: MIT" /></a>
</p>

<a href="https://deploy.workers.cloudflare.com/?url=https://github.com/jatindotdev/keys"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" /></a>

  <p>
    <a href="#self-host-in-3-steps"><b>Self-host</b></a>
    &nbsp;·&nbsp;
    <a href="#cli"><b>CLI</b></a>
    &nbsp;·&nbsp;
    <a href="#security-model"><b>Security</b></a>
    &nbsp;·&nbsp;
    <a href="#faq"><b>FAQ</b></a>
  </p>

  <a href="docs/screenshots/keystore-light.png">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/keystore-dark.png">
      <img src="docs/screenshots/keystore-light.png" alt="Keys with the Tidepool upload keystore open: the sidebar with Expiring soon at 3 and the Tidepool, Lantern and Infra tags, a list of 13 demo credentials, and the keystore with its upload.jks file, hidden store and key passwords, and Expires Dec 24, 2026, read from the certificate.">
    </picture>
  </a>

  <p><sub>A demo vault. Click to see it full size.</sub></p>

</div>

---

> Keys is a personal project, shared as is. Use it at your own risk. No support is promised.

## What it understands

- **Kinds:** 24 of them, from API tokens, logins and license keys to Apple `.p8` keys, Android keystores, SSH and GPG keys, TLS certificates and service accounts. Each gets the right fields.
- **Providers:** 198, from Stripe and Cloudflare to Razorpay and OpenRouter. Keys knows their usual env var names and where to rotate most keys. A client ID and secret import as one credential.
- **Expiry:** read from certificates, keystores, SSH certificates, GPG keys and JWTs. Expiring soon lists what runs out in the next 30 days by default, and certificates 60 days ahead.
- **Env names:** each value knows its variable. Copy a `.env` for a tag and environment, or run a command with them set.
- **Import:** drop files or a folder. Keys works out what each one is, in your browser.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/import-dark.png">
    <img src="docs/screenshots/import-light.png" width="49%" alt="Import with two files dropped: harbor.env, read as a .env file with 4 variables, and AuthKey_4MDEMO2468.p8, read as an Apple key with its key ID taken from the file name, asking what the key is for.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/palette-dark.png">
    <img src="docs/screenshots/palette-light.png" width="49%" alt="The command palette over the vault, searching stripe: Stripe secret key and Stripe webhook secret, both Production in Lantern, with a copy button on the first.">
  </picture>
</p>
<p align="center"><sub>Import reads what each file is. ⌘K finds anything.</sub></p>

<p align="center">
  <img src="docs/screenshots/import.gif" width="100%" alt="A folder named Harbor is dropped on the Import page. Keys reads three files: an Apple key, a TLS certificate that expires Feb 3, 2027, and a .env file with 4 variables, all set to a new Harbor tag. The Apple key is marked as an App Store Connect key and all three are imported. The Harbor tag then lists them, and the certificate opens with its expiry read from the file.">
</p>
<p align="center"><sub>Drop a folder. Keys sorts it, tags it and reads the expiry.</sub></p>

Credentials from known providers show the provider’s logo, with the kind as a badge. The logos ship with the app, and all marks belong to their owners. For other websites, your Worker fetches the site’s own icon and caches it; no icon service is involved.

## Security model

- Your browser encrypts everything with [age](https://age-encryption.org) before it leaves. R2 only ever holds ciphertext. The one thing your Worker learns is the host of a website whose icon it fetches.
- Unlock with a passkey, or with the recovery key you save when you set up. The Mac CLI unlocks with Touch ID through the Secure Enclave.
- Every save is a new object. Nothing is overwritten, so history and undo keep working and two saves at once can't lose data.
- Cloudflare Access sits in front, so nobody else reaches the app at all.
- No third-party requests. Fonts and icons are bundled, and the CSP allows only your own domain.
- You trust the code your Worker serves. Anyone who can change your Worker, your GitHub repo or your Cloudflare account could read your vault the next time you unlock.
- It can't protect you from a compromised browser or Mac while the vault is unlocked. Details: [docs/security-model.md](docs/security-model.md).

## Requirements

- A Cloudflare account with a domain.
- Cloudflare Zero Trust for Access (free for up to 50 users).
- A browser whose passkeys support PRF: macOS 15 or later, or Chrome 132 or later.
- The CLI needs macOS and Node.

## Self-host in 3 steps

1. **Deploy.** Click Deploy to Cloudflare. It copies the repo to your GitHub and creates the Worker and an R2 bucket.
2. **Put Access in front.** Give the Worker your domain and add a Cloudflare Access application for it. Then copy the team domain and the application's AUD into the Worker's settings. Without them the Worker refuses every request.
3. **Make your vault.** Open your domain, make a passkey and save your recovery key.

Step by step: [docs/self-host.md](docs/self-host.md).

## CLI

macOS only, for now. It never prints a value unless you ask for that field or run `keys env`. It needs an Access service token (see [docs/self-host.md](docs/self-host.md)).

```sh
curl -fsSL https://github.com/jatindotdev/keys/releases/download/cli-latest/install.sh | sh
keys login --url https://keys.example.com
```

```console
$ keys show stripe
Stripe secret key
  id           q8m2k4v1x9t0c7h3n5b6r2w4za
  kind         API key or token (token)
  tags         Lantern
  environment  production
  expiry       none
  notes        none
Fields
  value  Token  set    secret  STRIPE_SECRET_KEY (own)
  login  Login  empty
  host   Host   empty
Files
  none

$ keys env-name stripe value STRIPE_API_KEY
Stripe secret key's Token now goes in STRIPE_API_KEY.

$ keys run --tag Lantern --env production -- npm start
$ keys run Stripe -- stripe balance retrieve
```

`run` and `env` skip names that change how programs run, such as `PATH` or `NODE_OPTIONS`, and say so. `--allow-env <NAME>` includes one.

`keys import <folder>` reads files, folders and `.env` files the way the web's Import does. It shows the plan, names only, then asks.

What it does:

- **Read:** `show`, `ls`, `search`, `tags`, `get` (a field, `--file`, `--notes`), `verify`, `env` (a tag, one credential or all), `run`, `totp`.
- **Views:** `ls --expiring`, `--rotation`, `--conflicts`, `--deleted`, as the web's sidebar.
- **History:** `history` lists versions and what changed (names, no values). `revert` makes an old version the newest, and settles an edit made in two places.
- **Add:** `import <folder>` (above). `new <name> --kind <kind> --from <file>` fills one credential's fields from a file and attaches it, like Import. `set` saves one value from stdin.
- **Edit:** `rename`, `kind`, `unset`, `notes`, `expiry` (a date, `--clear`, `--read`), `environment`, `provider`, `rotate`, `env-name`, `tag`, `untag`.
- **Files:** `attach` (adds or replaces), `detach`, `file-rename`.
- **Delete:** `delete` moves to Recently deleted, `restore` brings it back.
- **Tags:** `tag-new`, `tag-edit` (icon, colour), `tag-rename`, `tag-delete`.
- **Other:** `gen` (every web generator option), `slots`, `backup` (the encrypted backup), `accept` (go on after you restored an older copy), `lock`, `status`, `config`, `login`, `logout`, `update`.

Secrets come only from stdin or files, never from arguments.

Inside Claude Code or Codex (or with `KEYS_AGENT=1`) it won't print secret values. It can still copy them, write them to a file or pass them to a command. That guards against mistakes, not a hostile agent: [its limits](docs/security-model.md#agent-mode-and-its-limits). Every command: `keys --help`.

## Updating

The CLI: `keys update`. It checks every file against the release's checksums first. To build it yourself: [docs/self-host.md](docs/self-host.md#build-the-cli-from-source). The web app: bring the new release into your copy of the repo, and Cloudflare deploys it (see [docs/self-host.md](docs/self-host.md)).

## Uninstalling

`keys logout` removes the CLI's files on this Mac. Remove its unlock slot in Settings, then delete `~/.local/share/keys-cli` and `~/.local/bin/keys`.

## FAQ

### Why Cloudflare Access?

The vault is encrypted either way, but Access keeps everyone else from even loading the page or the ciphertext. Built-in sign-in, with Access optional, comes next.

### What can Cloudflare see?

Encrypted files in R2, their sizes and when they change, and the requests your Worker serves. Also the website hosts Keys fetches icons for: when a credential has a website and no bundled logo, your Worker asks that site for its icon. Never a credential's name, a value or a file's contents. Access logs your email and IP when you sign in. R2's file names show how many unlock slots, files and vault versions exist.

You trust the code your Worker serves. Anyone who can change your Worker, your GitHub repo or your Cloudflare account could read your vault the next time you unlock.

### What if the newest copy of my vault is damaged?

Every save keeps the ones before it. Keys says the newest can't be opened and offers the newest one that does, read only, until you make it the newest. [How it works](docs/security-model.md#a-damaged-newest-copy).

### What if I lose my passkey?

Unlock with your recovery key, then add a new passkey in Settings. If you lose every passkey and the recovery key, the vault can't be opened. Nobody can reset it.

### What if setup couldn't make my recovery key?

Your vault still works with your passkey. Create a recovery key in Settings. [How it works](docs/security-model.md#a-vault-without-a-recovery-key).

### What if I lose my recovery key, or someone sees it?

Replace it in Settings. You need a passkey, and the old key stops working in Keys once you've typed the new one back. Someone with the old key and their own copy of the files can still open that copy. [How it works](docs/security-model.md#replacing-the-recovery-key).

## Security

Found a problem? Report it privately: [SECURITY.md](SECURITY.md).

## Support

None is promised. [Issues](https://github.com/jatindotdev/keys/issues) are welcome, and may not get an answer.

## License

MIT. A personal project by Jatin Kumar.
