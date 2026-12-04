import { ApiRequestError, OfflineError } from '@/vault/storage';

import {
  FORMAT_BEFORE_VERSION_ENDPOINT,
  isAppVersion,
  VAULT_FORMAT,
  VERSION_PATH,
} from '../shared/version';
import { CliError, EXIT } from './errors';

/** What the CLI says when the deployed app can't read what it would save. */
export const APP_TOO_OLD = 'Your Keys app is older than this CLI. Redeploy it first.';

const HTTP_NOT_FOUND = 404;

/**
 * The newest vault format the deployed app writes, from `GET /api/version`.
 * `fetcher` is the CLI's remote fetch (`remoteFetch`), which adds the server URL
 * and the Access service token. An app from before that endpoint answers 404 and
 * counts as `FORMAT_BEFORE_VERSION_ENDPOINT`.
 */
export async function deployedVaultFormat(fetcher: typeof fetch): Promise<number> {
  let response: Response;
  try {
    response = await fetcher(VERSION_PATH, { cache: 'no-store' });
  } catch {
    throw new OfflineError();
  }
  if (response.status === HTTP_NOT_FOUND) return FORMAT_BEFORE_VERSION_ENDPOINT;
  if (!response.ok) throw new ApiRequestError(response.status, undefined);
  const body: unknown = await response.json().catch(() => undefined);
  if (!isAppVersion(body)) throw new ApiRequestError(response.status, undefined);
  return body.vaultFormat;
}

/**
 * Stops a save when this CLI would write a newer vault format than the deployed
 * app reads: the app would then refuse the vault. Reading isn't checked.
 */
export async function checkAppReadsOurFormat(fetcher: typeof fetch): Promise<void> {
  if ((await deployedVaultFormat(fetcher)) < VAULT_FORMAT) {
    throw new CliError(APP_TOO_OLD, EXIT.usage);
  }
}
