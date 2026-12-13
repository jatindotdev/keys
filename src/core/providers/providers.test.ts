import { describe, expect, it } from 'vitest';

import {
  consoleUrl,
  describeSuggestion,
  envNamesFor,
  environmentByPrefix,
  findProvider,
  provider,
  providerCredential,
  providerName,
  PROVIDERS,
  recognizeName,
  recognizeValue,
  rotateUrl,
} from '.';
import { kind } from '../kinds';
import { ENVIRONMENTS } from '../model';
import { DROPPED_RULES, gitleaksMatches, gitleaksRuleIds } from './gitleaks';

const VALID_ID = /^[a-z0-9][a-z0-9-]*$/;
const VALID_ENV = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HTTPS = 'https://';
const FIRST_RELEASE_PROVIDERS = 54;

describe('catalog', () => {
  it('parses and every entry is valid', () => {
    expect(PROVIDERS.length).toBeGreaterThanOrEqual(FIRST_RELEASE_PROVIDERS);
    const rules = new Set(gitleaksRuleIds());
    const ids = new Set<string>();
    for (const p of PROVIDERS) {
      expect(VALID_ID.test(p.id) && !ids.has(p.id), p.id).toBe(true);
      ids.add(p.id);
      expect(p.credentials.length, p.id).toBeGreaterThan(0);
      expect(
        [p.console, p.docs].every((url) => url === undefined || url.startsWith(HTTPS)),
        p.id,
      ).toBe(true);
      const credentialIds = new Set<string>();
      for (const c of p.credentials) {
        const at = `${p.id}/${c.id}`;
        expect(VALID_ID.test(c.id) && !credentialIds.has(c.id), at).toBe(true);
        credentialIds.add(c.id);
        expect(kind(c.shape), `${at}: shape ${c.shape}`).toBeDefined();
        for (const rule of c.gitleaks) expect(rules.has(rule), `${at}: rule ${rule}`).toBe(true);
        expect(() => new RegExp(c.regex ?? '')).not.toThrow();
        expect(c.rotateUrl === undefined || c.rotateUrl.startsWith(HTTPS), at).toBe(true);
        for (const env of c.env) expect(VALID_ENV.test(env), `${at}: ${env}`).toBe(true);
        for (const [prefix, env] of Object.entries(c.environmentByPrefix)) {
          expect(c.prefixes, at).toContain(prefix);
          expect(ENVIRONMENTS, at).toContain(env);
        }
      }
    }
  });

  it('drops only rules it has to, and every referenced rule compiles', () => {
    expect(DROPPED_RULES.map((d) => d.id)).toEqual(['pkcs12-file']);
    for (const p of PROVIDERS)
      for (const c of p.credentials)
        for (const id of c.gitleaks) expect(gitleaksMatches(id, 'x', 'X')).toBe(false);
  });

  it('translates RE2 case folding, scoped flags and dot-all', () => {
    // `p8e-(?i)[a-z0-9]{32}`: case-insensitive only after the prefix.
    expect(gitleaksMatches('adobe-client-secret', `p8e-${'Ab'.repeat(16)}`, 'X')).toBe(true);
    expect(gitleaksMatches('adobe-client-secret', `P8E-${'ab'.repeat(16)}`, 'X')).toBe(false);
    // `(?-i:[Mm]eraki|MERAKI)` inside `(?i:…)`: the keyword keeps its own casing.
    expect(gitleaksMatches('cisco-meraki-api-key', 'a'.repeat(40), 'MERAKI_KEY')).toBe(true);
    expect(gitleaksMatches('cisco-meraki-api-key', 'a'.repeat(40), 'mERAKI_KEY')).toBe(false);
  });

  it('looks things up', () => {
    expect(provider('stripe')?.name).toBe('Stripe');
    expect(providerCredential('stripe', 'secret-key')?.env).toEqual(['STRIPE_SECRET_KEY']);
    expect(findProvider('Google Cloud')?.id).toBe('google-cloud');
    expect(findProvider('gcp')?.id).toBe('google-cloud');
    expect(findProvider('stripe.com')?.id).toBe('stripe');
    expect(findProvider('')).toBeUndefined();
    expect(providerName('gone-provider')).toBe('gone-provider');
    expect(envNamesFor('github', 'personal-access-token')).toEqual(['GH_TOKEN', 'GITHUB_TOKEN']);
    expect(rotateUrl('stripe', 'webhook-secret')).toBe('https://dashboard.stripe.com/webhooks');
    expect(rotateUrl('stripe', 'publishable-key')).toBe(consoleUrl('stripe'));
  });
});

describe('recognition', () => {
  it('suggests every provider for a shared prefix, with its environment', () => {
    const s = recognizeValue('sk_live_fakefakefake');
    expect(s.map((x) => x.provider.id)).toEqual(['stripe', 'clerk']);
    expect(s.every((x) => x.environment === 'production')).toBe(true);
    expect(describeSuggestion(s[0]!)).toBe('Stripe secret key');
    expect(environmentByPrefix('sk_test_fake')).toBe('test');
    const github = provider('github')!;
    expect(
      describeSuggestion({
        provider: github,
        credential: providerCredential('github', 'app-private-key')!,
        how: { type: 'name-word' },
      }),
    ).toBe('GitHub app private key');
  });

  it('prefers the longest prefix', () => {
    const s = recognizeValue('sk-ant-admin01-fake');
    expect(s.map((x) => x.credential?.id)).toEqual(['admin-key']);
  });

  it('uses Gitleaks rules when no prefix fits', () => {
    // A made-up AWS-shaped id: AKIA followed by 16 base32 characters.
    const s = recognizeValue('AKIAZZZZZZZZZZZZZZZZ');
    expect(s[0]?.provider.id).toBe('aws');
    const azure = recognizeValue('abc8Q~abcdefghijklmnopqrstuvwxyzABCDE', 'AZURE_CLIENT_SECRET');
    expect(azure[0]).toMatchObject({
      provider: { id: 'azure' },
      how: { type: 'gitleaks', rule: 'azure-ad-client-secret' },
    });
  });

  it('falls back to names', () => {
    const s = recognizeValue('fakevalue', 'EXPO_TOKEN');
    expect(s[0]).toMatchObject({
      provider: { id: 'expo' },
      how: { type: 'env-name', name: 'EXPO_TOKEN' },
    });
    const r2 = recognizeName('BACKUP_R2_', 'access-key');
    expect(r2[0]).toMatchObject({ provider: { id: 'cloudflare' }, credential: { id: 'r2-keys' } });
    expect(recognizeValue('fakevalue', 'NOTES')).toEqual([]);
  });
});
