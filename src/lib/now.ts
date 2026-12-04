import { useSyncExternalStore } from 'react';

/** How often "now" moves on for dates shown relative to today. */
const TICK_MS = 60 * 1000;

let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(() => {
    now = Date.now();
    listeners.forEach((l) => l());
  }, TICK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/**
 * The current time, moving on once a minute. Renders stay pure (no `Date.now()`
 * during render) and every "in 3 days" on screen agrees.
 */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now);
}
