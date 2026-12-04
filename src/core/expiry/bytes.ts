/**
 * Small byte helpers shared by expiry reading and recognition. Browser-safe: no Node `Buffer`,
 * and nothing newer than ES2024 (no `Uint8Array.fromBase64`).
 */

/** Bytes as UTF-8 text, or undefined when they aren't valid UTF-8 (a binary file). */
export function utf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Standard or URL-safe base64 (padding optional) to bytes; undefined when it isn't base64. */
export function base64ToBytes(text: string): Uint8Array | undefined {
  const clean = text
    .replaceAll(/\s/g, '')
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(clean)) return undefined;
  try {
    const binary = atob(clean);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return undefined;
  }
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.length <= bytes.length && prefix.every((b, i) => bytes[i] === b);
}

export function contains(haystack: Uint8Array, needle: readonly number[]): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** A copy in a fresh `ArrayBuffer`, as pkijs, asn1js and WebCrypto want. */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(out).set(bytes);
  return out;
}

/** The DER body of every `-----BEGIN <label>-----` block in `text`, in order. */
export function pemBlocks(text: string, label: string): Uint8Array[] {
  const begin = `-----BEGIN ${label}-----`;
  const end = `-----END ${label}-----`;
  const out: Uint8Array[] = [];
  let at = text.indexOf(begin);
  while (at >= 0) {
    const start = at + begin.length;
    const stop = text.indexOf(end, start);
    if (stop < 0) break;
    const der = base64ToBytes(text.slice(start, stop));
    if (der) out.push(der);
    at = text.indexOf(begin, stop + end.length);
  }
  return out;
}

/** The first PEM block whose label ends with `label` (`PRIVATE KEY` finds `EC PRIVATE KEY`). */
export function pemBodyEndingWith(text: string, label: string): Uint8Array | undefined {
  const match = new RegExp(`-----BEGIN ([A-Z0-9 ]*${label})-----`).exec(text);
  return match?.[1] ? pemBlocks(text, match[1])[0] : undefined;
}

/** A plain JSON object (not an array). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Text parsed as a JSON object, or undefined when it isn't one. */
export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** A string property, or undefined when it's missing or not a string. */
export function stringProp(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const prop = value[key];
  return typeof prop === 'string' ? prop : undefined;
}

/** A big-endian reader over bytes; every read returns undefined past the end. */
export class Reader {
  at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  get remaining(): number {
    return this.bytes.length - this.at;
  }

  take(n: number): Uint8Array | undefined {
    if (n < 0 || this.at + n > this.bytes.length) return undefined;
    const out = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }

  u8(): number | undefined {
    return this.take(1)?.[0];
  }

  u16(): number | undefined {
    const b = this.take(2);
    return b ? new DataView(b.buffer, b.byteOffset, 2).getUint16(0) : undefined;
  }

  u32(): number | undefined {
    const b = this.take(4);
    return b ? new DataView(b.buffer, b.byteOffset, 4).getUint32(0) : undefined;
  }

  u64(): bigint | undefined {
    const b = this.take(8);
    return b ? new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0) : undefined;
  }

  /** An SSH string or mpint: a 32-bit length, then that many bytes. */
  sshString(): Uint8Array | undefined {
    const len = this.u32();
    return len === undefined ? undefined : this.take(len);
  }
}
