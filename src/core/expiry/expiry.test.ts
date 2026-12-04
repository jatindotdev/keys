import { describe, expect, it } from 'vitest';

import { checkKeystore, readExpiry } from '.';
import { jwtExpiry, sshValidBefore } from '.';
import { base64ToBytes } from './bytes';
import { jksCertificates, openPkcs12 } from './keystore';
import {
  makeCertificate,
  makeJks,
  makeJwt,
  makePkcs12,
  makeSshCertificateLine,
  privateKeyPem,
} from './test-fixtures';

const SOON = new Date('2027-03-01T12:00:00Z');
const LATER = new Date('2028-06-01T12:00:00Z');
const enc = new TextEncoder();

describe('certificates', () => {
  it('reads the earliest notAfter from PEM fields and DER files', async () => {
    const a = await makeCertificate('a.example', LATER);
    const b = await makeCertificate('b.example', SOON);
    const result = await readExpiry(
      'tls.certificate',
      {},
      { 'chain.pem': enc.encode(a.pem), 'b.der': b.der },
    );
    expect(result).toEqual({ ok: true, date: SOON, source: 'certificate' });
  });

  it('says nothing was found without a certificate', async () => {
    const result = await readExpiry('tls.certificate', { domains: 'x' }, {});
    expect(result).toMatchObject({
      ok: false,
      reason: 'nothing-found',
      message: "Keys couldn't find an expiry date in this credential. Give a date instead.",
    });
  });
});

describe('pkcs12', () => {
  it('opens the bundle with its password', async () => {
    const cert = await makeCertificate('bundle.example', SOON);
    const p12 = await makePkcs12(cert, 'hunter2');
    expect(await readExpiry('pkcs12', { password: 'hunter2' }, { 'b.p12': p12 })).toEqual({
      ok: true,
      date: SOON,
      source: 'certificate',
    });
  });

  it('asks for a missing password and refuses a wrong one', async () => {
    const cert = await makeCertificate('bundle.example', SOON);
    const p12 = await makePkcs12(cert, 'hunter2');
    expect(await readExpiry('pkcs12', {}, { 'b.p12': p12 })).toMatchObject({
      reason: 'needs-password',
      message: 'Add the password first. Keys needs it to read the expiry date.',
    });
    expect(await readExpiry('pkcs12', { password: 'nope' }, { 'b.p12': p12 })).toMatchObject({
      reason: 'wrong-password',
      message: "The password doesn't open this file, so Keys can't read the expiry date.",
    });
  });

  it('lists aliases and checks a PKCS12 keystore', async () => {
    const cert = await makeCertificate('upload', SOON);
    const p12 = await makePkcs12(cert, 'store', 'upload');
    expect(await checkKeystore(p12, 'store')).toEqual({ result: 'opens', aliases: ['upload'] });
    expect(await checkKeystore(p12, 'wrong')).toEqual({ result: 'wrong-password' });
    const opened = await openPkcs12(p12, 'store');
    expect(opened.result === 'opened' && opened.keys.length).toBe(1);
    const read = await readExpiry(
      'android.keystore',
      { store_password: 'store', key_alias: 'upload' },
      { 'u.keystore': p12 },
    );
    expect(read).toEqual({ ok: true, date: SOON, source: 'certificate' });
  });
});

