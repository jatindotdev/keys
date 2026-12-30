import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isRiskyEnvName } from '@/core/risky-env';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Everything that runs on a person's machine or builds Keys. */
const FOLDERS = ['cli', 'scripts', 'shared', 'src', 'worker'];
const CODE = /\.(ts|tsx|sh|swift)$/;
const NOT_CODE = /\.test\.tsx?$|risky-env\.ts$/;

/** `KEYS_` words in the code that aren't environment variables. */
const NOT_ENV = new Set([
  // Object name prefix, `shared/objects.ts`.
  'KEYS_PREFIX',
  // Filled in when Vite builds the Worker, `vite.config.ts`.
  'KEYS_BUILD_COMMIT',
]);

/** Every `KEYS_` word in the code, with the files that have it. */
async function keysNames(): Promise<Map<string, string[]>> {
  const names = new Map<string, string[]>();
  const listed = await Promise.all(
    FOLDERS.map(async (folder) =>
      (await readdir(join(ROOT, folder), { recursive: true })).map((f) => join(folder, f)),
    ),
  );
  const files = listed
    .flat()
    .filter((f) => CODE.test(f) && !NOT_CODE.test(f) && !f.startsWith(join('cli', 'dist')));
  await Promise.all(
    files.map(async (file) => {
      const text = await readFile(join(ROOT, file), 'utf8');
      for (const [name] of text.matchAll(/\bKEYS_[A-Z0-9_]+/g)) {
        names.set(name, [...(names.get(name) ?? []), file]);
      }
    }),
  );
  return names;
}

describe('Keys’ own environment variables', () => {
  it('are all on the risky list, so add a new one to src/core/risky-env.ts', async () => {
    const names = await keysNames();
    expect(names.has('KEYS_ENCLAVE_HELPER')).toBe(true);
    expect(names.has('KEYS_RELEASE_URL')).toBe(true);
    const missing = [...names].filter(([name]) => !NOT_ENV.has(name) && !isRiskyEnvName(name));
    expect(missing).toEqual([]);
  });
});
