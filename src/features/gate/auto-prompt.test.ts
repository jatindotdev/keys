import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  autoPromptAllowed,
  carryAutoPromptToNextLoad,
  resetAutoPromptForTest,
  spendAutoPrompt,
} from './auto-prompt';

function fakeSessionStorage() {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
}

describe('auto prompt', () => {
  let storage: ReturnType<typeof fakeSessionStorage>;
  beforeEach(() => {
    storage = fakeSessionStorage();
    vi.stubGlobal('sessionStorage', storage);
    resetAutoPromptForTest(true);
  });

  it('allows one automatic prompt on open, then never again on this page', () => {
    expect(autoPromptAllowed()).toBe(true);
    spendAutoPrompt();
    expect(autoPromptAllowed()).toBe(false);
  });

  it('carries a spent chance across a reload Keys does itself (after a lock or timeout)', () => {
    spendAutoPrompt();
    carryAutoPromptToNextLoad();
    expect(storage.store.get('keys.autoPrompt')).toBe('0');
  });

  it('carries an unspent chance, so an update landing on open still prompts', () => {
    carryAutoPromptToNextLoad();
    expect(storage.store.get('keys.autoPrompt')).toBe('1');
  });

  it('lets the update toast’s Reload prompt on the next load', () => {
    spendAutoPrompt();
    carryAutoPromptToNextLoad(true);
    expect(storage.store.get('keys.autoPrompt')).toBe('1');
  });
});

describe('a new page load', () => {
  it('reads and clears the carried answer', async () => {
    const storage = fakeSessionStorage();
    storage.setItem('keys.autoPrompt', '0');
    vi.stubGlobal('sessionStorage', storage);
    vi.stubGlobal('window', {});
    vi.resetModules();
    const fresh = await import('./auto-prompt');
    expect(fresh.autoPromptAllowed()).toBe(false);
    expect(storage.store.has('keys.autoPrompt')).toBe(false);
    vi.unstubAllGlobals();
  });
});
