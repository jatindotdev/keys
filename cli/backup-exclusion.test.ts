import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BACKUP_EXCLUSION, excludeFromBackups } from './backup-exclusion';
import { unlock } from './client';
import { excludeAccessFromBackups, readAccess, writeAccess, writeConfig } from './config';
import { main } from './main';
import { type Paths, paths } from './paths';
import { URL_BASE, world } from './test/harness';

const TOKEN = { clientId: 'id.access', clientSecret: 'test-only' };

/** What Time Machine's own tool stores. */
const EXCLUDED = '<string>com.apple.backupd</string>';

/** The attribute's value as text, or undefined when the file has none. */
function exclusion(path: string): string | undefined {
  const names = execFileSync('/usr/bin/xattr', [path], { encoding: 'utf8' }).split('\n');
  if (!names.includes(BACKUP_EXCLUSION)) return undefined;
  const hex = execFileSync('/usr/bin/xattr', ['-px', BACKUP_EXCLUSION, path], { encoding: 'utf8' });
  return execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', '-'], {
    input: Buffer.from(hex.replaceAll(/\s/g, ''), 'hex'),
    encoding: 'utf8',
  });
}

/** The attribute exists on macOS only; CI's Linux run skips these. */
describe.skipIf(process.platform !== 'darwin')('backup exclusion', () => {
  let home: string;
  let p: Paths;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'keys-backup-'));
    p = paths({ KEYS_HOME: home });
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  it('marks access.json when it is written, still private and readable', async () => {
    await writeAccess(p, TOKEN);
    expect(exclusion(p.access)).toContain(EXCLUDED);
    expect((await stat(p.access)).mode & 0o777).toBe(0o600);
    expect(await readAccess(p)).toEqual(TOKEN);
  });

  it('marks a file an earlier CLI wrote, without changing it, and makes none', async () => {
    await excludeAccessFromBackups(p);
    await expect(stat(p.access)).rejects.toThrow('ENOENT');
    const text = JSON.stringify(TOKEN);
    await writeFile(p.access, text, { mode: 0o600 });
    expect(exclusion(p.access)).toBeUndefined();
    await excludeAccessFromBackups(p);
    expect(exclusion(p.access)).toContain(EXCLUDED);
    expect(await readFile(p.access, 'utf8')).toBe(text);
    expect((await stat(p.access)).mode & 0o777).toBe(0o600);
  });

  it('says when it could not mark a file', async () => {
    expect(await excludeFromBackups(join(home, 'missing'))).toBe(false);
  });

  it('marks an existing file after an update, and on the next unlock', async () => {
    const w = await world();
    try {
      const old = JSON.stringify(TOKEN);
      await writeFile(w.paths.access, old);
      expect(await main(['__after-update'], w.ctx)).toBe(0);
      expect(exclusion(w.paths.access)).toContain(EXCLUDED);

      await rm(w.paths.access);
      await writeFile(w.paths.access, old);
      await writeConfig(w.paths, { url: URL_BASE, slotId: 'none', label: 'Test' });
      // No key on this Mac, so the unlock stops there; the file is marked by then.
      await expect(unlock(w.ctx)).rejects.toThrow('key is missing');
      expect(exclusion(w.paths.access)).toContain(EXCLUDED);
    } finally {
      await w.cleanup();
    }
  });
});
