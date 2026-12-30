import type { RouterHistory } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';

import type { EndingPage } from './recovery-ending';

/**
 * Whether Settings has replacing or creating the recovery key open. It takes the whole page, like setup,
 * so printing the key prints nothing else; the gate shows it in place of the vault.
 */
export type RecoveryChange =
  /** Make a new key. */
  | 'replace'
  /** Make the first key, for a vault that has none. */
  | 'create'
  /** Go on with a new key that was stored but never took the old one's place. */
  | 'finish'
  /** Say how one ended: after a lock, a check or an undo. */
  | EndingPage;

let current: RecoveryChange | undefined;
/** Set as the page closes, so Settings can put focus back on the button that opened it. */
let returning = false;
/** Set while the page can't be left: the new key may be taking the old one's place. */
let held = false;
let stopListening: (() => void) | undefined;
const listeners = new Set<() => void>();

function set(next: RecoveryChange | undefined) {
  current = next;
  listeners.forEach((listener) => listener());
}

function closed() {
  stopListening?.();
  stopListening = undefined;
  held = false;
  returning = true;
  set(undefined);
}

/**
 * Opens the page with a history entry of its own, so the browser's Back closes it, the way
 * Cancel does. `onLeave` runs when Back does.
 */
export function openRecoveryChange(
  change: RecoveryChange,
  history: RouterHistory,
  onLeave: () => void = () => undefined,
) {
  if (current !== undefined) {
    set(change);
    return;
  }
  const push = () => history.push(history.location.href);
  push();
  stopListening = history.subscribe(({ action }) => {
    if (action.type === 'PUSH' || action.type === 'REPLACE') return;
    if (held) {
      push();
      return;
    }
    onLeave();
    closed();
  });
  set(change);
}

/** Closes the page and drops its history entry. */
export function closeRecoveryChange(history: RouterHistory) {
  if (current === undefined) return;
  closed();
  history.back();
}

/** Whether Back must stay on the page, as Cancel is off. */
export function holdRecoveryChange(hold: boolean) {
  held = hold;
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
