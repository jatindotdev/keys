/**
 * A minimal uncompressed tar (POSIX ustar) writer for the backup download, so
 * `tar -xf` and then the `age` tool can open it with no app. Only regular files,
 * names up to 100 bytes (object names are far shorter), no compression: the
 * contents are age ciphertext and wouldn't shrink.
 */

const BLOCK = 512;
const NAME_LENGTH = 100;
const MODE_OFFSET = 100;
const UID_OFFSET = 108;
const GID_OFFSET = 116;
const SIZE_OFFSET = 124;
const MTIME_OFFSET = 136;
const CHECKSUM_OFFSET = 148;
const CHECKSUM_LENGTH = 8;
const TYPE_OFFSET = 156;
const MAGIC_OFFSET = 257;
const OCTAL_FIELD = 8;
const OCTAL_LONG_FIELD = 12;
const FILE_MODE = 0o600;
const REGULAR_FILE = '0';
/** "ustar" NUL, then version "00". */
const MAGIC = 'ustar\u000000';
const SPACE = 0x20;
const END_BLOCKS = 2;
const OCTAL = 8;
const MS_PER_SECOND = 1000;

export interface TarEntry {
  name: string;
  bytes: Uint8Array;
  modified?: Date;
}

function writeString(block: Uint8Array, offset: number, value: string) {
  block.set(new TextEncoder().encode(value), offset);
}

function writeOctal(block: Uint8Array, offset: number, length: number, value: number) {
  writeString(block, offset, value.toString(OCTAL).padStart(length - 1, '0'));
}

function header(entry: TarEntry): Uint8Array {
  const name = new TextEncoder().encode(entry.name);
  if (name.length > NAME_LENGTH) throw new Error('A backup file name is too long for tar.');
  const out = new Uint8Array(BLOCK);
  out.set(name, 0);
  writeOctal(out, MODE_OFFSET, OCTAL_FIELD, FILE_MODE);
  writeOctal(out, UID_OFFSET, OCTAL_FIELD, 0);
  writeOctal(out, GID_OFFSET, OCTAL_FIELD, 0);
  writeOctal(out, SIZE_OFFSET, OCTAL_LONG_FIELD, entry.bytes.length);
  const mtime = Math.floor((entry.modified ?? new Date(0)).getTime() / MS_PER_SECOND);
  writeOctal(out, MTIME_OFFSET, OCTAL_LONG_FIELD, mtime);
  writeString(out, TYPE_OFFSET, REGULAR_FILE);
  writeString(out, MAGIC_OFFSET, MAGIC);
  // The checksum is summed with its own field read as spaces.
  out.fill(SPACE, CHECKSUM_OFFSET, CHECKSUM_OFFSET + CHECKSUM_LENGTH);
  let sum = 0;
  for (const byte of out) sum += byte;
  writeString(
    out,
    CHECKSUM_OFFSET,
    `${sum.toString(OCTAL).padStart(CHECKSUM_LENGTH - 2, '0')}\u0000 `,
  );
  return out;
}

/** The archive's bytes, padded to whole blocks and ended with two empty blocks. */
export function tar(entries: TarEntry[]): Uint8Array<ArrayBuffer> {
  const padded = (n: number) => Math.ceil(n / BLOCK) * BLOCK;
  const total =
    entries.reduce((n, e) => n + BLOCK + padded(e.bytes.length), 0) + END_BLOCKS * BLOCK;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const entry of entries) {
    out.set(header(entry), offset);
    offset += BLOCK;
    out.set(entry.bytes, offset);
    offset += padded(entry.bytes.length);
  }
  return out;
}
