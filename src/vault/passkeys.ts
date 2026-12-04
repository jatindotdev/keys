import { Decrypter, Encrypter, webauthn } from 'age-encryption';

import { crockford, fromBase64Url, ownBytes, toBase64Url } from './encoding';

/**
 * Passkeys (WebAuthn PRF) as unlock slots. Runs on the page: WebAuthn isn't
 * available in workers.
 *
 * Each passkey slot is a small age file, `keys/<slotId>.age`, holding the vault
 * identity encrypted with typage's fido2prf recipient. typage does the age side
 * (stanza format, key derivation, file-key wrapping); this module replaces only
 * typage's WebAuthn call, by overriding the protected `getCredential(nonce)` of
 * `WebAuthnRecipient` / `WebAuthnIdentity`. typage's own call has no timeout or
 * `AbortSignal`, which leaves an open prompt nothing can close, and it can't say
 * which passkey the person picked. Ours passes a signal and reports the pick.
 *
 * This leans on typage 0.3.1 internals (the method name and the PRF salt layout
 * in `prfSalts`); `passkeys.test.ts` checks both against typage's own recipient,
 * so an upgrade that changes them fails the tests rather than the vault.
 *
 * A slot's id is derived from its passkey's credential id (`slotIdForCredential`),
 * so after any prompt we know which slot file the chosen passkey opens. Unlock on
 * a device that has used the passkey before (it has a hint) is one prompt. On a
 * new device the first prompt lets the person pick any passkey; if it belongs to
 * another slot, a second prompt asks for that passkey alone against its file.
 */

/** The production relying party. Passkeys made for it work only on that host. */
export const PRODUCTION_RP_ID = 'keys.jatinkumar.dev';

/** Hosts where development passkeys are bound to the page's own hostname. */
const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set(['localhost']);

export function rpIdFor(hostname: string | undefined): string {
  return hostname !== undefined && LOCAL_HOSTNAMES.has(hostname) ? hostname : PRODUCTION_RP_ID;
}

/**
 * The relying party id for this page, passed explicitly to every WebAuthn call so
 * a preview hostname can't silently mint passkeys for itself.
 */
export const RP_ID = rpIdFor(typeof location === 'undefined' ? undefined : location.hostname);

/** The site name passkey managers show next to the passkey. */
const RP_NAME = 'Keys';

/** How long a prompt may stay open before it's closed for the person. */
export const PASSKEY_TIMEOUT_MS = 120_000;

const USER_ID_BYTES = 16;
const CHALLENGE_BYTES = 32;
const SLOT_ID_BYTES = 16;

/** typage's stanza label, which also seeds its PRF salts. */
const PRF_LABEL = 'age-encryption.org/fido2prf';
const PRF_FIRST = 0x01;
const PRF_SECOND = 0x02;

/** Any algorithm will do: the public key is never used, only PRF. */
const ALGORITHMS: PublicKeyCredentialParameters[] = [
  { type: 'public-key', alg: -8 },
  { type: 'public-key', alg: -7 },
  { type: 'public-key', alg: -257 },
];

/** One passkey as an unlock slot. */
export interface PasskeyRef {
  slotId: string;
  /** base64url. */
  credentialId: string;
  transports: AuthenticatorTransport[];
}

/** The prompt was closed, cancelled with `cancelPasskey()`, or timed out. */
export class PasskeyCancelledError extends Error {
  override name = 'PasskeyCancelledError';
  constructor() {
    super('The passkey prompt was closed.');
  }
}

/** The browser or authenticator can't do PRF, which unlocking needs. */
export class PasskeyUnsupportedError extends Error {
  override name = 'PasskeyUnsupportedError';
  constructor() {
    super(
      "This passkey can't unlock Keys. It needs PRF support (macOS 15 or later, Chrome 132 or later).",
    );
  }
}

/** The chosen passkey has no slot in this vault. */
export class WrongPasskeyError extends Error {
  override name = 'WrongPasskeyError';
  constructor() {
    super("That passkey doesn't open this vault.");
  }
}

/** What the session needs from passkeys; `WebAuthnPasskeys` is the real one, tests fake it. */
export interface Passkeys {
  /** Makes a new passkey (one prompt). */
  create(label: string, signal: AbortSignal): Promise<PasskeyRef>;
  /** Encrypts `secret` to the passkey (one prompt). */
  wrap(ref: PasskeyRef, secret: string, signal: AbortSignal): Promise<Uint8Array>;
  /**
   * Opens one of `slots` (slot id to slot file) with whichever passkey the person
   * picks, preferring `known` passkeys this device has used.
   */
  unwrap(
    slots: ReadonlyMap<string, Uint8Array>,
    known: readonly PasskeyRef[],
    signal: AbortSignal,
  ): Promise<{ secret: string; ref: PasskeyRef }>;
}

