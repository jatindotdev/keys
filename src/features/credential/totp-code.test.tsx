// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseTotp } from '@/core/totp';
import { copySecret } from '@/lib/clipboard';

import { TotpCode } from './totp-code';

vi.mock('@/lib/clipboard', () => ({
  copySecret: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
  copyPlain: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
}));

const REVEALED_MS = 30_000;
const SEED = 'otpauth://totp/Test:me?secret=JBSWY3DPEHPK3PXP&issuer=Test';
const NOW = new Date('2026-12-13T10:00:05Z').getTime();

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  document.documentElement.style.setProperty('--motion-duration-revealed', `${REVEALED_MS}ms`);
  document.documentElement.style.setProperty('--motion-duration-confirm', '1500ms');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function code() {
  const totp = parseTotp(SEED);
  if (!totp) throw new Error('seed should parse');
  return totp.generate({ timestamp: Date.now() });
}

/** The code as shown: two groups split by a thin space. */
function shownCode() {
  const c = code();
  const half = Math.floor(c.length / 2);
  return `${c.slice(0, half)} ${c.slice(half)}`;
}

function show() {
  return screen.getByRole('button', { name: /^(Show|Hide) code$/ });
}
function revealed() {
  return document.body.textContent.includes(shownCode());
}

function setup() {
  render(<TotpCode seed={SEED} clearAfterSeconds={30} />);
}

describe('TotpCode', () => {
  it('starts hidden', () => {
    setup();
    expect(revealed()).toBe(false);
    expect(screen.getByLabelText('One-time code, hidden')).toBeTruthy();
  });

  it('shows the current code when revealed, and hides on a second click', () => {
    setup();
    fireEvent.click(show());
    expect(revealed()).toBe(true);
    fireEvent.click(show());
    expect(revealed()).toBe(false);
  });

  it('hides again after the revealed duration', () => {
    setup();
    fireEvent.click(show());
    act(() => {
      vi.advanceTimersByTime(REVEALED_MS);
    });
    expect(revealed()).toBe(false);
  });

  it('hides when the window loses focus or the tab is hidden', () => {
    setup();
    fireEvent.click(show());
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(revealed()).toBe(false);
    fireEvent.click(show());
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    visibility.mockRestore();
    expect(revealed()).toBe(false);
  });

  it('copies the current code without revealing it', async () => {
    setup();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    });
    expect(copySecret).toHaveBeenCalledWith(code(), 'Code', 30);
    expect(revealed()).toBe(false);
  });
});
