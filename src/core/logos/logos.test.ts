import { describe, expect, it } from 'vitest';

import { bundledLogo, hostOf, websiteHost } from './index';

const login = (url: string) => ({ kind: 'login', fields: { url } });

describe('matching', () => {
  it('prefers the provider, then the website', () => {
    const v = { kind: 'login', provider: 'stripe', fields: { url: 'https://github.com' } };
    expect(bundledLogo(v)?.id).toBe('stripe');
    expect(bundledLogo(login('https://gist.github.com/x'))?.id).toBe('github');
    expect(bundledLogo({ ...login('github.com'), provider: 'postmark' })?.id).toBe('github');
  });

  it('matches whole domains only', () => {
    expect(bundledLogo(login('https://notgithub.com'))).toBeUndefined();
    expect(bundledLogo(login('https://github.com.evil.example'))).toBeUndefined();
  });

  it('reads a host only from a plain website field', () => {
    expect(hostOf('https://user:pw@Example.COM./a?b')).toBe('example.com');
    expect(hostOf('10.0.0.1')).toBeUndefined();
    expect(hostOf('localhost')).toBeUndefined();
    expect(hostOf('ftp://example.com')).toBeUndefined();
    expect(websiteHost({ kind: 'database.url', fields: { url: 'postgres://db.neon.tech' } })).toBe(
      undefined,
    );
    expect(websiteHost({ kind: 'smtp', fields: { host: 'smtp.example.com' } })).toBeUndefined();
    expect(websiteHost({ kind: 'token', fields: { host: 'api.example.com' } })).toBe(
      'api.example.com',
    );
  });
});
