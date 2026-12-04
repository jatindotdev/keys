/**
 * Telling unlock slot files apart without opening them. The slot's type is also
 * in the vault (`SlotInfo.type`), but a locked app can't read the vault, so it
 * looks at the age header instead: stanza types are plaintext.
 *
 * - Passkey slots carry a `fido2prf` stanza (`passkeys.ts`).
 * - CLI slots carry a `p256tag` stanza: the file is encrypted to an `age1tag1`
 *   recipient, a Secure Enclave P-256 key on one Mac (`cli/enclave.ts`).
 * - The recovery slot is `keys/recovery.age`, a passphrase (`scrypt`) stanza.
 */

/** The age stanza type of a CLI slot. */
export const CLI_STANZA = 'p256tag';

/** The age header's first line. */
const AGE_V1 = 'age-encryption.org/v1';
/** Header lines are short; a stanza line is within this many bytes of the start. */
const HEADER_PEEK_BYTES = 512;

/** The stanza types in an age file's header, read from its first bytes. */
export function stanzaTypes(bytes: Uint8Array): string[] {
  const text = new TextDecoder().decode(bytes.subarray(0, HEADER_PEEK_BYTES));
  const lines = text.split('\n');
  if (lines[0] !== AGE_V1) return [];
  const types: string[] = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith('---')) break;
    if (line.startsWith('-> ')) types.push(line.slice('-> '.length).split(' ')[0] ?? '');
  }
  return types;
}

/** Whether a slot file is a CLI slot (a Secure Enclave key), not a passkey. */
export function isCliSlotFile(bytes: Uint8Array): boolean {
  return stanzaTypes(bytes).includes(CLI_STANZA);
}
