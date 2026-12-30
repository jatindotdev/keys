import { createStore, delMany, get, set, update, type UseStore } from 'idb-keyval';

import {
  type ApiError,
  type ObjectInfo,
  RECOVERY_PATH,
  type RecoverySwap,
} from '../../shared/objects';

/**
 * Talking to the Worker's object API (`worker/app.ts`), and the passkey hints a
 * device keeps in IndexedDB. Nothing here ever sees plaintext.
 */

/** The server already has an object with this name (HTTP 409). */
export class ConflictError extends Error {
  override name = 'ConflictError';
  constructor(readonly key: string) {
    super('Someone else saved first.');
  }
}

/** The request never reached the Worker: no network, or Access in the way. */
export class OfflineError extends Error {
  override name = 'OfflineError';
  constructor(message = 'Can’t reach Keys.') {
    super(message);
  }
}

/** The Worker answered with an error other than a conflict. */
export class ApiRequestError extends Error {
  override name = 'ApiRequestError';
  constructor(
    readonly status: number,
    readonly code: ApiError | undefined,
  ) {
    super(code === 'unauthorized' ? 'Sign in again to reach your vault.' : 'The server refused.');
  }
}

/** The storage operations the session needs; `ApiStorage` is the real one. */
export interface ObjectStorage {
  list(prefix: string): Promise<ObjectInfo[]>;
  get(key: string): Promise<Uint8Array>;
  /**
   * Creates `key`; throws `ConflictError` when it exists. Returns the server's time for the
   * new object, as the listing gives it, when the server says it.
   */
  put(key: string, bytes: Uint8Array): Promise<string | undefined>;
  /** Deletes an unlock slot or a waiting recovery wrap (the only deletable objects). */
  delete(key: string): Promise<void>;
  /**
   * Puts a waiting recovery wrap in place of `keys/recovery.age` and removes the waiting
   * one. Throws `ApiRequestError` with `changed` or `not-found` when either isn't the one named.
   */
  replaceRecovery(swap: RecoverySwap): Promise<void>;
}

const API_BASE = '/api/objects';
const HTTP_CONFLICT = 409;

