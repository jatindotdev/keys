import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Where the CLI keeps its files: `~/Library/Application Support/Keys/`, a 0700
 * folder with 0600 files. Nothing in it is decrypted vault data.
 *
 * - `config.json`: the server URL, this Mac's slot id and label.
 * - `access.json`: the Cloudflare Access service token (secret; never printed).
 * - `enclave.key`: the Secure Enclave key's `dataRepresentation`, a blob only
 *   this Mac's Secure Enclave can use, and only after Touch ID or the password.
 * - `cache/`: the newest vault and slot files, still encrypted, for offline reads.
 * - `agent.sock`: the session agent's socket while it runs.
 *
 * `KEYS_HOME` moves the folder (tests, a second dev setup).
 */
export interface Paths {
  home: string;
  config: string;
  access: string;
  enclaveKey: string;
  cache: string;
  socket: string;
}

export function paths(env: NodeJS.ProcessEnv = process.env): Paths {
  const home = env.KEYS_HOME ?? join(homedir(), 'Library', 'Application Support', 'Keys');
  return {
    home,
    config: join(home, 'config.json'),
    access: join(home, 'access.json'),
    enclaveKey: join(home, 'enclave.key'),
    cache: join(home, 'cache'),
    socket: join(home, 'agent.sock'),
  };
}
