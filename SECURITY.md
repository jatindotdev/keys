# Security

Keys is a personal project by Jatin Kumar, shared as is. How it protects a vault, and what it doesn't: [docs/security-model.md](docs/security-model.md).

## Reporting a problem

- Report it privately through GitHub: the repo's **Security** tab › **Report a vulnerability**.
- Don't open a public issue for it.
- Say what you found, how to reproduce it, and what it lets someone do.

## In scope

- The web app, the Worker and its storage API (`src/`, `worker/`, `shared/`).
- The CLI, its installer and the Secure Enclave helper (`cli/`).
- The release workflow (`.github/workflows/`).
- The docs, where they get a security fact wrong.

## Out of scope

- Cloudflare, Cloudflare Access, GitHub, browsers, passkey providers and macOS themselves. Report those to their makers.
- A deployment that skips a step of [docs/self-host.md](docs/self-host.md), such as one without Access in front.
- Anything [docs/security-model.md](docs/security-model.md) already lists under "What Keys doesn't protect against".

## What to expect

- No bug bounty.
- No promised response time. Reports are read, and fixes come when they come.