describe('jks', () => {
  it('reads certificates without a password and checks one when given', async () => {
    const early = await makeCertificate('early', SOON);
    const late = await makeCertificate('late', LATER);
    const jks = await makeJks(
      [
        { alias: 'upload', der: late.der },
        { alias: 'other', der: early.der },
      ],
      'storepw',
    );
    expect(jksCertificates(jks)?.map((e) => e.alias)).toEqual(['upload', 'other']);
    expect(await readExpiry('android.keystore', {}, { 'k.jks': jks })).toMatchObject({
      ok: true,
      date: SOON,
    });
    expect(
      await readExpiry('android.keystore', { key_alias: 'upload' }, { 'k.jks': jks }),
    ).toMatchObject({ ok: true, date: LATER });
    expect(
      await readExpiry('android.keystore', { store_password: 'bad' }, { 'k.jks': jks }),
    ).toMatchObject({
      reason: 'wrong-password',
      message: "The store password doesn't open this file, so Keys can't read the expiry date.",
    });
    expect(await checkKeystore(jks, 'storepw')).toEqual({
      result: 'opens',
      aliases: ['other', 'upload'],
    });
    expect(await checkKeystore(jks, 'bad')).toEqual({ result: 'wrong-password' });
  });
});

describe('ssh certificates', () => {
  it('reads valid before, and forever as never', async () => {
    const line = makeSshCertificateLine(SOON);
    expect(await readExpiry('ssh.key', {}, { 'id-cert.pub': enc.encode(line) })).toEqual({
      ok: true,
      date: SOON,
      source: 'ssh-cert',
    });
    const forever = await readExpiry(
      'ssh.key',
      {},
      { 'id-cert.pub': enc.encode(makeSshCertificateLine('forever')) },
    );
    expect(forever).toMatchObject({ ok: false, reason: 'never' });
    const blob = base64ToBytes(line.split(' ')[1]!)!;
    expect(sshValidBefore(blob.subarray(0, 20))).toBeUndefined();
  });
});

describe('gpg', () => {
  it('reads the primary key expiry, and none as never', async () => {
    const openpgp = await import('openpgp');
    const expiresIn = 86_400 * 30;
    const { privateKey } = await openpgp.generateKey({
      userIDs: [{ name: 'Test', email: 'test@example.com' }],
      keyExpirationTime: expiresIn,
      format: 'armored',
    });
    const result = await readExpiry('gpg.key', {}, { 'key.asc': enc.encode(privateKey) });
    const key = await openpgp.readKey({ armoredKey: privateKey });
    expect(result).toEqual({
      ok: true,
      date: new Date(key.getCreationTime().getTime() + expiresIn * 1000),
      source: 'gpg',
    });
    const forever = await openpgp.generateKey({ userIDs: [{ name: 'T' }], format: 'armored' });
    expect(
      await readExpiry('gpg.key', {}, { 'k.asc': enc.encode(forever.privateKey) }),
    ).toMatchObject({ reason: 'never' });
  }, 20_000);
});

describe('jwt', () => {
  it('reads exp from a JWT token, dropping a fraction', async () => {
    const token = makeJwt({ sub: 'x', exp: 1_800_000_000.75 });
    expect(await readExpiry('token', { value: token }, {})).toEqual({
      ok: true,
      date: new Date(1_800_000_000_000),
      source: 'jwt',
    });
  });

  it('finds nothing in other values', () => {
    expect(jwtExpiry('sk_live_abc')).toBeUndefined();
    expect(jwtExpiry(makeJwt({ sub: 'x' }))).toBeUndefined();
    expect(jwtExpiry(makeJwt({ exp: 1 }, { typ: 'JWT' }))).toBeUndefined();
    expect(jwtExpiry('a.b.c')).toBeUndefined();
  });
});

describe('kinds without a read date', () => {
  it('says the kind has no date to read', async () => {
    expect(await readExpiry('login', {}, {})).toEqual({
      ok: false,
      reason: 'not-readable',
      message: "Keys can't read an expiry date from Login. Give a date instead.",
    });
    expect(await readExpiry('custom:abc', {}, {})).toMatchObject({ reason: 'not-readable' });
  });

  it('ignores a PEM key that is not a certificate', async () => {
    const cert = await makeCertificate('x', SOON);
    expect(
      await readExpiry('tls.certificate', { key: await privateKeyPem(cert.keys) }, {}),
    ).toMatchObject({ reason: 'nothing-found' });
  });
});
