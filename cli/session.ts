import { EventEmitter } from 'node:events';

import { ageOps } from '@/vault/age-ops';
import { PasskeyCancelledError, type Passkeys } from '@/vault/passkeys';
import { Session, type SessionHost } from '@/vault/session';
import type { ObjectStorage, SeenStore } from '@/vault/storage';

import { systemTimeZone } from './lock';

/**
 * The web's vault session (`src/vault/session.ts`), run in Node: the same
 * create-only saves with re-apply on conflict, so CLI and web edits merge like
 * two devices. Unlocking is by this Mac's slot (`Session.unlockWithSlot`) or the
 * recovery key; passkeys aren't available outside a browser.
 */

/** Node's side of `SessionHost`. "Input" is a CLI request (`touch`). */
export class NodeHost implements SessionHost {
  private readonly events = new EventEmitter();

  now() {
    return Date.now();
  }

  /** This Mac's current time zone, read fresh each call. */
  timeZone() {
    return systemTimeZone();
  }

  every(ms: number, fn: () => void) {
    const id = setInterval(fn, ms);
    id.unref();
    return () => clearInterval(id);
  }

  onInput(fn: () => void) {
    this.events.on('input', fn);
    return () => {
      this.events.off('input', fn);
    };
  }

  onFocus(_fn: () => void) {
    return () => undefined;
  }

  /** A request came in: counts as input for the vault's auto-lock. */
  touch() {
    this.events.emit('input');
  }
}

const noPasskeys: Passkeys = {
  create: () => Promise.reject(new PasskeyCancelledError()),
  wrap: () => Promise.reject(new PasskeyCancelledError()),
  unwrap: () => Promise.reject(new PasskeyCancelledError()),
};

/** The relying party id only keys passkey hints, which the CLI doesn't keep. */
const CLI_RP_ID = 'cli';

export function cliSession(
  storage: ObjectStorage,
  host: NodeHost,
  {
    recoveryLogN,
    idleLock,
    seen,
  }: { recoveryLogN?: number; idleLock?: boolean; seen?: SeenStore } = {},
): Session {
  return new Session({
    storage,
    crypto: ageOps,
    passkeys: noPasskeys,
    rpId: CLI_RP_ID,
    host,
    recoveryLogN,
    idleLock,
    seen,
    // Only the newest copy, or nothing: a person picks an older one in the web app.
    lookBack: false,
  });
}
