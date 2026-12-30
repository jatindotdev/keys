import { useSyncExternalStore } from 'react';

import { WorkerCrypto } from './crypto';
import { RP_ID, WebAuthnPasskeys } from './passkeys';
import { browserHost, Session } from './session';
import { ApiStorage, PasskeyHints, SeenCopies } from './storage';
import type { SessionSnapshot, VaultSession } from './types';

const hints = new PasskeyHints();
// Best effort: storage may be blocked, and then there's nothing to delete.
hints.dropVaultCopy().catch(() => undefined);

/**
 * The single app-wide vault session, for non-React code too. It starts loading
 * when the first component subscribes.
 */
export const session: VaultSession = new Session({
  storage: new ApiStorage(),
  hints,
  seen: new SeenCopies(),
  crypto: new WorkerCrypto(),
  passkeys: new WebAuthnPasskeys({ rpId: RP_ID }),
  rpId: RP_ID,
  host: browserHost,
});

const subscribe = (listener: () => void) => session.subscribe(listener);
const getSnapshot = () => session.getSnapshot();

export function useSession(): { snapshot: SessionSnapshot; session: VaultSession } {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  return { snapshot, session };
}
