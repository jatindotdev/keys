import { Decrypter, Encrypter, webauthn } from 'age-encryption';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toBase64Url } from './encoding';
import {
  PasskeyCancelledError,
  type PasskeyRef,
  rpIdFor,
  slotIdForCredential,
  WebAuthnPasskeys,
  WrongPasskeyError,
} from './passkeys';

/**
 * A software authenticator: each credential's PRF is HMAC-SHA256 with its own
 * secret. `pick` plays the person choosing a passkey in a discoverable prompt.
 */
class FakeAuthenticator {
  readonly creds: { rawId: Uint8Array<ArrayBuffer>; secret: CryptoKey; rpId: string }[] = [];
  readonly requests: CredentialRequestOptions[] = [];
  pick = 0;
  prf = true;

  private async hmac(key: CryptoKey, salt: BufferSource) {
    return crypto.subtle.sign('HMAC', key, salt);
  }

  readonly container = {
    create: async (options?: CredentialCreationOptions) => {
      const rpId = options!.publicKey!.rp.id!;
      const rawId = crypto.getRandomValues(new Uint8Array(20));
      const secret = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, [
        'sign',
      ]);
      this.creds.push({ rawId, secret, rpId });
      return {
        rawId: rawId.buffer,
        response: { getTransports: () => ['internal'] },
        getClientExtensionResults: () => ({ prf: { enabled: this.prf } }),
      } as unknown as Credential;
    },
    get: async (options?: CredentialRequestOptions) => {
      this.requests.push(options!);
      const publicKey = options!.publicKey!;
      const allow = publicKey.allowCredentials ?? [];
      const forSite = this.creds.filter((c) => c.rpId === publicKey.rpId);
      const pool =
        allow.length === 0
          ? forSite
          : forSite.filter((c) =>
              allow.some(
                (a) => toBase64Url(new Uint8Array(a.id as ArrayBuffer)) === toBase64Url(c.rawId),
              ),
            );
      if (options?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      const cred = allow.length === 0 ? pool[this.pick] : pool[0];
      if (!cred) throw new DOMException('no credential', 'NotAllowedError');
      const salts = publicKey.extensions!.prf!.eval!;
      const results = {
        first: await this.hmac(cred.secret, salts.first),
        second: await this.hmac(cred.secret, salts.second!),
      };
      return {
        rawId: cred.rawId.buffer,
        getClientExtensionResults: () => ({ prf: { results } }),
      } as unknown as Credential;
    },
  };
}

function setup(rpId = 'localhost', auth = new FakeAuthenticator()) {
  const passkeys = new WebAuthnPasskeys({ rpId, credentials: () => auth.container });
  return { auth, passkeys };
}

const signal = () => new AbortController().signal;
const SECRET = 'AGE-SECRET-KEY-1TEST';

