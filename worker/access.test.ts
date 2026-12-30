import { generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

import {
  accessCaller,
  callerFromClaims,
  DEV_PERSON,
  DEV_SKIP_IGNORED,
  resetDevSkipWarning,
} from './access';

const TEAM = 'team.cloudflareaccess.com';
const AUD = 'aud-tag';
const config = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
/** Local development: no Access settings, only the skip flag. */
const dev = { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '', DEV_SKIP_ACCESS: '1' };

/** A person's token with no expiry yet, unsigned. */
const unsigned = (issuer = `https://${TEAM}`) =>
  new SignJWT({ email: 'a@b.c' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(issuer)
    .setAudience(AUD);

async function signer() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const sign = (claims: Record<string, unknown>, aud = AUD) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(`https://${TEAM}`)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey);
  return { sign, keys: async () => publicKey };
}

function request(
  token?: string,
  headers: Record<string, string> = {},
  origin = 'https://keys.example',
) {
  return new Request(`${origin}/api/objects`, {
    headers: token ? { 'cf-access-jwt-assertion': token, ...headers } : headers,
  });
}

describe('Access callers', () => {
  it('names a signed-in person by email', async () => {
    const { sign, keys } = await signer();
    const token = await sign({ email: 'me@example.com', type: 'app' });
    expect(await accessCaller(request(token), config, keys)).toEqual({
      kind: 'person',
      email: 'me@example.com',
    });
  });

  it('names a service token by its client id', async () => {
    const { sign, keys } = await signer();
    const token = await sign({ common_name: 'abc.access', type: 'app', sub: '' });
    expect(await accessCaller(request(token), config, keys)).toEqual({
      kind: 'service',
      clientId: 'abc.access',
    });
  });

  it('refuses a missing token, another audience, another signer, or no identity', async () => {
    const { sign, keys } = await signer();
    const other = await signer();
    expect(await accessCaller(request(), config, keys)).toBeUndefined();
    expect(
      await accessCaller(request(await sign({ email: 'a@b.c' }, 'other')), config, keys),
    ).toBeUndefined();
    expect(
      await accessCaller(request(await other.sign({ email: 'a@b.c' })), config, keys),
    ).toBeUndefined();
    expect(await accessCaller(request(await sign({ type: 'app' })), config, keys)).toBeUndefined();
  });

  it('refuses a token signed with another algorithm, even by a key it is given', async () => {
    const { privateKey, publicKey } = await generateKeyPair('ES256');
    const token = await new SignJWT({ email: 'a@b.c' })
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer(`https://${TEAM}`)
      .setAudience(AUD)
      .setExpirationTime('1h')
      .sign(privateKey);
    expect(await accessCaller(request(token), config, async () => publicKey)).toBeUndefined();
  });

  it('refuses a token with no expiry, an expired one, and another issuer', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const caller = async (token: SignJWT) =>
      accessCaller(request(await token.sign(privateKey)), config, async () => publicKey);
    expect(await caller(unsigned().setExpirationTime('1h'))).toBeDefined();
    expect(await caller(unsigned())).toBeUndefined();
    expect(await caller(unsigned().setExpirationTime('-1h'))).toBeUndefined();
    expect(await caller(unsigned('https://other.example').setExpirationTime('1h'))).toBeUndefined();
  });

  it('prefers the email when a token has both', () => {
    expect(callerFromClaims({ email: 'a@b.c', common_name: 'x' })).toEqual({
      kind: 'person',
      email: 'a@b.c',
    });
  });

  it('stands in for Access locally, as a service when the client id header is sent', async () => {
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:8787']) {
      expect(await accessCaller(request(undefined, {}, origin), dev)).toEqual(DEV_PERSON);
      expect(
        await accessCaller(request(undefined, { 'cf-access-client-id': 'id' }, origin), dev),
      ).toEqual({ kind: 'service', clientId: 'id' });
    }
  });

  it('ignores DEV_SKIP_ACCESS on any other hostname, and warns once', async () => {
    resetDevSkipWarning();
    const warnings: string[] = [];
    const warn = (m: string) => warnings.push(m);
    for (const origin of ['https://keys.example', 'https://localhost.example', 'http://[::1]']) {
      expect(await accessCaller(request(undefined, {}, origin), dev, undefined, warn)).toBe(
        undefined,
      );
    }
    expect(
      await accessCaller(
        request(undefined, { 'cf-access-client-id': 'id' }, 'https://keys.example'),
        dev,
        undefined,
        warn,
      ),
    ).toBeUndefined();
    expect(warnings).toEqual([DEV_SKIP_IGNORED]);
  });

  it('ignores DEV_SKIP_ACCESS on localhost whenever an Access setting is set', async () => {
    resetDevSkipWarning();
    const warnings: string[] = [];
    const warn = (m: string) => warnings.push(m);
    const configured = [
      { ...dev, ...config },
      { ...dev, ACCESS_AUD: AUD },
      { ...dev, ACCESS_TEAM_DOMAIN: TEAM },
    ];
    for (const env of configured) {
      for (const headers of [{}, { 'cf-access-client-id': 'id' }] as Record<string, string>[]) {
        expect(
          await accessCaller(request(undefined, headers, 'http://localhost'), env, undefined, warn),
        ).toBeUndefined();
      }
    }
    expect(warnings).toEqual([DEV_SKIP_IGNORED]);
  });

  it('still lets a valid Access token in when DEV_SKIP_ACCESS is ignored', async () => {
    const { sign, keys } = await signer();
    const token = await sign({ email: 'me@example.com' });
    const deployed = { ...config, DEV_SKIP_ACCESS: '1' };
    expect(await accessCaller(request(token), deployed, keys, () => undefined)).toEqual({
      kind: 'person',
      email: 'me@example.com',
    });
  });
});
