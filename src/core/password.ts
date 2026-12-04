import { PASSPHRASE_WORDS } from './password-words';

/**
 * Password generation and strength estimates. Pure: no React, no storage. Randomness comes from
 * `crypto.getRandomValues` unless a test injects its own source.
 */

export type PasswordMode = 'characters' | 'passphrase';

/**
 * Everything the generator can be asked for. Both modes' settings live in one object so switching mode
 * and back keeps what was chosen.
 */
export interface PasswordOptions {
  mode: PasswordMode;
  /** Characters mode: exact length, clamped to `PASSWORD_LENGTH_MIN`..`PASSWORD_LENGTH_MAX`. */
  length: number;
  letters: boolean;
  digits: boolean;
  symbols: boolean;
  /** Drops characters that read alike in many fonts (`LOOK_ALIKES`). */
  avoidLookAlikes: boolean;
  /** Passphrase mode: word count, clamped to `PASSPHRASE_WORDS_MIN`..`PASSPHRASE_WORDS_MAX`. */
  words: number;
  separator: string;
  /** Capitalizes each word's first letter. Adds no entropy; it only satisfies sites that ask for capitals. */
  capitalize: boolean;
  /** Appends one random digit to one random word, for sites that ask for a number. */
  includeDigit: boolean;
}

export const PASSWORD_LENGTH_MIN = 8;
export const PASSWORD_LENGTH_MAX = 64;
export const PASSWORD_LENGTH_DEFAULT = 20;

export const PASSPHRASE_WORDS_MIN = 3;
export const PASSPHRASE_WORDS_MAX = 10;
/** Six words from the 1024-word list is 60 bits, the "Strong" threshold. */
export const PASSPHRASE_WORDS_DEFAULT = 6;
export const PASSPHRASE_SEPARATOR_DEFAULT = '-';

export const DEFAULT_PASSWORD_OPTIONS: PasswordOptions = {
  mode: 'characters',
  length: PASSWORD_LENGTH_DEFAULT,
  letters: true,
  digits: true,
  symbols: true,
  avoidLookAlikes: false,
  words: PASSPHRASE_WORDS_DEFAULT,
  separator: PASSPHRASE_SEPARATOR_DEFAULT,
  capitalize: false,
  includeDigit: false,
};

const LOWERCASE = 'abcdefghijklmnopqrstuvwxyz';
const UPPERCASE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
/** Every printable ASCII symbol. */
const SYMBOLS = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
/**
 * Characters that are easy to misread when a password is typed from a screen: zero and the letter O,
 * one and the letters l and I, the bar, the quotes and backtick, and the small punctuation marks.
 */
export const LOOK_ALIKES = '0Oo1lI|`\'".,;:';

/** A uniform random integer in [0, 2^32), the shape `crypto.getRandomValues` fills a `Uint32Array` with. */
export type RandomSource = () => number;

/** 2^32: how many values a Uint32 can take. */
const UINT32_RANGE = 2 ** 32;

/** The default source: one fresh Uint32 from the platform CSPRNG per call. */
export const cryptoRandom: RandomSource = () => {
  const [value = 0] = crypto.getRandomValues(new Uint32Array(1));
  return value;
};

/**
 * A uniform integer in [0, n) without modulo bias. `value % n` alone would favour small results whenever
 * n doesn't divide 2^32, so values at or above the largest multiple of n below 2^32 are rejected and
 * drawn again. At worst (n just over 2^31) about half the draws are rejected; for the small n used here,
 * almost none are.
 */
export function randomIndex(n: number, random: RandomSource = cryptoRandom): number {
  if (!Number.isInteger(n) || n < 1 || n > UINT32_RANGE) {
    throw new RangeError(`randomIndex needs an integer from 1 to 2^32, got ${n}`);
  }
  const limit = UINT32_RANGE - (UINT32_RANGE % n);
  for (;;) {
    const value = random();
    if (value < limit) return value % n;
  }
}

function pick(chars: string, random: RandomSource): string {
  return chars[randomIndex(chars.length, random)] ?? '';
}

/** Fisher-Yates, in place, with the same unbiased index. */
function shuffle(items: string[], random: RandomSource): string[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1, random);
    [items[i], items[j]] = [items[j] ?? '', items[i] ?? ''];
  }
  return items;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function withoutLookAlikes(chars: string, avoid: boolean): string {
  // The alphabets are ASCII, so splitting by UTF-16 unit is splitting by character.
  return avoid
    ? chars
        .split('')
        .filter((char) => !LOOK_ALIKES.includes(char))
        .join('')
    : chars;
}

/**
 * The character classes a characters-mode password must draw from. Letters count as two classes, lower
 * and upper case, so a password with letters always has both. With no class enabled it falls back to
 * letters, so the generator never returns an empty or impossible password.
 */
export function characterClasses(options: PasswordOptions): string[] {
  const avoid = options.avoidLookAlikes;
  const letters = options.letters || (!options.digits && !options.symbols);
  const classes: string[] = [];
  if (letters) {
    classes.push(withoutLookAlikes(LOWERCASE, avoid), withoutLookAlikes(UPPERCASE, avoid));
  }
  if (options.digits) classes.push(withoutLookAlikes(DIGITS, avoid));
  if (options.symbols) classes.push(withoutLookAlikes(SYMBOLS, avoid));
  return classes;
}

function generateCharacters(options: PasswordOptions, random: RandomSource): string {
  const length = clamp(options.length, PASSWORD_LENGTH_MIN, PASSWORD_LENGTH_MAX);
  const classes = characterClasses(options);
  const union = classes.join('');
  const picked = classes.map((alphabet) => pick(alphabet, random));
  while (picked.length < length) picked.push(pick(union, random));
  return shuffle(picked, random).join('');
}

