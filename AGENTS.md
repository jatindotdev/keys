# Keys: agent notes

Keys is Jatin's personal vault for developer credentials, a web app (installable PWA) at `keys.jatinkumar.dev`. It understands credentials (what a `.p8`, a keystore or a Stripe key is, when it expires, which env var it goes in), like Arca was meant to, without a native app. Read the global and personal-projects rules first (`~/.agents/AGENTS.md`, `~/Work/personal/AGENTS.md`). The plan and decisions: `~/Work/personal/niduslabs/studio/keys/plan.md`; boards: `~/Work/personal/niduslabs/studio/keys/boards/`. `CLAUDE.md` is a symlink to this file.

## Architecture

| Part          | Where                                                            | Notes                                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker (Hono) | `worker/`                                                        | Serves the SPA behind Cloudflare Access, plus the storage API on R2 (`/api/objects`). Only ciphertext. Creates objects, never overwrites; deletes passkey slots only. Strict CSP. |
| Object names  | `shared/objects.ts`                                              | `vault/<n>.age` (whole vault document, highest n is current), `files/<id>.age`, `keys/<slot>.age`, `keys/recovery.age`                                                            |
| Vault model   | `src/core/model.ts`                                              | One JSON document; each credential keeps every version, append-only, with `parents`                                                                                               |
| Catalog       | `src/core/kinds/`, `src/core/providers/`                         | Shapes and providers ported from Arca (`docs/kinds.md`, `crates/arca-core/data/providers.toml` in the archived `niduslabs-dev/arca` repo)                                                                    |
| Recognition   | `src/core/recognize/`                                            | Import: finds what a file or value is (Arca's vendored Gitleaks rules, MIT)                                                                                                       |
| Expiry        | `src/core/expiry/`                                               | Reads dates from certificates, keystores, SSH certs, GPG keys, JWTs                                                                                                               |
| Session       | `src/vault/`                                                     | Unlock (passkey PRF via `age-encryption`, recovery key via scrypt), save with conflict re-apply, IndexedDB cache for offline reading, auto-lock                                   |
| UI            | `src/ui/` (primitives), `src/features/` (screens), `src/routes/` | React 19 + React Compiler, Base UI, Tailwind 4 on the studio tokens, Motion for gestures only                                                                                     |

## Commands

- `pnpm dev`: Vite with the Worker in workerd and a local R2 (`.dev.vars` sets `DEV_SKIP_ACCESS=1`; copy `.dev.vars.example`).
- `pnpm check`: typecheck, oxlint (type-aware), oxfmt check, tests. Run before every commit.
- `pnpm build`.

## Rules

- **Never log, print or send plaintext.** The Worker sees ciphertext only. Decrypted data is never written to IndexedDB, localStorage or the service worker cache.
- **No third-party requests.** Fonts and icons are bundled. The CSP allows only this origin.
- **Motion:** CSS transitions on Base UI's `data-starting-style` / `data-ending-style` for popups, dialogs and toasts (`.popup` in `src/styles/index.css`); Motion only for gestures and drags; nothing animates on keyboard actions (⌘K, arrow keys); under 250 ms for UI, exits faster; `prefers-reduced-motion` and `prefers-reduced-transparency` respected.
- **Tokens only.** Colours, sizes, type and radii come from `src/styles/tokens.generated.css` (a copy of the studio's generated tokens; never edit it) through Tailwind's theme. Keys' own values are the `--keys-*` variables in `src/styles/index.css`.
- **Copy:** short, no em dashes.
- Pin dependencies exactly. oxlint and oxfmt only.

## Design deviations

Recorded as `studio/design/language.md` "Staying inside the language" asks: the token or contract, Keys' value, the reason, the date. The app was built ahead of approval at Jatin's request, so none of these is approved yet; each waits for his decision with the kit gaps in `studio/keys/design.md`. The values live in `src/styles/index.css`.

| Token or contract                                                              | Keys' value                                                                                                                                                                                                                                   | Reason                                                                                                                           | Date       |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `color.role.surfaceBase` (page ground, kit gap 11)                             | `surfaceBaseSolid` in both looks (`--color-base`)                                                                                                                                                                                             | Dark `surfaceBase` is glass over a window blur; a web page has nothing behind it, so it would show grey over the browser's white | 2026-12-04 |
| MenuPanel contract (`platforms: [macos]`)                                      | Used on the web for a credential's More menu and selects (`src/ui/menu.tsx`, `size.menuPanel.width`)                                                                                                                                          | Keys needs menus on the web; using it there is a platform addition to the contract                                               | 2026-12-04 |
| MainWindow contract, sidebar (`platforms: [macos]`)                            | The web sidebar at `size.mainWindow.sidebarWidth` (240), through `--keys-sidebar-width`                                                                                                                                                       | The wide layout needs a sidebar; same platform addition                                                                          | 2026-12-04 |
| `motion.easing`, `motion.duration`                                             | `--keys-ease-out` `cubic-bezier(0.23, 1, 0.32, 1)`, `--keys-ease-in-out` `cubic-bezier(0.77, 0, 0.175, 1)`, `--keys-ease-drawer` `cubic-bezier(0.32, 0.72, 0, 1)`; pop in 180 ms, out 130 ms, sheets 320 / 220 ms, press 120 ms at scale 0.97 | Stronger curves read better for web popups and the phone sheet; proposed to the studio                                           | 2026-12-04 |
| `type` body and field sizes on phones                                          | Body 15 px (`--keys-phone-body`), inputs 16 px (`--keys-phone-input`)                                                                                                                                                                         | iOS Safari zooms into fields under 16 px                                                                                         | 2026-12-04 |
| `color.role.surfaceMenu`, `color.role.surfaceRaised` under Reduce Transparency | Both become `surfaceBaseSolid`, so every menu and raised surface is solid (checked on the palette in both looks); no raw value, and the scrim stays the token                                                                                 | The tokens have no Reduce Transparency set for these surfaces                                                                    | 2026-12-04 |
| Accent (kit gap 22, `project.json` points at `color.role.actionPrimary`)       | The logo tile in Arca's verdigris (`--app-arca-color-accent`); buttons stay moss                                                                                                                                                              | Keys has no `app.keys` accent yet                                                                                                | 2026-12-04 |
| `--k-mono` font family                                                         | JetBrains Mono, bundled (`--font-mono`)                                                                                                                                                                                                       | Values read as Arca's did; one mono face with tabular digits                                                                     | 2026-12-04 |

## Live setup

- **GitHub:** `jatindotdev/keys` (private), studio repo defaults applied. Push only when Jatin says.
- **Cloudflare (2026-12-04):** Worker `keys` on `keys.jatinkumar.dev`, R2 bucket `keys-vault`, Access team `niduslabs.cloudflareaccess.com`. Until `ACCESS_AUD` is set in `wrangler.jsonc`, the Worker refuses every request (401).
- **Create-only writes** are proven on real R2: 15 rounds of 10 racing clients, exactly one winner each (`.claude/race/`).
- **Still Jatin's:** the Access application (wrangler's login can't manage Access), making real passkeys, and importing real credentials. Steps: `docs/deploy.md`.
