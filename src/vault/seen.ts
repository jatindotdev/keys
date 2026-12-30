import type { SeenCopy, SeenStore } from './storage';

/** The hex SHA-256 of a copy's encrypted bytes, as the server stores them. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** How the server's newest copy disagrees with what this device saw: an older number, or other bytes. */
export type WentBack = 'older' | 'changed';

export function wentBack(newest: SeenCopy, seen: SeenCopy | undefined): WentBack | undefined {
  if (!seen) return undefined;
  if (newest.version < seen.version) return 'older';
  return newest.version === seen.version && newest.sha256 !== seen.sha256 ? 'changed' : undefined;
}

/**
 * What this device last saw, for one session. Falls back to memory when the device
 * can't keep it (storage blocked or full), so an open page still notices.
 */
export class SeenMemory {
  private memory: SeenCopy | undefined;

  constructor(private readonly store: SeenStore | undefined) {}

  async get(): Promise<SeenCopy | undefined> {
    if (!this.store) return this.memory;
    try {
      return (await this.store.get()) ?? this.memory;
    } catch {
      return this.memory;
    }
  }

  /** Remembers a newer copy. Never goes back to a lower number. */
  async raise(copy: SeenCopy): Promise<void> {
    if (!this.memory || copy.version > this.memory.version) this.memory = pick(copy);
    await this.store?.raise(pick(copy)).catch(() => undefined);
  }

  /** Remembers this copy whatever was seen before: the person said yes to it, or made a new vault. */
  async reset(copy: SeenCopy): Promise<void> {
    this.memory = pick(copy);
    await this.store?.reset(pick(copy)).catch(() => undefined);
  }
}

function pick({ version, sha256 }: SeenCopy): SeenCopy {
  return { version, sha256 };
}