function capitalized(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function generatePassphrase(options: PasswordOptions, random: RandomSource): string {
  const count = clamp(options.words, PASSPHRASE_WORDS_MIN, PASSPHRASE_WORDS_MAX);
  const words = Array.from({ length: count }, () => {
    const word = PASSPHRASE_WORDS[randomIndex(PASSPHRASE_WORDS.length, random)] ?? '';
    return options.capitalize ? capitalized(word) : word;
  });
  if (options.includeDigit) {
    const at = randomIndex(count, random);
    words[at] = `${words[at] ?? ''}${pick(DIGITS, random)}`;
  }
  return words.join(options.separator);
}

/** A new password or passphrase for `options`. Out-of-range lengths and word counts are clamped. */
export function generatePassword(
  options: PasswordOptions,
  random: RandomSource = cryptoRandom,
): string {
  return options.mode === 'passphrase'
    ? generatePassphrase(options, random)
    : generateCharacters(options, random);
}

export type StrengthLabel = 'Weak' | 'Fair' | 'Strong' | 'Very strong';

export interface Strength {
  bits: number;
  label: StrengthLabel;
}

/** Below this many bits a password is Weak; below `FAIR_BELOW_BITS`, Fair; and so on. */
export const WEAK_BELOW_BITS = 40;
export const FAIR_BELOW_BITS = 60;
export const STRONG_BELOW_BITS = 80;

/** A typed password shorter than this has its estimate halved: short passwords fall to guessing lists. */
export const SHORT_PASSWORD_LENGTH = 8;
const SHORT_PASSWORD_PENALTY = 0.5;
/** Pool size assumed for characters outside ASCII letters, digits and symbols (accents, emoji). */
const OTHER_CHARACTER_POOL = 100;

function labelFor(bits: number): StrengthLabel {
  if (bits < WEAK_BELOW_BITS) return 'Weak';
  if (bits < FAIR_BELOW_BITS) return 'Fair';
  if (bits < STRONG_BELOW_BITS) return 'Strong';
  return 'Very strong';
}

/**
 * Entropy of a generated password from the options that made it. Characters: length times log2 of the
 * alphabet (the one-per-class guarantee removes a sliver, ignored here). Passphrase: words times log2 of
 * the list, plus the digit and its position when one is added.
 */
function generatedBits(options: PasswordOptions): number {
  if (options.mode === 'passphrase') {
    const count = clamp(options.words, PASSPHRASE_WORDS_MIN, PASSPHRASE_WORDS_MAX);
    const digit = options.includeDigit ? Math.log2(DIGITS.length) + Math.log2(count) : 0;
    return count * Math.log2(PASSPHRASE_WORDS.length) + digit;
  }
  const length = clamp(options.length, PASSWORD_LENGTH_MIN, PASSWORD_LENGTH_MAX);
  return length * Math.log2(characterClasses(options).join('').length);
}

/**
 * A rough upper estimate for a typed password: length times log2 of the pools its characters come from.
 * It can't see dictionary words or patterns, so it only penalizes the obvious: one repeated character,
 * and anything shorter than `SHORT_PASSWORD_LENGTH`.
 */
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const WORD_SET = new Set(PASSPHRASE_WORDS);

/**
 * A password made of words from the passphrase list (any separator, any case, an optional
 * digit on one word) is rated as a passphrase: words times log2 of the list. Rated by its
 * letters it would look far stronger than it is.
 */
function passphraseBits(password: string): number | undefined {
  const parts = password.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (parts.length < 2) return undefined;
  let digits = 0;
  for (const part of parts) {
    const word = part.toLowerCase().replace(/[0-9]+$/, '');
    if (word !== part.toLowerCase()) digits++;
    if (!WORD_SET.has(word)) return undefined;
  }
  const digitBits = digits > 0 ? Math.log2(DIGITS.length) + Math.log2(parts.length) : 0;
  return parts.length * Math.log2(PASSPHRASE_WORDS.length) + digitBits;
}

function typedBits(password: string): number {
  const asPassphrase = passphraseBits(password);
  if (asPassphrase !== undefined) return asPassphrase;
  // Count what a person sees as one character (an emoji, an accented letter), not UTF-16 units.
  const chars = Array.from(graphemes.segment(password), ({ segment }) => segment);
  if (chars.length === 0) return 0;
  let pool = 0;
  if (/[a-z]/.test(password)) pool += LOWERCASE.length;
  if (/[A-Z]/.test(password)) pool += UPPERCASE.length;
  if (/[0-9]/.test(password)) pool += DIGITS.length;
  if (SYMBOLS.split('').some((symbol) => password.includes(symbol))) pool += SYMBOLS.length;
  // A space is printable ASCII but in none of the classes above.
  if (password.includes(' ')) pool += 1;
  if (/[^\x20-\x7e]/.test(password)) pool += OTHER_CHARACTER_POOL;
  const perChar = Math.log2(pool);
  if (new Set(chars).size === 1) return perChar;
  const bits = chars.length * perChar;
  return chars.length < SHORT_PASSWORD_LENGTH ? bits * SHORT_PASSWORD_PENALTY : bits;
}

/**
 * How strong a password is. Pass the options for a password this module generated, so the estimate is the
 * real entropy; leave them out for a typed one, which gets a rough estimate from its characters.
 */
export function estimateStrength(password: string, options?: PasswordOptions): Strength {
  const bits = options ? generatedBits(options) : typedBits(password);
  return { bits, label: labelFor(bits) };
}
