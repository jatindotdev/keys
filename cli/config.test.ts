import { describe, expect, it } from 'vitest';

import { isAllowedUrl, parseAccessToken } from './config';

describe('service token input', () => {
  it('reads two lines, NAME= lines in any order, or JSON', () => {
    const token = { clientId: 'id.access', clientSecret: 's3cret' };
    expect(parseAccessToken('id.access\ns3cret\n')).toEqual(token);
    expect(
      parseAccessToken('CF_ACCESS_CLIENT_SECRET="s3cret"\nCF_ACCESS_CLIENT_ID=id.access'),
    ).toEqual(token);
    expect(parseAccessToken('{"clientId":"id.access","clientSecret":"s3cret"}')).toEqual(token);
  });

  it('refuses anything else', () => {
    expect(parseAccessToken('just-one-line')).toBeUndefined();
    expect(parseAccessToken('{"clientId":"x"}')).toBeUndefined();
  });
});

describe('isAllowedUrl', () => {
  it('takes https anywhere, and http only for a local server', () => {
    for (const url of [
      'https://keys.example.com',
      'https://localhost:8787',
      'http://localhost:5173',
      'http://127.0.0.1:8787',
      'http://[::1]:8787',
    ]) {
      expect(isAllowedUrl(url), url).toBe(true);
    }
    for (const url of [
      'http://keys.example.com',
      'http://localhost.example.com',
      'http://192.168.1.4:5173',
      'ftp://localhost',
      'file:///tmp/keys',
      'keys.example.com:443',
    ]) {
      expect(isAllowedUrl(url), url).toBe(false);
    }
  });
});
