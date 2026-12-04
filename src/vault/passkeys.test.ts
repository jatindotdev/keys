import { Decrypter, Encrypter, webauthn } from 'age-encryption';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toBase64Url } from './encoding';
import {
  PasskeyCancelledError,
  type PasskeyRef,
  PRODUCTION_RP_ID,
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
  readonly creds: { rawId: Uint8Array<ArrayBuffer>; secret: CryptoKey }[] = [];
  readonly requests: CredentialRequestOptions[] = [];
  pick = 0;
  prf = true;

  private async hmac(key: CryptoKey, salt: BufferSource) {
    return crypto.subtle.sign('HMAC', key, salt);
  }

  readonly container = {
    create: async () => {
      const rawId = crypto.getRandomValues(new Uint8Array(20));
      const secret = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, [
        'sign',
      ]);
      this.creds.push({ rawId, secret });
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
      const pool =
        allow.length === 0
          ? this.creds
          : this.creds.filter((c) =>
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

function setup() {
  const auth = new FakeAuthenticator();
  const passkeys = new WebAuthnPasskeys({ rpId: 'localhost', credentials: () => auth.container });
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

describe('rpIdFor', () => {
  it('uses the hostname on localhost and the production id elsewhere', () => {
    expect(rpIdFor('localhost')).toBe('localhost');
    expect(rpIdFor('keys.jatinkumar.dev')).toBe(PRODUCTION_RP_ID);
    expect(rpIdFor('preview.workers.dev')).toBe(PRODUCTION_RP_ID);
    expect(rpIdFor(undefined)).toBe(PRODUCTION_RP_ID);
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

  it("matches typage's own fido2prf recipient and identity", async () => {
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
