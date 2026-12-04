import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PASSWORD_OPTIONS,
  estimateStrength,
  generatePassword,
  LOOK_ALIKES,
  PASSWORD_LENGTH_MAX,
  PASSWORD_LENGTH_MIN,
  randomIndex,
  type PasswordOptions,
  type RandomSource,
} from './password';
import { PASSPHRASE_WORDS } from './password-words';

const RUNS = 200;

function options(over: Partial<PasswordOptions>): PasswordOptions {
  return { ...DEFAULT_PASSWORD_OPTIONS, ...over };
}

/** Returns the given values in order, then fails the test if asked for more. */
function sequence(values: number[]): RandomSource & { calls: () => number } {
  let index = 0;
  const source = () => {
    const value = values[index++];
    if (value === undefined) throw new Error('sequence ran out');
    return value;
  };
  return Object.assign(source, { calls: () => index });
}

const hasLetter = (value: string) => /[a-zA-Z]/.test(value);
const hasLower = (value: string) => /[a-z]/.test(value);
const hasUpper = (value: string) => /[A-Z]/.test(value);
const hasDigit = (value: string) => /[0-9]/.test(value);
const hasSymbol = (value: string) => /[^a-zA-Z0-9]/.test(value);

describe('randomIndex', () => {
  it('skips a value in the biased zone and draws again', () => {
    // 2^32 % 3 is 1, so the largest multiple of 3 below 2^32 is 2^32 - 1: only 0xFFFFFFFF is rejected.
    const random = sequence([0xffffffff, 5]);
    expect(randomIndex(3, random)).toBe(5 % 3);
    expect(random.calls()).toBe(2);
  });

  it('accepts the last value below the limit', () => {
    const random = sequence([0xfffffffe]);
    expect(randomIndex(3, random)).toBe(0xfffffffe % 3);
    expect(random.calls()).toBe(1);
  });

  it('rejects every value at or above the limit for a large n', () => {
    const n = 2 ** 31 + 1;
    const limit = 2 ** 32 - (2 ** 32 % n);
    const random = sequence([limit, 2 ** 32 - 1, limit - 1]);
    expect(randomIndex(n, random)).toBe((limit - 1) % n);
    expect(random.calls()).toBe(3);
  });

  it('always returns an index below n', () => {
    for (const n of [1, 2, 3, 7, 10, 94, 1024]) {
      for (let i = 0; i < RUNS; i++) {
        const index = randomIndex(n);
        expect(index).toBeGreaterThanOrEqual(0);
        expect(index).toBeLessThan(n);
      }
    }
  });

  it('spreads draws evenly', () => {
    const draws = 30_000;
    const counts = [0, 0, 0];
    for (let i = 0; i < draws; i++) counts[randomIndex(3)]! += 1;
    // Expected 10,000 each with a standard deviation near 82; 5% is about six of them.
    for (const count of counts) expect(Math.abs(count - draws / 3)).toBeLessThan(draws / 3 / 20);
  });

  it('refuses an empty or fractional range', () => {
    expect(() => randomIndex(0)).toThrow(RangeError);
    expect(() => randomIndex(2.5)).toThrow(RangeError);
  });
});

describe('generatePassword, characters', () => {
  it('has exactly the asked length, clamped to the range', () => {
    for (const length of [PASSWORD_LENGTH_MIN, 20, 33, PASSWORD_LENGTH_MAX]) {
      expect(generatePassword(options({ length }))).toHaveLength(length);
    }
    expect(generatePassword(options({ length: 2 }))).toHaveLength(PASSWORD_LENGTH_MIN);
    expect(generatePassword(options({ length: 500 }))).toHaveLength(PASSWORD_LENGTH_MAX);
  });

  it('includes every enabled class', () => {
    for (let i = 0; i < RUNS; i++) {
      const value = generatePassword(options({ length: PASSWORD_LENGTH_MIN }));
      expect(hasLower(value)).toBe(true);
      expect(hasUpper(value)).toBe(true);
      expect(hasDigit(value)).toBe(true);
      expect(hasSymbol(value)).toBe(true);
    }
  });

  it('never uses a disabled class', () => {
    for (let i = 0; i < RUNS; i++) {
      const lettersOnly = generatePassword(options({ digits: false, symbols: false }));
      expect(hasDigit(lettersOnly) || hasSymbol(lettersOnly)).toBe(false);
      const digitsOnly = generatePassword(options({ letters: false, symbols: false }));
      expect(digitsOnly).toMatch(/^[0-9]+$/);
      const noSymbols = generatePassword(options({ symbols: false }));
      expect(hasSymbol(noSymbols)).toBe(false);
      const symbolsOnly = generatePassword(options({ letters: false, digits: false }));
      expect(hasLetter(symbolsOnly) || hasDigit(symbolsOnly)).toBe(false);
    }
  });

  it('falls back to letters when every class is off', () => {
    const value = generatePassword(options({ letters: false, digits: false, symbols: false }));
    expect(value).toMatch(/^[a-zA-Z]+$/);
  });

  it('leaves out look-alikes when asked', () => {
    for (let i = 0; i < RUNS; i++) {
      const value = generatePassword(
        options({ length: PASSWORD_LENGTH_MAX, avoidLookAlikes: true }),
      );
      for (const char of LOOK_ALIKES) expect(value).not.toContain(char);
    }
  });
});