/** The slot id for a passkey: the first 16 bytes of SHA-256 of its credential id. */
export async function slotIdForCredential(credentialId: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', ownBytes(credentialId)));
  return crockford(digest.slice(0, SLOT_ID_BYTES));
}

/** typage's PRF inputs for a stanza nonce: the label, a 1 or 2, then the nonce. */
function prfSalts(nonce: Uint8Array): AuthenticationExtensionsPRFValues {
  const label = new TextEncoder().encode(PRF_LABEL);
  const salt = (tag: number) => {
    const out = new Uint8Array(label.length + 1 + nonce.length);
    out.set(label, 0);
    out[label.length] = tag;
    out.set(nonce, label.length + 1);
    return out;
  };
  return { first: salt(PRF_FIRST), second: salt(PRF_SECOND) };
}

/** Thrown from inside a prompt when the chosen passkey belongs to another slot. */
class OtherSlotChosen extends Error {
  constructor(readonly ref: PasskeyRef) {
    super('Another slot was chosen.');
  }
}

type PrfPrompt = (nonce: Uint8Array) => Promise<AuthenticationExtensionsPRFValues>;

class PromptedRecipient extends webauthn.WebAuthnRecipient {
  constructor(private readonly prompt: PrfPrompt) {
    super();
  }
  protected override getCredential(nonce: Uint8Array) {
    return this.prompt(nonce);
  }
}

class PromptedIdentity extends webauthn.WebAuthnIdentity {
  constructor(private readonly prompt: PrfPrompt) {
    super();
  }
  protected override getCredential(nonce: Uint8Array) {
    return this.prompt(nonce);
  }
}

function isPromptClosed(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === 'AbortError' ||
      error.name === 'NotAllowedError' ||
      error.name === 'TimeoutError')
  );
}

/** Checked by shape, not `instanceof`, so a test double counts too. */
function isPublicKeyCredential(value: Credential | null): value is PublicKeyCredential {
  return (
    value !== null &&
    'rawId' in value &&
    value.rawId instanceof ArrayBuffer &&
    'getClientExtensionResults' in value &&
    typeof value.getClientExtensionResults === 'function'
  );
}

const TRANSPORTS: ReadonlySet<string> = new Set([
  'ble',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
]);

function isTransport(value: string): value is AuthenticatorTransport {
  return TRANSPORTS.has(value);
}

function hasTransports(
  response: AuthenticatorResponse,
): response is AuthenticatorAttestationResponse {
  return 'getTransports' in response && typeof response.getTransports === 'function';
}

/** The transports a new passkey reports, as a hint for later prompts. */
function transportsOf(response: AuthenticatorResponse): AuthenticatorTransport[] {
  return hasTransports(response) ? response.getTransports().filter(isTransport) : [];
}

export interface WebAuthnPasskeysOptions {
  rpId?: string;
  /** The WebAuthn entry point; injectable for tests. */
  credentials?: () => Pick<CredentialsContainer, 'create' | 'get'>;
}

export class WebAuthnPasskeys implements Passkeys {
  private readonly rpId: string;
  private readonly credentials: () => Pick<CredentialsContainer, 'create' | 'get'>;

  constructor(options: WebAuthnPasskeysOptions = {}) {
    this.rpId = options.rpId ?? RP_ID;
    this.credentials = options.credentials ?? (() => navigator.credentials);
  }