async function slotsFor(passkeys: WebAuthnPasskeys, refs: PasskeyRef[]) {
  const slots = new Map<string, Uint8Array>();
  for (const ref of refs) slots.set(ref.slotId, await passkeys.wrap(ref, SECRET, signal()));
  return slots;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The relying party id every passkey made before ids came from the hostname has. */
const EXISTING_RP_ID = 'keys.jatinkumar.dev';

describe('rpIdFor', () => {
  it('is the page hostname, and localhost without a page', () => {
    expect(rpIdFor('localhost')).toBe('localhost');
    expect(rpIdFor('vault.example.com')).toBe('vault.example.com');
    expect(rpIdFor(undefined)).toBe('localhost');
  });

  it('keeps the existing relying party id on the host those passkeys were made on', () => {
    expect(rpIdFor(EXISTING_RP_ID)).toBe(EXISTING_RP_ID);
  });

  it('opens a slot made with the existing relying party id on that host', async () => {
    const { passkeys: before, auth } = setup(EXISTING_RP_ID);
    const ref = await before.create('MacBook', signal());
    const slots = await slotsFor(before, [ref]);

    const { passkeys: after } = setup(rpIdFor(EXISTING_RP_ID), auth);
    auth.requests.length = 0;
    const out = await after.unwrap(slots, [ref], signal());
    expect(out.secret).toBe(SECRET);
    expect(auth.requests[0]!.publicKey!.rpId).toBe(EXISTING_RP_ID);

    const { passkeys: elsewhere } = setup(rpIdFor('vault.example.com'), auth);
    await expect(elsewhere.unwrap(slots, [ref], signal())).rejects.toThrow(PasskeyCancelledError);
  });
});

describe('WebAuthnPasskeys', () => {
  it('derives the slot id from the credential id', async () => {
    const { passkeys, auth } = setup();
    const ref = await passkeys.create('MacBook', signal());
    expect(ref.slotId).toBe(await slotIdForCredential(auth.creds[0]!.rawId));
    expect(ref.slotId).toMatch(/^[0-9a-hjkmnp-tv-z]{26}$/);
    expect(ref.transports).toEqual(['internal']);
  });

  it('refuses an authenticator without PRF', async () => {
    const { passkeys, auth } = setup();
    auth.prf = false;
    await expect(passkeys.create('Old key', signal())).rejects.toThrow(/PRF/);
  });

  it('wraps and unwraps with one prompt each on a device with a hint', async () => {
    const { passkeys, auth } = setup();
    const ref = await passkeys.create('MacBook', signal());
    const slots = await slotsFor(passkeys, [ref]);
    auth.requests.length = 0;
    const out = await passkeys.unwrap(slots, [ref], signal());
    expect(out.secret).toBe(SECRET);
    expect(out.ref.slotId).toBe(ref.slotId);
    expect(auth.requests).toHaveLength(1);
    expect(auth.requests[0]!.publicKey!.rpId).toBe('localhost');
    expect(auth.requests[0]!.publicKey!.allowCredentials).toHaveLength(1);
  });

  it('needs one prompt on a new device when the first slot is picked', async () => {
    const { passkeys, auth } = setup();
    const refs = [await passkeys.create('A', signal()), await passkeys.create('B', signal())];
    const slots = await slotsFor(passkeys, refs);
    const [firstSlot] = slots.keys();
    auth.pick = refs.findIndex((r) => r.slotId === firstSlot);
    auth.requests.length = 0;
    const out = await passkeys.unwrap(slots, [], signal());
    expect(out.ref.slotId).toBe(firstSlot);
    expect(out.ref.credentialId).toBe(refs[auth.pick]!.credentialId);
    expect(auth.requests).toHaveLength(1);
    expect(auth.requests[0]!.publicKey!.allowCredentials).toEqual([]);
  });

  it('asks a second time, for that passkey only, when another slot was picked', async () => {
    const { passkeys, auth } = setup();
    const refs = [await passkeys.create('A', signal()), await passkeys.create('B', signal())];
    const slots = await slotsFor(passkeys, refs);
    const [firstSlot] = slots.keys();
    auth.pick = refs.findIndex((r) => r.slotId !== firstSlot);
    auth.requests.length = 0;
    const out = await passkeys.unwrap(slots, [], signal());
    expect(out.secret).toBe(SECRET);
    expect(out.ref.slotId).toBe(refs[auth.pick]!.slotId);
    expect(auth.requests).toHaveLength(2);
    expect(auth.requests[1]!.publicKey!.allowCredentials).toHaveLength(1);
  });

  it('says so when the picked passkey has no slot', async () => {
    const { passkeys, auth } = setup();
    const ref = await passkeys.create('A', signal());
    const slots = await slotsFor(passkeys, [ref]);
    await passkeys.create('Unrelated login', signal());
    auth.pick = 1;
    await expect(passkeys.unwrap(slots, [], signal())).rejects.toThrow(WrongPasskeyError);
  });

  it('passes an abort signal and reports a cancelled prompt', async () => {
    const { passkeys, auth } = setup();
    const ref = await passkeys.create('A', signal());
    const slots = await slotsFor(passkeys, [ref]);
    const controller = new AbortController();
    controller.abort();
    await expect(passkeys.unwrap(slots, [ref], controller.signal)).rejects.toThrow(
      PasskeyCancelledError,
    );
    expect(auth.requests.at(-1)!.signal).toBeDefined();
  });

  it('matches typage’s own fido2prf recipient and identity', async () => {
    const { passkeys, auth } = setup();
    vi.stubGlobal('navigator', { credentials: auth.container });
    const identity = await webauthn.createCredential({ keyName: 'typage', rpId: 'localhost' });
    const raw = auth.creds[0]!.rawId;
    const ref: PasskeyRef = {
      slotId: await slotIdForCredential(raw),
      credentialId: toBase64Url(raw),
      transports: [],
    };

    const e = new Encrypter();
    e.addRecipient(new webauthn.WebAuthnRecipient({ identity }));
    const byTypage = await e.encrypt(SECRET);
    const opened = await passkeys.unwrap(new Map([[ref.slotId, byTypage]]), [ref], signal());
    expect(opened.secret).toBe(SECRET);

    const byUs = await passkeys.wrap(ref, SECRET, signal());
    const d = new Decrypter();
    d.addIdentity(new webauthn.WebAuthnIdentity({ identity }));
    expect(await d.decrypt(byUs, 'text')).toBe(SECRET);
  });
});
