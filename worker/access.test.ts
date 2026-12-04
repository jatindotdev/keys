import { generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

import { accessCaller, callerFromClaims, DEV_PERSON } from './access';

const TEAM = 'team.cloudflareaccess.com';
const AUD = 'aud-tag';
const config = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };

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

function request(token?: string, headers: Record<string, string> = {}) {
  return new Request('https://keys.example/api/objects', {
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

  it('prefers the email when a token has both', () => {
    expect(callerFromClaims({ email: 'a@b.c', common_name: 'x' })).toEqual({
      kind: 'person',
      email: 'a@b.c',
    });
  });

  it('stands in for Access locally, as a service when the client id header is sent', async () => {
    const dev = { ...config, DEV_SKIP_ACCESS: '1' };
    expect(await accessCaller(request(), dev)).toEqual(DEV_PERSON);
    expect(await accessCaller(request(undefined, { 'cf-access-client-id': 'id' }), dev)).toEqual({
      kind: 'service',
      clientId: 'id',
    });
  });
});
