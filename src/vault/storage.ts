import { createStore, del, get, set, type UseStore } from 'idb-keyval';

import type { ApiError, ObjectInfo } from '../../shared/objects';

/**
 * Talking to the Worker's object API (`worker/app.ts`) and keeping a ciphertext
 * copy in IndexedDB. Nothing here ever sees plaintext.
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
  constructor(message = 'You’re offline.') {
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
  /** Creates `key`; throws `ConflictError` when it exists. */
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** Deletes a passkey slot (the only deletable kind of object). */
  delete(key: string): Promise<void>;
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
    const response = await this.request(objectUrl(key));
    if (!response.ok) return this.fail(response);
    return new Uint8Array(await response.arrayBuffer());
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const response = await this.request(objectUrl(key), {
      method: 'PUT',
      body: new Blob([new Uint8Array(bytes)]),
      headers: { 'content-type': 'application/octet-stream' },
    });
    if (!response.ok) await this.fail(response, key);
  }

  async delete(key: string): Promise<void> {
    const response = await this.request(objectUrl(key), { method: 'DELETE' });
    if (!response.ok) await this.fail(response);
  }
}

/** The newest vault object this device has seen, still encrypted. */
export interface CachedVault {
  version: number;
  bytes: Uint8Array;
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
 * The session's local copy: ciphertext and passkey hints only. `CiphertextCache`
 * keeps it in IndexedDB on the web; the CLI keeps it in files (`cli/file-cache.ts`).
 */
export interface VaultCache {
  getVault(): Promise<CachedVault | undefined>;
  /** Keeps `vault` unless the cache already has a newer version. */
  putVault(vault: CachedVault): Promise<void>;
  /** Unlock slot objects by name (`keys/...`). */
  getSlots(): Promise<Record<string, Uint8Array>>;
  /** Replaces the slot set, so a removed slot leaves the cache too. */
  putSlots(slots: Record<string, Uint8Array>): Promise<void>;
  getHints(rpId: string): Promise<PasskeyHint[]>;
  putHint(hint: PasskeyHint): Promise<void>;
  removeHint(slotId: string): Promise<void>;
}

const DB_NAME = 'keys';
const STORE_NAME = 'cache';
const VAULT_ENTRY = 'vault';
const SLOTS_ENTRY = 'slots';
const HINTS_ENTRY = 'passkey-hints';

/**
 * The offline copy in IndexedDB: the latest vault object and every unlock slot
 * object, all ciphertext, so a locked app can unlock and read without a network.
 * Plus passkey hints. Decrypted data never goes here.
 */
export class CiphertextCache implements VaultCache {
  private readonly store: UseStore;

  constructor(dbName = DB_NAME) {
    this.store = createStore(dbName, STORE_NAME);
  }

  getVault(): Promise<CachedVault | undefined> {
    return get<CachedVault>(VAULT_ENTRY, this.store);
  }

  /** Keeps `vault` unless the cache already has a newer version. */
  async putVault(vault: CachedVault): Promise<void> {
    const current = await this.getVault();
    if (current && current.version > vault.version) return;
    await set(
      VAULT_ENTRY,
      { version: vault.version, bytes: new Uint8Array(vault.bytes) },
      this.store,
    );
  }

  /** Unlock slot objects by name (`keys/...`). */
  async getSlots(): Promise<Record<string, Uint8Array>> {
    return (await get<Record<string, Uint8Array>>(SLOTS_ENTRY, this.store)) ?? {};
  }

  /** Replaces the slot set, so a removed passkey's slot leaves the cache too. */
  async putSlots(slots: Record<string, Uint8Array>): Promise<void> {
    await set(SLOTS_ENTRY, slots, this.store);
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

  async clear(): Promise<void> {
    await Promise.all([VAULT_ENTRY, SLOTS_ENTRY, HINTS_ENTRY].map((k) => del(k, this.store)));
  }
}
