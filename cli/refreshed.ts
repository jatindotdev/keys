import type { Session } from '@/vault/session';

import { CliError } from './errors';
import { readOnlyTrouble } from './vault-trouble';

/**
 * Brings the agent's vault up to date. Fails when the server can't be read, and when its
 * newest copy is damaged or older than one seen: the CLI never answers from another copy.
 */
export async function refreshed(session: Session): Promise<void> {
  await session.refresh();
  const { sync, readOnly } = session.getSnapshot();
  if (readOnly) throw readOnlyTrouble(readOnly);
  if (sync.kind === 'error') throw new CliError(sync.message);
}
