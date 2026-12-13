import type { Session } from '@/vault/session';

import { CliError } from './errors';

/** Brings the agent's vault up to date, and fails when the server can't be read. */
export async function refreshed(session: Session): Promise<void> {
  await session.refresh();
  const { sync } = session.getSnapshot();
  if (sync.kind === 'error') throw new CliError(sync.message);
}