  private withTimeout(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, AbortSignal.timeout(PASSKEY_TIMEOUT_MS)]);
  }

  async create(label: string, signal: AbortSignal): Promise<PasskeyRef> {
    let credential: Credential | null;
    try {
      credential = await this.credentials().create({
        publicKey: {
          rp: { name: RP_NAME, id: this.rpId },
          user: {
            id: crypto.getRandomValues(new Uint8Array(USER_ID_BYTES)),
            name: label,
            displayName: label,
          },
          pubKeyCredParams: ALGORITHMS,
          authenticatorSelection: {
            residentKey: 'required',
            requireResidentKey: true,
            userVerification: 'required',
          },
          extensions: { prf: {} },
          challenge: crypto.getRandomValues(new Uint8Array(CHALLENGE_BYTES)),
          timeout: PASSKEY_TIMEOUT_MS,
        },
        signal: this.withTimeout(signal),
      });
    } catch (error) {
      if (isPromptClosed(error)) throw new PasskeyCancelledError();
      throw error;
    }
    if (!isPublicKeyCredential(credential)) throw new PasskeyCancelledError();
    if (!credential.getClientExtensionResults().prf?.enabled) throw new PasskeyUnsupportedError();
    const rawId = new Uint8Array(credential.rawId);
    return {
      slotId: await slotIdForCredential(rawId),
      credentialId: toBase64Url(rawId),
      transports: transportsOf(credential.response),
    };
  }

  /**
   * A PRF prompt limited to `allow` (any passkey for the site when empty). When
   * `expectedSlot` is set and the person picks a passkey of another slot, it
   * throws `OtherSlotChosen` instead of returning that passkey's PRF output.
   */
  private prompt(
    allow: readonly PasskeyRef[],
    expectedSlot: string | undefined,
    signal: AbortSignal,
    onChosen?: (ref: PasskeyRef) => void,
  ): PrfPrompt {
    return async (nonce) => {
      let assertion: Credential | null;
      try {
        assertion = await this.credentials().get({
          publicKey: {
            allowCredentials: allow.map((ref) => ({
              type: 'public-key' as const,
              id: fromBase64Url(ref.credentialId),
              transports: ref.transports,
            })),
            challenge: crypto.getRandomValues(new Uint8Array(CHALLENGE_BYTES)),
            extensions: { prf: { eval: prfSalts(nonce) } },
            userVerification: 'required',
            rpId: this.rpId,
            timeout: PASSKEY_TIMEOUT_MS,
          },
          signal: this.withTimeout(signal),
        });
      } catch (error) {
        if (isPromptClosed(error)) throw new PasskeyCancelledError();
        throw error;
      }
      if (!isPublicKeyCredential(assertion)) throw new PasskeyCancelledError();
      const pk = assertion;
      const rawId = new Uint8Array(pk.rawId);
      const credentialId = toBase64Url(rawId);
      const ref: PasskeyRef = {
        slotId: await slotIdForCredential(rawId),
        credentialId,
        transports: allow.find((r) => r.credentialId === credentialId)?.transports ?? [],
      };
      if (expectedSlot !== undefined && ref.slotId !== expectedSlot) throw new OtherSlotChosen(ref);
      onChosen?.(ref);
      const results = pk.getClientExtensionResults().prf?.results;
      if (!results) throw new PasskeyUnsupportedError();
      return results;
    };
  }

  async wrap(ref: PasskeyRef, secret: string, signal: AbortSignal): Promise<Uint8Array> {
    const e = new Encrypter();
    e.addRecipient(new PromptedRecipient(this.prompt([ref], ref.slotId, signal)));
    try {
      return await e.encrypt(secret);
    } catch (error) {
      if (error instanceof OtherSlotChosen) throw new WrongPasskeyError();
      throw error;
    }
  }

  /** Decrypts a slot file with one prompt; returns the secret and the passkey picked. */
  private async open(
    file: Uint8Array,
    allow: readonly PasskeyRef[],
    slotId: string,
    signal: AbortSignal,
  ): Promise<{ secret: string; ref: PasskeyRef }> {
    let chosen: PasskeyRef | undefined;
    const d = new Decrypter();
    d.addIdentity(
      new PromptedIdentity(
        this.prompt(allow, slotId, signal, (ref) => {
          chosen = ref;
        }),
      ),
    );
    let secret: string;
    try {
      secret = await d.decrypt(file, 'text');
    } catch (error) {
      if (
        error instanceof OtherSlotChosen ||
        error instanceof PasskeyCancelledError ||
        error instanceof PasskeyUnsupportedError
      ) {
        throw error;
      }
      throw new WrongPasskeyError();
    }
    if (!chosen) throw new WrongPasskeyError();
    return { secret, ref: chosen };
  }

  async unwrap(
    slots: ReadonlyMap<string, Uint8Array>,
    known: readonly PasskeyRef[],
    signal: AbortSignal,
  ): Promise<{ secret: string; ref: PasskeyRef }> {
    const usable = known.filter((ref) => slots.has(ref.slotId));
    const [firstSlot] = slots.keys();
    const target = usable[0]?.slotId ?? firstSlot;
    const file = target === undefined ? undefined : slots.get(target);
    if (target === undefined || !file) throw new WrongPasskeyError();
    try {
      return await this.open(file, usable, target, signal);
    } catch (error) {
      if (!(error instanceof OtherSlotChosen)) throw error;
      const other = slots.get(error.ref.slotId);
      if (!other) throw new WrongPasskeyError();
      return this.open(other, [error.ref], error.ref.slotId, signal);
    }
  }
}
