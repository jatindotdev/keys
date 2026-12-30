import type { SeenCopy, SeenStore } from '@/vault/storage';

import { readJson, writePrivate } from './files';
import type { Paths } from './paths';

/**
 * The newest vault copy this Mac has seen, in `seen.json`: the server's URL, the copy's
 * number and the SHA-256 of its encrypted bytes. Another URL is another vault, so what
 * was seen there doesn't count. A file that can't be read counts as nothing seen.
 */
export class SeenFile implements SeenStore {
  constructor(
    private readonly paths: Pick<Paths, 'seen'>,
    private readonly url: string,
  ) {}

  async get(): Promise<SeenCopy | undefined> {
    const value = await readJson(this.paths.seen).catch(() => undefined);
    if (
      typeof value === 'object' &&
      value !== null &&
      'url' in value &&
      value.url === this.url &&
      'version' in value &&
      typeof value.version === 'number' &&
      'sha256' in value &&
      typeof value.sha256 === 'string'
    ) {
      return { version: value.version, sha256: value.sha256 };
    }
    return undefined;
  }

  async raise(copy: SeenCopy): Promise<void> {
    const old = await this.get();
    if (!old || copy.version > old.version) await this.reset(copy);
  }

  async reset({ version, sha256 }: SeenCopy): Promise<void> {
    const data = { url: this.url, version, sha256 };
    await writePrivate(this.paths.seen, `${JSON.stringify(data, null, 2)}\n`);
  }
}
