import { ApiRequestError } from '@/vault/storage';

import { slotKey } from '../shared/objects';
import type { AccessToken, Config } from './config';
import { remoteStorage } from './remote';

/** How long one check may take before it counts as unanswered. */
const CHECK_TIMEOUT_MS = 30_000;
const HTTP_NOT_FOUND = 404;

/**
 * - `present`: this Mac's slot is on the server.
 * - `removed`: the Keys API itself said it's gone (its 404, not another page's).
 * - `unknown`: no usable answer (offline, a server error, Access refused).
 */
export type SlotState = 'present' | 'removed' | 'unknown';

/** Asks the server whether this Mac's slot still exists. Never throws. */
export async function checkSlot(
  config: Pick<Config, 'url' | 'slotId'>,
  access: AccessToken | undefined,
  fetcher: typeof fetch = (...args) => fetch(...args),
): Promise<SlotState> {
  const capped: typeof fetch = (input, init) =>
    fetcher(input, { ...init, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
  try {
    await remoteStorage(config.url, access, capped).get(slotKey(config.slotId));
    return 'present';
  } catch (error) {
    const removed =
      error instanceof ApiRequestError &&
      error.status === HTTP_NOT_FOUND &&
      error.code === 'not-found';
    return removed ? 'removed' : 'unknown';
  }
}
