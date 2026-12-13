import { describe, expect, it } from 'vitest';

import { envPlan } from '../env';
import { recognizeText } from '../recognize';
import { envPair } from './index';

const lines = (...entries: [string, string][]) => entries.map(([key, value]) => ({ key, value }));

describe('env pairs', () => {
  it('reads a client id and secret as one client, provider from the name', () => {
    const pair = envPair(lines(['GOOGLE_CLIENT_ID', 'id'], ['GOOGLE_CLIENT_SECRET', 's']));
    expect(pair?.kind).toBe('oauth-client');
    expect(pair?.provider?.id).toBe('google-cloud');
    expect(pair?.fields).toEqual({ client_id: 'id', client_secret: 's' });
    expect(envPair(lines(['AUTH_GITHUB_ID', 'a'], ['AUTH_GITHUB_SECRET', 'b']))?.provider?.id).toBe(
      'github',
    );
  });

  it('uses the catalog’s names first, with the prefix’s environment', () => {
    const access = envPair(lines(['CF_ACCESS_CLIENT_ID', 'a'], ['CF_ACCESS_CLIENT_SECRET', 'b']));
    expect(access?.credential?.id).toBe('access-service-token');
    const razorpay = envPair(
      lines(['RAZORPAY_KEY_ID', 'rzp_test_x'], ['RAZORPAY_KEY_SECRET', 'y']),
    );
    expect([razorpay?.kind, razorpay?.environment]).toEqual(['access-key', 'test']);
  });

  it('leaves anything else a bundle', () => {
    expect(envPair(lines(['A_CLIENT_ID', 'a'], ['B_CLIENT_SECRET', 'b']))).toBeUndefined();
    expect(envPair(lines(['A_CLIENT_ID', 'a'], ['A_CLIENT_SECRET', '']))).toBeUndefined();
  });

  it('imports as one credential and exports the same names', async () => {
    const [c] = await recognizeText('ACME_CLIENT_ID=abc\nACME_CLIENT_SECRET=def\n');
    expect(c?.kind).toBe('oauth-client');
    const { name, kind, provider, providerCredential, fields, env } = c!;
    const plan = envPlan({ name, kind, provider, providerCredential, fields, env, files: {} });
    expect(plan.names.map((n) => [n.field, n.name])).toEqual(
      expect.arrayContaining([
        ['client_id', 'ACME_CLIENT_ID'],
        ['client_secret', 'ACME_CLIENT_SECRET'],
      ]),
    );
  });

  it('names both halves of a catalog pair added by hand', () => {
    const plan = envPlan({
      name: 'Razorpay',
      kind: 'access-key',
      provider: 'razorpay',
      providerCredential: 'api-keys',
      fields: { access_key_id: 'a', secret_access_key: 'b' },
      files: {},
      env: {},
    });
    expect(plan.names.map((n) => n.name)).toEqual(
      expect.arrayContaining(['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET']),
    );
    expect(plan.names.map((n) => n.name)).not.toContain('AWS_ACCESS_KEY_ID');
  });
});
