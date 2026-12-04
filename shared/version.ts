/**
 * What `GET /api/version` reports about a deployed Keys: the commit it was built
 * from and the newest vault format its app writes. The CLI reads it before it
 * saves, so it never writes a vault the deployed app can't read.
 */

/**
 * The vault document's format. A build reads every format up to its own and
 * refuses a newer one, since saving it could drop data it doesn't know about.
 * The rules for changing it are in `src/core/model.ts`.
 */
export const VAULT_FORMAT = 2;

/**
 * The format a deployed app writes when it has no `/api/version`: every app
 * before that endpoint was added wrote format 2 at most.
 */
export const FORMAT_BEFORE_VERSION_ENDPOINT = 2;

export const VERSION_PATH = '/api/version';

/** The build of a Worker built outside git. */
export const UNKNOWN_BUILD = 'unknown';

export interface AppVersion {
  /** The git commit the Worker and app were built from, or `unknown`. */
  build: string;
  /** The newest vault format the app writes and reads. */
  vaultFormat: number;
}

export function isAppVersion(value: unknown): value is AppVersion {
  return (
    typeof value === 'object' &&
    value !== null &&
    'build' in value &&
    typeof value.build === 'string' &&
    'vaultFormat' in value &&
    typeof value.vaultFormat === 'number' &&
    Number.isInteger(value.vaultFormat)
  );
}
