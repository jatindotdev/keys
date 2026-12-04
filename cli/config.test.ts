import { describe, expect, it } from 'vitest';

import { parseAccessToken } from './config';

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
