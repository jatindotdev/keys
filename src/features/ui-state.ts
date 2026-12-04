import { useSyncExternalStore } from 'react';

/**
 * App-wide UI state that isn't in the URL: which sheet is open. Kept tiny and
 * outside React so shortcuts and the command palette can open things from
 * anywhere.
 */
export interface UiState {
  palette: boolean;
  /** `instant` when a keyboard shortcut opened it, so the sheet skips its animation. */
  editor?: ({ mode: 'new'; kind?: string } | { mode: 'edit'; id: string }) & { instant?: boolean };
  history?: string;
  newProject: boolean;
}

let state: UiState = { palette: false, newProject: false };
const listeners = new Set<() => void>();

export function setUi(change: Partial<UiState>) {
  state = { ...state, ...change };
  listeners.forEach((listener) => listener());
}

export function getUi(): UiState {
  return state;
}

export function useUi(): UiState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}
