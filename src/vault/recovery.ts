/**
 * The recovery key: the passphrase for `keys/recovery.age` (age's scrypt mode).
 *
 * Format: 28 characters from a 32-letter alphabet, in 7 groups of 4 joined by
 * dashes, e.g. `K7QM-2XRA-...`. That's 140 random bits (5 per character). The
 * alphabet is A–Z and 2–9 without I and O, so nothing reads as 0/O or 1/I.
 *
 * The `age` CLI uses a passphrase byte for byte, so the stored form is exactly
 * what's printed: capitals with dashes. The app normalises what's typed back
 * (case, spaces, any kind of dash or none) to that form; someone using the CLI types it as
 * printed. CLI recovery is `age -d -o id.txt keys/recovery.age`, then
 * `age -d -i id.txt vault/<n>.age`.
 */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RECOVERY_KEY_CHARS = 28;
const GROUP = 4;
/** 256 is a multiple of the alphabet's 32, so masking a random byte has no bias. */
const ALPHABET_MASK = ALPHABET.length - 1;

export function generateRecoveryKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(RECOVERY_KEY_CHARS));
  return group(Array.from(bytes, (b) => ALPHABET[b & ALPHABET_MASK]).join(''));
}

function group(chars: string): string {
  const groups: string[] = [];
  for (let i = 0; i < chars.length; i += GROUP) groups.push(chars.slice(i, i + GROUP));
  return groups.join('-');
}

/**
 * What's ignored in a typed or pasted key: every kind of space and dash, since notes and
 * documents turn a hyphen into a longer dash. The minus sign, the soft hyphen, the zero-width
 * space and the word joiner aren't in Unicode's own dash and space groups.
 */
const SEPARATORS = /[\s\p{Pd}\u2212\u00AD\u200B\u2060]/gu;

/** The characters of what someone typed: capitals, without spaces and dashes. */
export function typedCharacters(typed: string): string {
  return typed.toUpperCase().replaceAll(SEPARATORS, '');
}

/**
 * The printed form of what someone typed, or undefined when it can't be a
 * recovery key (wrong length or a letter outside the alphabet).
 */
export function normalizeRecoveryKey(typed: string): string | undefined {
  const chars = typedCharacters(typed);
  if (chars.length !== RECOVERY_KEY_CHARS) return undefined;
  for (const c of chars) if (!ALPHABET.includes(c)) return undefined;
  return group(chars);
}
