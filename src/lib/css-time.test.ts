// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

import { cssTimeMs } from './css-time';

describe('cssTimeMs', () => {
  it.each([
    ['30000ms', 30_000],
    ['30s', 30_000],
    [' 1.5s', 1500],
    ['.12s', 120],
  ])('reads %s', (value, ms) => {
    document.documentElement.style.setProperty('--time', value);
    expect(cssTimeMs('--time')).toBe(ms);
  });
});
