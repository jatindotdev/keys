// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { copySecret } from '@/lib/clipboard';

import { SecretValue } from './secret-value';

vi.mock('@/lib/clipboard', () => ({
  copySecret: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
  copyPlain: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
}));

const REVEALED_MS = 30_000;
const VALUE = 'sk_live_abcdef123456';

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty('--motion-duration-revealed', `${REVEALED_MS}ms`);
  document.documentElement.style.setProperty('--motion-duration-confirm', '1500ms');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function show() {
  return screen.getByRole('button', { name: /^(Show|Hide)$/ });
}
function revealed() {
  return screen.queryByTitle(VALUE) !== null;
}

function setup() {
  render(<SecretValue value={VALUE} label="API key" secret clearAfterSeconds={30} />);
}

describe('SecretValue', () => {
  it('starts hidden, with no hint of the length', () => {
    setup();
    expect(revealed()).toBe(false);
    expect(screen.getByLabelText('API key, hidden')).toBeTruthy();
  });

  it('a click toggles it', () => {
    setup();
    fireEvent.click(show());
    expect(revealed()).toBe(true);
    expect(show().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(show());
    expect(revealed()).toBe(false);
  });

  it('stays shown when the build writes the duration in seconds', () => {
    document.documentElement.style.setProperty('--motion-duration-revealed', '30s');
    render(<SecretValue value={VALUE} label="Key" secret clearAfterSeconds={30} />);
    fireEvent.click(show());
    act(() => {
      vi.advanceTimersByTime(REVEALED_MS - 1);
    });
    expect(revealed()).toBe(true);
  });

  it('hides again after the revealed duration', () => {
    setup();
    fireEvent.click(show());
    act(() => {
      vi.advanceTimersByTime(REVEALED_MS - 1);
    });
    expect(revealed()).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(revealed()).toBe(false);
    expect(show().getAttribute('aria-pressed')).toBe('false');
  });

  it('hides when the window loses focus', () => {
    setup();
    fireEvent.click(show());
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(revealed()).toBe(false);
  });

  it('hides when the tab is hidden', () => {
    setup();
    fireEvent.click(show());
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    visibility.mockRestore();
    expect(revealed()).toBe(false);
  });

  it('starts hidden again when remounted, as after a lock', () => {
    setup();
    fireEvent.click(show());
    cleanup();
    setup();
    expect(revealed()).toBe(false);
  });

  it('copies without revealing', async () => {
    setup();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy api key' }));
    });
    expect(copySecret).toHaveBeenCalledWith(VALUE, 'API key', 30);
    expect(revealed()).toBe(false);
  });
});

/** The classes that set a value box's size. */
function sizeClasses(el: Element) {
  return el.className.split(' ').filter((c) => /^(h-|max-h-|p-|py-|rounded|bg-)/.test(c));
}

/** The value's box, the first child of the row holding the eye. */
function valueBox() {
  const row = screen.getByRole('button', { name: /^(Show|Hide)$/ }).parentElement;
  return row?.firstElementChild as Element;
}

describe('SecretValue layout', () => {
  it.each([
    ['one line', 'demo-license-1234'],
    ['several lines', 'demo one\ndemo two'],
  ])('keeps the same box hidden and shown (%s)', (_, value) => {
    render(<SecretValue value={value} label="Key" secret block clearAfterSeconds={30} />);
    const hidden = sizeClasses(valueBox());
    fireEvent.click(show());
    expect(sizeClasses(valueBox())).toEqual(hidden);
  });
});
