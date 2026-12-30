import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Where the CLI keeps its files: `~/Library/Application Support/Keys/`, a 0700
 * folder with 0600 files. Nothing in it is decrypted vault data.
 *
 * - `config.json`: the server URL, this Mac's slot id and label.
 * - `access.json`: the Cloudflare Access service token (secret; never printed),
 *   kept out of Time Machine (`backup-exclusion.ts`).
 * - `enclave.key`: the Secure Enclave key's `dataRepresentation`, a blob only
 *   this Mac's Secure Enclave can use, and only after Touch ID or the password.
 * - `seen.json`: the newest vault copy this Mac has seen: its number and the SHA-256
 *   of its encrypted bytes (`seen.ts`).
 * - `cache/`: an earlier CLI's copy of the encrypted vault. This one deletes it.
 * - `agent.sock`: the session agent's socket while it runs.
 *
 * `KEYS_HOME` moves the folder (tests, a second dev setup).
 */
export interface Paths {
  home: string;
  config: string;
  access: string;
  enclaveKey: string;
  seen: string;
  oldCache: string;
  socket: string;
}

export function paths(env: NodeJS.ProcessEnv = process.env): Paths {
  const home = env.KEYS_HOME ?? join(homedir(), 'Library', 'Application Support', 'Keys');
  return {
    home,
    config: join(home, 'config.json'),
    access: join(home, 'access.json'),
    enclaveKey: join(home, 'enclave.key'),
    seen: join(home, 'seen.json'),
    oldCache: join(home, 'cache'),
    socket: join(home, 'agent.sock'),
  };
}

/** Deletes the `cache/` folder an earlier CLI left, and nothing else. */
export async function removeOldCache(p: Paths): Promise<void> {
  await rm(p.oldCache, { recursive: true, force: true });
}
