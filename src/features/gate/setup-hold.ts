import { useSyncExternalStore } from 'react';

/**
 * Setup unlocks the vault before the person has saved their recovery key. While
 * this is held, the gate keeps showing setup so the key can't be skipped.
 */
let held = false;
const listeners = new Set<() => void>();

export function holdSetup(value: boolean) {
  held = value;
  listeners.forEach((listener) => listener());
}

export function useSetupHeld(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => held,
  );
}
