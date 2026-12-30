import { useSyncExternalStore } from 'react';

/**
 * Whether Settings has replacing the recovery key open. It takes the whole page, like setup,
 * so printing the key prints nothing else; the gate shows it in place of the vault.
 */
export type RecoveryChange =
  /** Make a new key. */
  | 'replace'
  /** Go on with a new key that was stored but never took the old one's place. */
  | 'finish';

let current: RecoveryChange | undefined;
/** Set as the page closes, so Settings can put focus back on the button that opened it. */
let returning = false;
const listeners = new Set<() => void>();

function set(next: RecoveryChange | undefined) {
  current = next;
  listeners.forEach((listener) => listener());
}

export function openRecoveryChange(change: RecoveryChange) {
  set(change);
}

export function closeRecoveryChange() {
  returning = current !== undefined;
  set(undefined);
}

/** Whether Settings is back from the page. True once. */
export function takeReturning(): boolean {
  const was = returning;
  returning = false;
  return was;
}

export function useRecoveryChange(): RecoveryChange | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
