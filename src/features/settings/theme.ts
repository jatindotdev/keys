import { useSyncExternalStore } from 'react';

/**
 * The appearance preference. It's a UI preference, not vault data, so it lives in
 * localStorage (the only thing Keys keeps there) and works before unlocking.
 * "System" removes `data-theme` so the tokens' media queries follow the OS; Light
 * and Dark pin it on <html>.
 */
export type ThemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'keys.theme';

const listeners = new Set<() => void>();

function isPreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** The stored preference, or "system" when none is stored or storage is blocked. */
export function readTheme(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isPreference(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

function apply(preference: ThemePreference) {
  const root = document.documentElement;
  if (preference === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', preference);
  syncThemeColor(preference);
}

/**
 * The phone's status bar and browser chrome take `theme-color`, which index.html sets per
 * system look. A pinned look must win over the system one, so both tags take the pinned
 * page ground; "System" puts each tag's own colour back.
 */
function syncThemeColor(preference: ThemePreference) {
  const tags = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (tags.length === 0) return;
  const pinned =
    preference === 'system'
      ? undefined
      : getComputedStyle(document.documentElement)
          .getPropertyValue('--color-role-surface-base-solid')
          .trim();
  for (const tag of tags) {
    tag.dataset.systemColor ??= tag.content;
    tag.content = pinned || tag.dataset.systemColor;
  }
}

/**
 * Applies the stored preference. Call once at startup (before the first paint if
 * possible) so a pinned theme doesn't flash the system one.
 */
export function applyStoredTheme() {
  apply(readTheme());
}

/** Stores and applies a preference. Storage failing still applies it for this visit. */
export function setTheme(preference: ThemePreference) {
  try {
    if (preference === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Private windows can refuse storage; the theme still applies until reload.
  }
  current = preference;
  apply(preference);
  listeners.forEach((listener) => listener());
}

let current: ThemePreference | undefined;

/** The current preference, kept in step across components. */
export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (current ??= readTheme()),
  );
}
