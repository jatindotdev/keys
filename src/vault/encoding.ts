/** Byte encodings the vault needs that the platform doesn't give us in ES2024. */

const CROCKFORD_LOWER = '0123456789abcdefghjkmnpqrstvwxyz';
const BITS_PER_CHAR = 5;
const BITS_PER_BYTE = 8;
const CHAR_MASK = (1 << BITS_PER_CHAR) - 1;
/** Keeps the bit buffer small; it never holds more than 12 unread bits. */
const BUFFER_MASK = 0xffff;

/**
 * Bytes as lowercase Crockford base32, the alphabet `newId()` and the object-name
 * rules in `shared/objects.ts` use. 16 bytes give the 26 characters an id needs.
 */
export function crockford(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = ((value << BITS_PER_BYTE) | byte) & BUFFER_MASK;
    bits += BITS_PER_BYTE;
    while (bits >= BITS_PER_CHAR) {
      out += CROCKFORD_LOWER[(value >>> (bits - BITS_PER_CHAR)) & CHAR_MASK];
      bits -= BITS_PER_CHAR;
    }
  }
  if (bits > 0) out += CROCKFORD_LOWER[(value << (BITS_PER_CHAR - bits)) & CHAR_MASK];
  return out;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCodePoint(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.codePointAt(i) ?? 0;
  return out;
}

/** A copy whose buffer is a plain `ArrayBuffer` of exactly its length, as DOM APIs want. */
export function ownBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
}
