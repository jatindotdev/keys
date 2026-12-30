import { describe, expect, it } from 'vitest';

import { generateRecoveryKey, normalizeRecoveryKey, RECOVERY_KEY_CHARS } from './recovery';

const FORMAT = /^([A-HJ-NP-Z2-9]{4}-){6}[A-HJ-NP-Z2-9]{4}$/;

describe('recovery key', () => {
  it('prints 7 groups of 4 from the unambiguous alphabet', () => {
    for (let i = 0; i < 50; i++) expect(generateRecoveryKey()).toMatch(FORMAT);
  });

  it('carries at least 128 bits', () => {
    expect(RECOVERY_KEY_CHARS * Math.log2(32)).toBeGreaterThanOrEqual(128);
  });

  it('is different every time', () => {
    const keys = new Set(Array.from({ length: 100 }, generateRecoveryKey));
    expect(keys.size).toBe(100);
  });

  it('uses every letter of the alphabet', () => {
    const seen = new Set(
      Array.from({ length: 200 }, generateRecoveryKey).join('').replaceAll('-', ''),
    );
    expect(seen.size).toBe(32);
  });

  it('normalises what is typed back to the printed form', () => {
    const key = generateRecoveryKey();
    expect(normalizeRecoveryKey(key)).toBe(key);
    expect(normalizeRecoveryKey(key.toLowerCase().replaceAll('-', ' '))).toBe(key);
    expect(normalizeRecoveryKey(`  ${key.replaceAll('-', '')}\n`)).toBe(key);
  });

  it.each([
    ['en dash', '\u2013'],
    ['em dash', '\u2014'],
    ['non-breaking hyphen', '\u2011'],
    ['minus sign', '\u2212'],
    ['full-width hyphen', '\uFF0D'],
    ['soft hyphen', '\u00AD'],
    ['non-breaking space', '\u00A0'],
    ['thin space', '\u2009'],
    ['zero-width space', '\u200B'],
    ['spaced en dash', ' \u2013 '],
  ])('ignores a pasted %s', (_name, separator) => {
    const key = generateRecoveryKey();
    expect(normalizeRecoveryKey(key.replaceAll('-', separator))).toBe(key);
  });

  it.each(['_', '.', ',', '/', '~', '+', '\u00B7', '\u2022'])('doesn’t ignore %s', (other) => {
    const key = generateRecoveryKey();
    expect(normalizeRecoveryKey(key.replaceAll('-', other))).toBeUndefined();
  });

  it('rejects the wrong length or letters outside the alphabet', () => {
    expect(normalizeRecoveryKey('ABCD')).toBeUndefined();
    expect(normalizeRecoveryKey('O'.repeat(RECOVERY_KEY_CHARS))).toBeUndefined();
    expect(normalizeRecoveryKey('1'.repeat(RECOVERY_KEY_CHARS))).toBeUndefined();
  });
});
