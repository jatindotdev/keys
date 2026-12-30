# Security model

How Keys protects a vault, what each party can see, and what it can't protect against. File paths point at the code that does it.

## In one paragraph

Your browser (or the Mac CLI) encrypts everything with [age](https://age-encryption.org) before it's sent. Your Worker stores only ciphertext in R2, behind Cloudflare Access. The vault opens with a passkey, the CLI's Secure Enclave key, or the recovery key. The weak point: you trust the JavaScript your Worker serves.

## What's encrypted, and how

### The vault key

- One age X25519 identity per vault, made in the browser at setup (`generateIdentity` in `src/vault/age-ops.ts`).
- Everything is encrypted to its recipient:
  - the vault document, one JSON file per version (`vault/<n>.age`);
  - each attached file (`files/<id>.age`).
- The identity itself is never stored in the clear. Each way to unlock is a "slot": a small age file holding the identity, encrypted another way (`shared/objects.ts`).
- Why slots, and not the vault encrypted to each passkey: a passkey recipient needs the passkey for every write too. This way saving never asks for it.
- Why the recovery key has its own file: age doesn't let a passphrase share a file with any other recipient.

### Unlock slots

| Slot         | File                | How it's encrypted                                                                        | Code                                                                       |
| ------------ | ------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Passkey      | `keys/<slotId>.age` | age's `fido2prf` recipient (typage): a key derived from the passkey's WebAuthn PRF output | `src/vault/passkeys.ts`                                                    |
| Mac CLI      | `keys/<slotId>.age` | age's `p256tag` recipient: a P-256 key inside this Mac's Secure Enclave                   | `cli/enclave.ts`, `cli/enclave/keys-enclave.swift`                         |
| Recovery key | `keys/recovery.age` | age's scrypt passphrase mode, work factor 2^18                                            | `src/vault/recovery.ts`, `RECOVERY_SCRYPT_LOG_N` in `src/vault/age-ops.ts` |

- **Passkeys:** the PRF output never leaves the browser. A passkey belongs to the hostname that made it (`rpIdFor` in `src/vault/passkeys.ts`), so it works only on your Keys' own domain.
  - A synced passkey (iCloud Keychain, Google Password Manager) carries its PRF secret with it. Whoever gets into that Apple or Google account can open the passkey's slot.
- **Secure Enclave:** the private key can't leave the chip. It's created with `.userPresence` and `WhenUnlockedThisDeviceOnly`, so every use asks for Touch ID or the Mac's password. The CLI keeps only the key's encrypted handle, in `enclave.key`.
- **Recovery key:** 28 characters from a 32-letter alphabet, 140 random bits (`generateRecoveryKey`). Shown once: at setup, or when you create or replace it in Settings. With the bucket's files and this key, the plain `age` tool opens everything, without Keys.

### What stays in memory only

- The unlocked identity and the decrypted vault live in the page's memory (`Session` in `src/vault/session.ts`). The crypto worker gets the identity with each call and keeps nothing (`src/vault/crypto.ts`).
- When Keys asks a question before it opens (a damaged newest copy, or a server that went back), the identity stays in memory while it waits, and so does the older copy it offers, already decrypted. Both are forgotten when you say no or lock, or after 5 minutes (`QUESTION_TIMEOUT_MS`). Each press that tries more copies starts the 5 minutes again.
- No copy of the vault is kept on the device, encrypted or not. Loading and unlocking need the server, and vault files are sent with `no-store`.
- The browser's IndexedDB keeps only two things, neither secret (`src/vault/storage.ts`): passkey hints (credential ids), and the newest vault copy this browser has seen (its number and the SHA-256 of its encrypted bytes).
- The web app locks after 15 minutes without input by default (`autoLockMinutes`, `src/core/model.ts`).

## Who can see what

### Your Worker and R2

- Ciphertext only, with one exception: the website hosts it fetches icons for (see "Website icons" under Safeguards). The Worker lists, reads and creates age files. It never decrypts (`worker/app.ts`).
- Through the Worker, objects are created, never overwritten, except `keys/recovery.age` when you [replace the recovery key](#replacing-the-recovery-key). R2 refuses a second write to the same name (`If-None-Match: *`), so two devices saving at once can't lose data.
- Vault versions follow each other: the Worker creates `vault/<n>.age` only when `vault/<n-1>.age` exists (version 1 needs none).
- Only unlock slots, and a new recovery key's file that isn't in use yet, can be deleted through the Worker (`isDeletableKey` in `shared/objects.ts`), and only by a person signed in through Access. A service token gets `403 person-only`. `keys/recovery.age`, vault versions and files can't be deleted by anyone.
- Only a signed-in person can add or replace a recovery key's file. A service token can't. Adding works only while there is none: setup does it, or **Settings** when [setup couldn't](#a-vault-without-a-recovery-key). The Worker refuses a file that isn't encrypted to a passphrase, but can't tell whether anyone has the key.
- These are Worker rules, not R2 rules. Cloudflare, or anyone with your R2 credentials or dashboard, can overwrite, delete or replay any object. See "What Keys doesn't protect against".

### Cloudflare

Cloudflare runs the Worker and stores the bucket, so it can see:

- **Object names.** They show how many vault versions, files and unlock slots exist, and when the recovery key was last replaced (for 7 days). Names never include a credential's name.
- **Object sizes and times.** Roughly how big the vault and each file are, and when each was saved.
- **Slot types.** A slot file's age header shows whether it's a passkey or a CLI slot (`src/vault/slots.ts`).
- **Website hosts, for icons.** For a credential with a website and no bundled logo, the Worker fetches the site's icon, so Cloudflare sees that host and caches the icon under it (see "Website icons" under Safeguards).
- **Requests, as they pass through.** Keys keeps no log of them: the Worker's invocation logs and traces are off (`observability` in `cloudflare.config.ts`), and only its own errors and warnings are logged. Cloudflare's own zone analytics are outside the app's control.

Apart from those website hosts, it never sees a credential's name, value, notes or a file's contents.

### Cloudflare Access

- Access decides who reaches the app at all. The Worker checks Access's signed token on every request, pages and app files included (`worker/access.ts`, `runWorkerFirst` in `cloudflare.config.ts`): an RS256 signature from your team, this application, and an expiry that hasn't passed.
- Access logs each sign-in: your email, IP address and the time.
- A service token (the CLI's) can read objects, and create all but the recovery key's. It can't delete or replace any.
- Access is a gate, not encryption. Someone who gets past it sees only ciphertext, but can:
  - add a junk next vault version. Keys then says the newest copy can't be opened and offers an older one, read only, until you make that one the newest (see [A damaged newest copy](#a-damaged-newest-copy)). Meanwhile nothing saves, and the CLI stops. They can't jump to the last version number, so it's one version at a time, but they can repeat it until you remove their access. After more than 20 in a row, unlocking takes one press for every 20 more copies Keys has to try;
  - delete unlock slots, if they signed in as a person, which locks those devices out. A service token can't;
  - put a recovery key's file that nobody can open in place of yours, if they signed in as a person. The Worker can't check a passkey or open the file. Together with deleting every slot, that would lock you out of the app. The Worker keeps the replaced file for 7 days where they can't reach it, so [you can put it back](#the-replaced-recovery-key). After that, only a backup helps. A service token can't do this;
  - upload files until storage costs money (no quota).

## The trust line

**Whoever can change the JavaScript your Worker serves can read your vault the next time you unlock.**

- That includes anyone who can push to the repo your Worker deploys from, change your Cloudflare account, or change a dependency before you build.
- The strict CSP (`worker/app.ts`) stops other origins' scripts and outside connections, but it can't stop your own Worker from serving bad code.
- The same is true for the CLI: whoever can change the release you install from can read the vault on your next unlock. See "Installing the CLI" below.

## What Keys doesn't protect against

- **A compromised device.** Malware on your Mac or phone while the vault is unlocked can read it, the clipboard included.
- **Malicious browser extensions.** One that can read your Keys page can read the vault while it's unlocked.
- **A malicious deploy.** See the trust line above. Keys doesn't check that the Worker serves the code from this repo.
- **Someone else's Access policy.** If your Access application lets other people in, they get past the gate.
- **Removed devices that kept a copy.** Removing a slot deletes its file, but the vault key stays the same. Keys can't change the vault key yet. A device that saved the key or a slot file before it was removed can still:
  - decrypt old and new versions;
  - write new versions that every device accepts as genuine;
  - reach your Worker with its Access service token until you revoke the token in Cloudflare Access.
- **Removed passkeys.** Removing a passkey doesn't revoke it. It still opens any copy of its slot file, such as one in a downloaded backup.
- **A leaked recovery key and a copy of the files.** Replace the key and the old one no longer opens Keys. But the vault key stays the same, so:
  - someone with the old key and their own copy of the files, such as a backup, can open that copy for good;
  - someone who got the vault key out of that copy can also read later versions, if they can still reach the bucket or get past Access;
  - for 7 days, someone with the old key and access to the bucket itself can use [the replaced file](#the-replaced-recovery-key). That is the price of being able to put it back.
- **Rollback and fork by whoever controls storage.** Cloudflare or anyone with your R2 credentials can serve an old version under a new number, hide newer versions, or show two devices different histories. The vault doesn't carry its own version or the previous version's hash yet, so Keys catches only part of this. The same goes for swapping one attached file for another.
  - **What it catches:** each device remembers the newest copy it has seen. When the server offers a lower number, or other bytes under the same number, Keys says so and asks before it opens (`src/vault/seen.ts`). Before each save it also checks that the server's newest copy is the one your change was made on, and re-applies the change when it isn't. The check and the save are two requests, so a change on the server in the moment between them isn't caught. A backup you restored yourself looks the same, so you can go on.
  - **What it doesn't:** an old copy under a new, higher number. A device's first visit, cleared browser data, or `keys login` after `keys logout`, since nothing is remembered then. A vault that's gone altogether, which looks like a first setup.
- **Files you save in plain text.** An attached file downloaded from the web app, and the recovery key `.txt`, land in your Downloads folder unencrypted. Move or delete them.

## Recovery

- **Lost a device:** unlock on another one, then remove its passkey or CLI slot in **Settings**.
- **Lost every passkey:** unlock with the recovery key, then add a new passkey in **Settings**.
- **No recovery key yet:** [create one](#a-vault-without-a-recovery-key) while a passkey still works.
- **Lost or leaked recovery key:** [replace it](#replacing-the-recovery-key) while a passkey still works.
- **Lost every passkey and the recovery key:** the vault can't be opened. Nobody can reset it, Cloudflare and the author included.

### A vault without a recovery key

Setup stores the passkey's file, then the vault, then the recovery key's file. It tries each one a few times. If the last one still fails, your vault is open and works, and Keys says the recovery key isn't ready. Until you have one, losing every passkey means losing the vault.

**Settings** › **Recovery key** › **Create** makes one:

1. It asks for a passkey and shows the new key once. Nothing is stored yet.
2. You type the whole key back. Keys makes the file, and checks that what you typed opens it and gives the vault key.
3. The Worker stores it as `keys/recovery.age`, in one write that it refuses if there is one already.
4. Keys reads the file back, opens it with what you typed, and only then says the key works.

- **Create shows only when there really is none:** the server's list came back without the file, and asking for the file itself said it doesn't exist. When Keys can't tell, it offers **Check again**.
- **Two devices at once:** one wins. The other says so.
- **If setup's file did arrive but Keys never heard back,** nobody was shown that key. **Settings** says Keys can't tell if it was ever shown, and you can replace it.
- **If a new key was waiting to replace a file that is now gone,** that key still opens Keys, and **Settings** says so. Creating another one ends it.
- **Backups from before you created the key** don't hold its file, so it can't open them.

### Replacing the recovery key

**Settings** › **Recovery key** › **Replace**. It needs a passkey, asked for again although Keys is open. The web app asks; the Worker can't check it.

1. Keys shows the new key once. Nothing is stored yet, so leaving here changes nothing.
2. You type the whole key back.
3. Keys stores the new file as `recovery/<id>.age`, fetches it back, opens it with what you typed, and checks that it holds the vault key (`putInPlace` in `src/vault/session.ts`).
4. Only then does the Worker put it in place as `keys/recovery.age`, in one write (`PUT /api/recovery`). From that moment the old key no longer opens Keys.
5. Keys reads `keys/recovery.age` once more and says which key works from that, not from the Worker's answer (`whichWorks`). It does the same after **Finish** and **Undo**.

- **There is always a working key.** If it stops between 3 and 4, both keys open the vault, in the web app and in `keys login`. **Settings** says so and offers **Finish** (type the new key) and **Undo** (keep the old one).
- **When Keys can't read the file afterwards,** it says so. Keep both keys, and press **Check again** in **Settings** once you're online.
- **When Keys locks part way,** it says at the next unlock which key works.
- **Undo can come too late,** when the new key took its place a moment before. Keys then says to keep the new key.
- **Two devices at once:** one wins. The other says so, and its new key is not kept.
- **Typing or pasting the key:** any kind of dash or space is ignored, here, on the lock screen and in `keys login`.
- **Not while Keys is read only.**
- **An app or lock screen left open from an older version of Keys** may take the old key until it is reloaded.

### The replaced recovery key

The Worker keeps the replaced file for 7 days as `retired/<time>-<start of its SHA-256>.age`, in case someone with your signed-in session replaced it. The app, the CLI and backups can't see it. It's deleted the first time Keys is used after the 7 days, not on the day itself.

**If the old key was stolen,** delete that file now:

1. In the Cloudflare dashboard, open **R2 Object Storage** › `keys-vault` (or your bucket's name) › `retired`.
2. Delete the file with the time you replaced the key. Times are in UTC. If others end with the same characters, delete them too: they are the same file.

**If you didn't replace the key,** put the file back. First keep the other person out: end their session in Cloudflare Access.

1. Find the file's name in `retired`, as above. If there are several, the oldest is the one you had first.
2. Put it back under its old name:

   ```sh
   npx wrangler r2 object get "keys-vault/retired/<name>.age" --file recovery.age --remote
   npx wrangler r2 object put keys-vault/keys/recovery.age --file recovery.age --remote
   ```

3. Unlock with your recovery key. In **Settings**, remove passkeys you don't know.

### A damaged newest copy

Every save is a new copy of the vault, and older ones are kept. When the newest doesn't decrypt or doesn't hold a vault:

- **What counts as damage** is a fixed list of failures (`DamagedFileError` in `src/vault/age-ops.ts`, and a document that isn't a vault), found twice, the second time in bytes fetched again. Anything else, such as no memory left, is an ordinary error you can retry.
- **Unlocking says so,** with its number and date, and offers the newest older copy that opens. Keys tries 20 copies at a time (`MAX_LOOK_BACK` in `src/vault/session.ts`). When none of them opens, it says how many older ones are left and tries the next 20 when you ask. It never opens one without asking.
- **The older copy is read only.** You can read, copy and export. Nothing can be changed.
- **Make it the newest** saves it as a new copy on top, after asking. Changes saved after it are lost. The damaged copy stays stored.
  - Keys reads the damaged copy once more first. If it opens after all, nothing is saved and you get that copy.
  - It isn't offered while copies newer than the open one are still untried.
  - A passkey or Mac added after that copy still unlocks, but the vault no longer lists it. **Settings** and `keys slots` show it as unknown once it is 5 minutes old, and you can remove it in **Settings**.
- **While Keys is open,** what's on screen stays and turns read only. What you typed in an open editor stays too, and can be saved after **Make it the newest**.
- **The CLI never opens an older copy.** It stops with exit code 4 and points to the web app.
- No connection, a refused sign-in, no memory left, a wrong recovery key, or a vault saved by a newer version of Keys isn't damage. Those keep their own messages.

### Backups

- **Settings** › **Export** downloads an encrypted backup, and so does `keys backup`. It's a tar of the bucket's age files (`exportBackup` in `src/vault/session.ts`), so it opens with the recovery key and the `age` tool.
- **It opens with the recovery key from the day you made it.** Backups from before you replaced the key still need the old one, so make a new backup after replacing it.
- **Made while a replacement is unfinished,** it holds both files: the old key opens `keys/recovery.age`, and the new one opens `recovery/<id>.age`. Restored, it works the same way, and **Settings** offers to finish or undo.
- **Without Keys,** in a terminal, after unpacking the tar:

  ```sh
  age -d -o id.txt keys/recovery.age     # asks for the recovery key, exactly as printed: capitals with dashes
  age -d -i id.txt vault/<n>.age         # the highest n is the current vault; try a lower one if it's damaged
  ```

  `id.txt` opens everything, so delete it when you're done.

- **After you restore a backup into the bucket,** each device says the server went back to an older copy. Go on in the web app, and run `keys accept` on each Mac. If the backup is from before you replaced the recovery key, the old key works again and the new one doesn't: replace it again.

## The CLI

- **Unlocking:** one Touch ID prompt opens this Mac's slot (`cli/client.ts`). A background agent then holds the vault key in memory and answers on a socket (`cli/agent.ts`).
  - How long it stays unlocked is set per Mac with `keys config` (`cli/lock.ts`). It always locks on `keys lock`, after `keys update`, when a lock setting changes, and on a restart.
  - **Removing this Mac's slot** in Settings locks a running agent too, within about an hour (`cli/slot-check.ts`). It locks only when the server says the slot is gone. Offline, or when the server or Access gives any other error, it stays unlocked and asks again every 5 minutes. So a stolen Mac kept offline doesn't lock this way.
  - **Day mode (the default):** unlocked until the day ends, 12:00 am (midnight) unless set with `keys config day-end`. An unlock less than an hour before then lasts until the next one.
    - The vault key stays in memory until then, even when the CLI is idle. Any process running as you can use it until the day ends.
    - It goes by the wall clock in the current time zone. A Mac that sleeps past the day end locks on wake, before it answers anything.
    - It ignores the vault's auto-lock setting. The web app's auto-lock is unchanged.
    - It doesn't lock when the screen locks. Run `keys lock` when you step away, or switch to idle mode.
  - **Manual mode** (`keys config lock manual`): no time locks it, not even sleep or the vault's auto-lock. The vault key can stay in memory for weeks, day and night, and any process running as you can use it. It's never written to disk.
  - **Idle mode** (`keys config lock idle`): locks 10 minutes after the last request, or on the vault's own auto-lock. Each request restarts the 10 minutes, with no maximum.
  - The socket is `0600` in a `0700` folder (`cli/files.ts`, `cli/paths.ts`). Any process running as you can use it while it's unlocked.
- **Local files** (`~/Library/Application Support/Keys/`, all `0600`):
  - `access.json` holds the Access service token in plain text. Anyone who can read it, including from a backup, can reach your Worker. They see only ciphertext, but can add junk versions and fill storage. Removing the Mac's slot doesn't revoke the token; revoke it in Cloudflare Access.
    - The CLI marks the file so Time Machine, and backup tools that honour the same attribute, skip it (`cli/backup-exclusion.ts`). Other tools may still copy it, and backups made before the mark keep their copy.
  - `enclave.key` is the Secure Enclave key's handle, useless on any other Mac.
  - `seen.json` holds the server's address, the newest vault copy this Mac has seen and the SHA-256 of its encrypted bytes. No secrets (`cli/seen.ts`).
  - No copy of the vault is kept here. The CLI reads it from the server every time.
- **When the server went back** to an older copy, or changed one, every command that reads the vault stops with exit code 4. `keys accept` takes what the server has now, after a yes in a terminal. It has no flag to skip the question, and agents are refused (`cli/accept.ts`).
- **Values:** `show`, `ls`, `search` and `tags` never print a value or notes. Only `get` with an explicit field, `env` and `run` do (`cli/vault-ops.ts`).
- **`env` and `run` skip risky names:** variables that change how programs load or run, such as `PATH`, `NODE_OPTIONS`, `DYLD_*`, `LD_*`, `BASH_ENV` and `GIT_SSH_COMMAND` (the whole list: `src/core/risky-env.ts`).
  - Each one skipped is a warning on stderr with the variable and the credential, never the value. `--allow-env NAME` includes one; repeat it for more.
  - It stops a name from an imported `.env` quietly changing what a command does. It's not a sandbox: the command still gets every other value, and the web's `.env` copy skips nothing.
- **`login`** takes only an `https://` address, or `http://` on localhost, since every request carries the service token.
- **`--copy`:** the agent clears the clipboard after the vault's clipboard setting, 30 seconds by default, if it still holds the copied value.

### Agent mode and its limits

- When `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, any `CODEX_*` variable or `KEYS_AGENT=1` is set, the CLI never writes a secret value or a file's bytes to its output (`isAgentEnv` in `cli/agent-mode.ts`, the checks in `cli/main.ts`).
  - `get` needs `--copy`, `--out` or `--sha256`; `env` needs `--out`.
  - `verify` and `--sha256` compare values without showing them. `--sha256` refuses a secret under 16 characters, whose hash could be guessed; `verify` prints only MATCH or DIFFERENT. A longer value that's easy to guess isn't caught.
- **It's a guard for agents that follow the rules, not a sandbox.** An agent that runs commands as you can still:
  - unset those variables;
  - read a file it wrote with `--out`, or the clipboard after `--copy`;
  - run `keys run -- <command>` with a command that prints its environment;
  - talk to the agent's socket directly;
  - change or delete `seen.json`, so `keys` no longer notices that the server went back.
- Keep agents away from a vault they shouldn't fully read.

## Safeguards

- **Dev bypass is local only.** `DEV_SKIP_ACCESS` (for local development) works only when neither `ACCESS_AUD` nor `ACCESS_TEAM_DOMAIN` is set and the request's hostname is `localhost` or `127.0.0.1`. A deployment sets both, so the flag never applies there. When it's ignored, the Worker logs one warning (`skipsAccess` in `worker/access.ts`).
- **No workers.dev or preview URLs.** Both would skip Access, so both are off (`cloudflare.config.ts`).
- **Format check before CLI saves.** The Worker reports the newest vault format its app writes at `GET /api/version`, behind Access. The CLI won't save a newer format than the deployed app reads: it stops with "Your Keys app is older than this CLI. Redeploy it first." (`cli/app-version.ts`). Reading still works.
- **Headers:** every `/api` answer carries a CSP that lets nothing load, and `nosniff`. Every answer tells the browser to use https only for this host, for a year (`worker/app.ts`).
- **No third-party requests from the page.** Fonts and provider logos are bundled, and the CSP allows only your own origin.
- **Website icons** are the one exception to "the server sees only ciphertext". For a credential with a website and no bundled logo, your browser asks the Worker for `/api/icon?domain=<host>`, and the Worker fetches the icon from that site.
  - **Who learns the host:** your Worker and Cloudflare (which also caches the answer under it for a week, or a day when there's no icon), the website itself, and your browser's HTTP cache. Clearing site data empties the last one.
  - **Not logged by the Worker:** invocation logs and traces are turned off. Cloudflare's own zone analytics are outside the app's control.
  - **What can be fetched:** public host names over https on the default port, every redirect checked again, no cookies or credentials forwarded, size and time caps, and only real images. An image is served with a sandboxing CSP and only ever drawn by an `<img>`.
  - **Not covered:** a Worker can't look up a host's address first, so a public name pointing at a private address relies on Cloudflare not routing there (`global_fetch_strictly_public`).

## Installing the CLI

- `install.sh` checks every file against the release's `SHA256SUMS` before it installs anything (`cli/install.sh`), and `keys update` runs the same script.
  - That catches a broken or partial download. `SHA256SUMS` comes from the same release, so whoever can change the files can change it too.
  - There is no build attestation check. Builds up to `e7bc797` were attested; later ones aren't.
  - `curl … | sh` trusts GitHub and the release, like any installer.

- Or build it yourself: [self-host.md](self-host.md#build-the-cli-from-source).
