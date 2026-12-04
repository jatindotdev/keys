import { join } from 'node:path';

import type { CachedVault, PasskeyHint, VaultCache } from '@/vault/storage';

import { ensureDir, readIfExists, readJson, writePrivate } from './files';

/**
 * The session's ciphertext cache in files (the web keeps it in IndexedDB): the
 * newest vault object and the slot files, so reads work offline. Nothing
 * decrypted goes here. Passkey hints don't apply to the CLI.
 */
export class FileCache implements VaultCache {
  constructor(private readonly dir: string) {}

  private get vaultFile() {
    return join(this.dir, 'vault.age');
  }

  private get indexFile() {
    return join(this.dir, 'index.json');
  }

  private get slotsFile() {
    return join(this.dir, 'slots.json');
  }

  async getVault(): Promise<CachedVault | undefined> {
    const index = await readJson(this.indexFile);
    const bytes = await readIfExists(this.vaultFile);
    if (
      !bytes ||
      typeof index !== 'object' ||
      index === null ||
      !('version' in index) ||
      typeof index.version !== 'number'
    ) {
      return undefined;
    }
    return { version: index.version, bytes };
  }

  async putVault(vault: CachedVault): Promise<void> {
    const current = await this.getVault();
    if (current && current.version > vault.version) return;
    await ensureDir(this.dir);
    await writePrivate(this.vaultFile, vault.bytes);
    await writePrivate(this.indexFile, JSON.stringify({ version: vault.version }));
  }

  async getSlots(): Promise<Record<string, Uint8Array>> {
    const value = await readJson(this.slotsFile);
    if (typeof value !== 'object' || value === null) return {};
    const out: Record<string, Uint8Array> = {};
    for (const [key, b64] of Object.entries(value)) {
      if (typeof b64 === 'string') out[key] = new Uint8Array(Buffer.from(b64, 'base64'));
    }
    return out;
  }

  async putSlots(slots: Record<string, Uint8Array>): Promise<void> {
    await ensureDir(this.dir);
    const encoded = Object.fromEntries(
      Object.entries(slots).map(([key, bytes]) => [key, Buffer.from(bytes).toString('base64')]),
    );
    await writePrivate(this.slotsFile, JSON.stringify(encoded));
  }

  getHints(_rpId: string): Promise<PasskeyHint[]> {
    return Promise.resolve([]);
  }

  putHint(_hint: PasskeyHint): Promise<void> {
    return Promise.resolve();
  }

  removeHint(_slotId: string): Promise<void> {
    return Promise.resolve();
  }
}
