// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TagFilterChip } from './tag-visuals';

const TAG = { name: 'Northwind Industries Holdings', colour: 'violet', icon: 'folder' } as const;

afterEach(cleanup);

function chip(selected: boolean) {
  const { container } = render(<TagFilterChip tag={TAG} selected={selected} />);
  const el = container.firstElementChild;
  if (!(el instanceof HTMLElement)) throw new Error('no chip');
  return el;
}

describe('TagFilterChip', () => {
  it('is drawn as a row label on the tag tint, with no outline, at a small control height', () => {
    const el = chip(false);
    expect(el.className).toContain('h-(--keys-phone-chip-height)');
    expect(el.className).not.toContain('h-5');
    expect(el.className).toContain('rounded-control');
    expect(el.className).not.toContain('rounded-xs');
    expect(el.className).toContain('text-caption');
    expect(el.className).toContain('bg-(--tag-tint)');
    expect(el.className).not.toContain('ring');
    expect(el.className).toContain('min-w-(--keys-phone-chip-min)');
    expect(el.style.getPropertyValue('--tag-tint')).toBe('var(--keys-tag-violet-tint)');
  });

  it('fills solid once chosen', () => {
    const el = chip(true);
    expect(el.className).toContain('bg-(--tag-fg)');
    expect(el.className).not.toContain('bg-(--tag-tint)');
  });

  it('keeps the full name as text for the accessible name', () => {
    expect(chip(false).textContent).toBe(TAG.name);
  });
});
