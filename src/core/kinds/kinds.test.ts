import { describe, expect, it } from 'vitest';

import {
  changeKindFields,
  customKindDef,
  hasCapability,
  isSecretField,
  kind,
  kindLabel,
  kindNames,
  KINDS,
  parseEnvironment,
  readSource,
  recognizeEnvironment,
  resolveKind,
} from '.';
import type { CustomKind } from '../model';
import { PROVIDERS, providerNames } from '../providers';

const mux: CustomKind = {
  id: 'k7m2',
  name: 'Mux signing key',
  fields: [
    { key: 'token_id', label: 'Token ID', secret: false },
    { key: 'token_secret', label: 'Token secret', secret: true },
  ],
};

describe('shapes', () => {
  it('has 22 shapes with unique ids and consistent references', () => {
    expect(KINDS).toHaveLength(22);
    expect(new Set(KINDS.map((k) => k.id)).size).toBe(22);
    for (const k of KINDS) {
      const keys = k.fields.map((f) => f.key);
      expect(k.mainSecret === undefined || keys.includes(k.mainSecret), k.id).toBe(true);
      expect(
        Object.keys(k.defaultEnv).every((field) => field === '@file' || keys.includes(field)),
        k.id,
      ).toBe(true);
      expect(
        k.impliedProvider === undefined || PROVIDERS.some((p) => p.id === k.impliedProvider),
        k.id,
      ).toBe(true);
      expect(k.capabilities.includes('expiry')).toBe(Boolean(k.expiry));
      expect(k.files).toBe(k.capabilities.includes('files'));
    }
  });

  it('answers the helpers', () => {
    expect(kind('token')?.label).toBe('API key or token');
    expect(kindLabel('gone.kind')).toBe('gone.kind');
    expect(isSecretField('token', 'value')).toBe(true);
    expect(isSecretField('token', 'login')).toBe(false);
    expect(isSecretField('gone.kind', 'anything')).toBe(true);
    expect(hasCapability(kind('ssh.key'), 'ssh-agent')).toBe(true);
    expect(readSource(kind('token'))).toBe('jwt');
    expect(readSource(kind('login'))).toBeUndefined();
    expect(kind('env.bundle')?.acceptsAnyField).toBe(true);
    expect(kind('note')?.fields[0]?.multiline).toBe(true);
  });

  it('no term names two kinds or a provider', () => {
    const owners = new Map<string, string>();
    for (const k of KINDS) {
      for (const n of new Set(kindNames(k))) {
        expect(owners.get(n), `${n}: ${k.id} and ${owners.get(n)}`).toBeUndefined();
        owners.set(n, k.id);
      }
    }
    for (const p of PROVIDERS)
      for (const n of providerNames(p))
        expect(owners.get(n), `${n} names a kind and ${p.id}`).toBeUndefined();
  });
});

describe('custom kinds', () => {
  it('resolves custom:<id> from the vault', () => {
    const def = kind('custom:k7m2', [mux]);
    expect(def).toMatchObject({
      label: 'Mux signing key',
      customId: 'k7m2',
      acceptsAnyField: false,
    });
    expect(def?.capabilities).toEqual(['expiry', 'files', 'env', 'rotation']);
    expect(isSecretField('custom:k7m2', 'token_id', [mux])).toBe(false);
    expect(kind('custom:k7m2')).toBeUndefined();
    expect(kindLabel('custom:k7m2', [mux])).toBe('Mux signing key');
  });

  it('only allows the custom capabilities, and totp with a seed', () => {
    const def = customKindDef({ ...mux, capabilities: ['push', 'totp', 'env'] });
    expect(def.capabilities).toEqual(['env']);
    const seeded = customKindDef({
      id: 's',
      name: 'S',
      fields: [{ key: 'seed', label: 'Seed', secret: true }],
    });
    expect(seeded.capabilities).toContain('totp');
    expect(seeded.mainSecret).toBe('seed');
  });
});

describe('resolveKind', () => {
  it('normalises typed forms to the real id', () => {
    for (const typed of ['apikey', 'api-key', 'API_Key', 'api key', 'Token', 'bearer token']) {
      expect(resolveKind(typed)).toMatchObject({ ok: true, kind: { id: 'token' } });
    }
    expect(resolveKind('mux signing key', [mux])).toMatchObject({
      ok: true,
      kind: { id: 'custom:k7m2' },
    });
  });

  it('suggests close ids, or says nothing is close', () => {
    expect(resolveKind('tokem')).toMatchObject({
      ok: false,
      message: 'Unknown kind "tokem". Did you mean token?',
    });
    expect(resolveKind('zzzzzzzz')).toMatchObject({
      ok: false,
      message: 'Unknown kind "zzzzzzzz".',
    });
    expect(resolveKind('aws.access-key').ok).toBe(false);
  });
});

describe('changeKindFields', () => {
  it('moves the main secret and drops what the new kind lacks', () => {
    const change = changeKindFields({ value: 's3cret', host: 'h' }, kind('token'), kind('login'));
    expect(change).toEqual({
      fields: { password: 's3cret' },
      moved: { from: 'value', to: 'password' },
      dropped: ['host'],
    });
  });
});

describe('environment', () => {
  it('accepts ids, labels and aliases', () => {
    expect(recognizeEnvironment(' Prod ')).toBe('production');
    expect(recognizeEnvironment('qa')).toBe('test');
    expect(recognizeEnvironment('Staging')).toBe('staging');
    expect(recognizeEnvironment('nope')).toBeUndefined();
    expect(parseEnvironment('nope')).toEqual({
      ok: false,
      message: 'nope isn’t an environment. Use production, staging, development or test.',
    });
  });
});