function objectUrl(key: string): string {
  return `${API_BASE}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

const API_ERRORS: readonly ApiError[] = [
  'exists',
  'not-found',
  'bad-key',
  'no-previous',
  'changed',
  'bad-wrap',
  'last-recovery',
  'person-only',
  'too-large',
  'unauthorized',
];

async function errorCode(response: Response): Promise<ApiError | undefined> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === 'object' && 'error' in body) {
      return API_ERRORS.find((code) => code === body.error);
    }
  } catch {
    // A non-JSON error body (a proxy page, say) leaves the code unknown.
  }
  return undefined;
}

function isObjectInfo(value: unknown): value is ObjectInfo {
  return (
    typeof value === 'object' &&
    value !== null &&
    'key' in value &&
    typeof value.key === 'string' &&
    'size' in value &&
    typeof value.size === 'number' &&
    'uploaded' in value &&
    typeof value.uploaded === 'string'
  );
}

function isObjectList(value: unknown): value is { objects: ObjectInfo[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'objects' in value &&
    Array.isArray(value.objects) &&
    value.objects.every(isObjectInfo)
  );
}

/** The client for `/api/objects`. `fetch` is injectable for tests. */
export class ApiStorage implements ObjectStorage {
  constructor(private readonly fetcher: typeof fetch = (...args) => fetch(...args)) {}

  private async request(url: string, init?: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetcher(url, { credentials: 'same-origin', ...init });
    } catch {
      throw new OfflineError();
    }
    // The Worker's API never answers with a page. One that says 200, such as a sign-in page, means
    // the request didn't get there. A refusal keeps its status, which says more.
    if (response.ok && response.headers.get('content-type')?.startsWith('text/html')) {
      throw new OfflineError();
    }
    return response;
  }

  private async fail(response: Response, key?: string): Promise<never> {
    if (response.status === HTTP_CONFLICT && key !== undefined) throw new ConflictError(key);
    throw new ApiRequestError(response.status, await errorCode(response));
  }

  async list(prefix: string): Promise<ObjectInfo[]> {
    const response = await this.request(`${API_BASE}?prefix=${encodeURIComponent(prefix)}`, {
      cache: 'no-store',
    });
    if (!response.ok) return this.fail(response);
    const body: unknown = await response.json();
    if (!isObjectList(body)) throw new ApiRequestError(response.status, undefined);
    return body.objects;
  }

  async get(key: string): Promise<Uint8Array> {
    const response = await this.request(objectUrl(key), { cache: 'no-store' });
    if (!response.ok) return this.fail(response);
    return new Uint8Array(await response.arrayBuffer());
  }

  async put(key: string, bytes: Uint8Array): Promise<string | undefined> {
    const response = await this.request(objectUrl(key), {
      method: 'PUT',
      body: new Blob([new Uint8Array(bytes)]),
      headers: { 'content-type': 'application/octet-stream' },
    });
    if (!response.ok) return this.fail(response, key);
    // Saved already, so an unreadable answer is no failure.
    const body: unknown = await response.json().catch(() => undefined);
    return isObjectInfo(body) ? body.uploaded : undefined;
  }

  async delete(key: string): Promise<void> {
    const response = await this.request(objectUrl(key), { method: 'DELETE' });
    if (!response.ok) await this.fail(response);
  }

  async replaceRecovery(swap: RecoverySwap): Promise<void> {
    const response = await this.request(RECOVERY_PATH, {
      method: 'PUT',
      body: JSON.stringify(swap),
      headers: { 'content-type': 'application/json' },
    });
    if (!response.ok) await this.fail(response);
  }
}

/**
 * What a device remembers about a passkey it has used: not secret, and not vault
 * plaintext. With it, unlock asks for that passkey directly (one prompt) instead
 * of showing every passkey for the site.
 */
export interface PasskeyHint {
  rpId: string;
  slotId: string;
  /** base64url. */
  credentialId: string;
  transports: AuthenticatorTransport[];
}

/**
 * Where a device keeps its passkey hints. `PasskeyHints` keeps them in IndexedDB
 * on the web; the CLI has none.
 */
export interface HintStore {
  getHints(rpId: string): Promise<PasskeyHint[]>;
  putHint(hint: PasskeyHint): Promise<void>;
  removeHint(slotId: string): Promise<void>;
}

/** The newest vault copy a device has seen: its number, and the SHA-256 of its encrypted bytes. */
export interface SeenCopy {
  version: number;
  sha256: string;
}

/**
 * Where a device keeps the newest copy it has seen, for one server. With it, Keys notices
 * when the server later offers an older copy, or other bytes under the same number.
 */
export interface SeenStore {
  get(): Promise<SeenCopy | undefined>;
  /** Keeps `copy` when its number is higher than the one kept. */
  raise(copy: SeenCopy): Promise<void>;
  /** Keeps `copy` whatever was there. */
  reset(copy: SeenCopy): Promise<void>;
}

const DB_NAME = 'keys';
const STORE_NAME = 'cache';
const HINTS_ENTRY = 'passkey-hints';
const SEEN_ENTRY = 'newest-seen';
/** The encrypted vault and slot files that builds with offline reading kept beside the hints. */
const OLD_VAULT_ENTRIES = ['vault', 'slots'];

/** The newest copy seen, in IndexedDB beside the hints. IndexedDB is per origin, so per server. */
export class SeenCopies implements SeenStore {
  private readonly store: UseStore;

  constructor(dbName = DB_NAME) {
    this.store = createStore(dbName, STORE_NAME);
  }

  get(): Promise<SeenCopy | undefined> {
    return get<SeenCopy>(SEEN_ENTRY, this.store);
  }

  /** One transaction, so two tabs can't leave the lower number. */
  raise(copy: SeenCopy): Promise<void> {
    return update<SeenCopy>(
      SEEN_ENTRY,
      (old) => (old && old.version >= copy.version ? old : copy),
      this.store,
    );
  }

  reset(copy: SeenCopy): Promise<void> {
    return set(SEEN_ENTRY, copy, this.store);
  }
}

/** Passkey hints in IndexedDB. No vault data goes here. */
export class PasskeyHints implements HintStore {
  private readonly store: UseStore;

  constructor(dbName = DB_NAME) {
    this.store = createStore(dbName, STORE_NAME);
  }

  async getHints(rpId: string): Promise<PasskeyHint[]> {
    const all = (await get<PasskeyHint[]>(HINTS_ENTRY, this.store)) ?? [];
    return all.filter((h) => h.rpId === rpId);
  }

  async putHint(hint: PasskeyHint): Promise<void> {
    const all = (await get<PasskeyHint[]>(HINTS_ENTRY, this.store)) ?? [];
    const others = all.filter((h) => !(h.rpId === hint.rpId && h.slotId === hint.slotId));
    await set(HINTS_ENTRY, [...others, hint], this.store);
  }

  async removeHint(slotId: string): Promise<void> {
    const all = (await get<PasskeyHint[]>(HINTS_ENTRY, this.store)) ?? [];
    await set(
      HINTS_ENTRY,
      all.filter((h) => h.slotId !== slotId),
      this.store,
    );
  }

  /** Deletes the vault copy an earlier build left on this device. The hints stay. */
  async dropVaultCopy(): Promise<void> {
    await delMany(OLD_VAULT_ENTRIES, this.store);
  }
}
