import { ApiStorage } from '@/vault/storage';

import type { AccessToken } from './config';

/**
 * The Worker's object API from Node. `ApiStorage` (the web's client) asks for
 * `/api/objects/...` paths; this resolves them against the server URL and adds
 * the Access service token. Redirects aren't followed: Access answers a refused
 * token with a redirect to its login page, which must read as a refusal.
 */
export function remoteFetch(
  baseUrl: string,
  access: AccessToken | undefined,
  fetcher: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
  return (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      baseUrl,
    );
    const headers = new Headers(init?.headers);
    if (access) {
      headers.set('cf-access-client-id', access.clientId);
      headers.set('cf-access-client-secret', access.clientSecret);
    }
    const { credentials: _credentials, ...rest } = init ?? {};
    return fetcher(url, { ...rest, headers, redirect: 'manual' });
  };
}

export function remoteStorage(
  baseUrl: string,
  access: AccessToken | undefined,
  fetcher?: typeof fetch,
): ApiStorage {
  return new ApiStorage(remoteFetch(baseUrl, access, fetcher));
}
