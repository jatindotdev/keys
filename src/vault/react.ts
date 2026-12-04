import { useSyncExternalStore } from 'react';

import { WorkerCrypto } from './crypto';
import { RP_ID, WebAuthnPasskeys } from './passkeys';
import { browserHost, Session } from './session';
import { ApiStorage, CiphertextCache } from './storage';
import type { SessionSnapshot, VaultSession } from './types';

/**
 * The single app-wide vault session, for non-React code too. It starts loading
 * when the first component subscribes.
 */
export const session: VaultSession = new Session({
  storage: new ApiStorage(),
  cache: new CiphertextCache(),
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
