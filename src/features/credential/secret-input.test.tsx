// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SecretInput } from './secret-input';

const REVEALED_MS = 30_000;

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty('--motion-duration-revealed', `${REVEALED_MS}ms`);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness({ multiline }: { multiline?: boolean }) {
  const [value, setValue] = useState('sk_live_abc');
  return (
    <SecretInput label="API key" secret multiline={multiline} value={value} onChange={setValue} />
  );
}

function button() {
  return screen.getByRole('button', { name: /^(Show|Hide) api key$/ });
}

function setup(multiline?: boolean) {
  render(<Harness multiline={multiline} />);
  const input = screen.getByLabelText<HTMLInputElement | HTMLTextAreaElement>('API key');
  const shown = () =>
    multiline
      ? !input.className.includes('text-security')
      : (input as HTMLInputElement).type === 'text';
  fireEvent.click(button());
  return { input, shown };
}

describe('SecretInput', () => {
  it('starts hidden; Show reveals it and Hide hides it', () => {
    const { shown } = setup();
    expect(shown()).toBe(true);
    expect(button().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button());
    expect(shown()).toBe(false);
  });

  it('hides when the window loses focus', () => {
    const { shown } = setup();
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(shown()).toBe(false);
  });

  it('hides when the tab is hidden', () => {
    const { shown } = setup();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    visibility.mockRestore();
    expect(shown()).toBe(false);
  });

  it('starts hidden again when remounted, as after a lock', () => {
    setup();
    cleanup();
    render(<Harness />);
    expect(screen.getByLabelText<HTMLInputElement>('API key').type).toBe('password');
  });

  it('stays shown while typing, with no timer', () => {
    const { input, shown } = setup();
    fireEvent.change(input, { target: { value: 'sk_live_abcd' } });
    act(() => {
      vi.advanceTimersByTime(REVEALED_MS * 2);
    });
    fireEvent.change(input, { target: { value: 'sk_live_abcde' } });
    expect(shown()).toBe(true);
    expect(input.value).toBe('sk_live_abcde');
  });

  it('a multi-line secret hides on blur too', () => {
    const { shown } = setup(true);
    expect(shown()).toBe(true);
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(shown()).toBe(false);
  });
});