describe('generatePassword, passphrase', () => {
  const words = new Set(PASSPHRASE_WORDS);

  it('joins the asked number of list words with the separator', () => {
    const value = generatePassword(options({ mode: 'passphrase', words: 7, separator: '.' }));
    const parts = value.split('.');
    expect(parts).toHaveLength(7);
    for (const part of parts) expect(words.has(part)).toBe(true);
  });

  it('capitalizes and adds one digit when asked', () => {
    for (let i = 0; i < RUNS; i++) {
      const value = generatePassword(
        options({ mode: 'passphrase', words: 4, capitalize: true, includeDigit: true }),
      );
      const parts = value.split('-');
      expect(parts).toHaveLength(4);
      expect(value.replace(/[^0-9]/g, '')).toHaveLength(1);
      for (const part of parts) {
        expect(part).toMatch(/^[A-Z][a-z]+[0-9]?$/);
        expect(words.has(part.replace(/[0-9]/, '').toLowerCase())).toBe(true);
      }
    }
  });
});

describe('word list', () => {
  it('has 1024 distinct short lowercase words', () => {
    expect(PASSPHRASE_WORDS).toHaveLength(1024);
    expect(new Set(PASSPHRASE_WORDS).size).toBe(PASSPHRASE_WORDS.length);
    for (const word of PASSPHRASE_WORDS) expect(word).toMatch(/^[a-z]{3,8}$/);
  });
});

describe('estimateStrength', () => {
  it('counts the alphabet for a generated password', () => {
    const all = estimateStrength('', options({ length: 20 }));
    expect(all.bits).toBeCloseTo(20 * Math.log2(94));
    expect(all.label).toBe('Very strong');
    expect(estimateStrength('', options({ length: 8, letters: false, symbols: false })).label).toBe(
      'Weak',
    );
  });

  it('counts words and the extra digit for a passphrase', () => {
    expect(estimateStrength('', options({ mode: 'passphrase', words: 5 })).bits).toBe(50);
    expect(estimateStrength('', options({ mode: 'passphrase', words: 5 })).label).toBe('Fair');
    expect(estimateStrength('', options({ mode: 'passphrase', words: 6 })).label).toBe('Strong');
    const withDigit = estimateStrength(
      '',
      options({ mode: 'passphrase', words: 4, includeDigit: true }),
    );
    expect(withDigit.bits).toBeCloseTo(40 + Math.log2(10) + Math.log2(4));
  });

  it('estimates a typed password from its characters', () => {
    expect(estimateStrength('').label).toBe('Weak');
    expect(estimateStrength('password').label).toBe('Weak');
    expect(estimateStrength('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa').bits).toBeCloseTo(Math.log2(26));
    expect(estimateStrength('Ab3$').label).toBe('Weak');
    expect(estimateStrength('Tr0ub4dor&3x').label).toBe('Strong');
    expect(estimateStrength('correct-horse-battery-staple-x9Q!').label).toBe('Very strong');
  });
});

describe('typed passphrases', () => {
  it('rates words from the list as a passphrase, not by their letters', () => {
    const words = PASSPHRASE_WORDS.slice(0, 6).join('-');
    const bits = 6 * Math.log2(PASSPHRASE_WORDS.length);
    expect(estimateStrength(words).bits).toBeCloseTo(bits);
    expect(estimateStrength(words.toUpperCase().replaceAll('-', ' ')).bits).toBeCloseTo(bits);
    expect(estimateStrength(`${words}7`).bits).toBeGreaterThan(bits);
    expect(estimateStrength('notalistword-another').bits).not.toBeCloseTo(
      2 * Math.log2(PASSPHRASE_WORDS.length),
    );
  });
});
