import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';

/** Owner only: the CLI's folder and everything in it. */
export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

/** Makes the folder (and parents) and makes sure only the owner can enter it. */
export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await chmod(dir, DIR_MODE);
}

/**
 * Writes a file only the owner can read. `createOnly` fails when it exists, so
 * two logins can't overwrite each other's key. Otherwise the file is written
 * beside its path and renamed over it, so a reader never sees half a file: the
 * CLI and its agent are two processes sharing the cache. `prepare` runs on that
 * finished file before the rename.
 */
export async function writePrivate(
  path: string,
  data: string | Uint8Array,
  {
    createOnly = false,
    prepare,
  }: { createOnly?: boolean; prepare?: (path: string) => Promise<unknown> } = {},
): Promise<void> {
  if (createOnly) {
    await writeFile(path, data, { mode: FILE_MODE, flag: 'wx' });
    await chmod(path, FILE_MODE);
    return;
  }
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temp, data, { mode: FILE_MODE, flag: 'wx' });
    await chmod(temp, FILE_MODE);
    await prepare?.(temp);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** The file's bytes, or undefined when it doesn't exist. */
export async function readIfExists(path: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readFile(path));
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

export async function readJson(path: string): Promise<unknown> {
  const bytes = await readIfExists(path);
  return bytes === undefined ? undefined : (JSON.parse(new TextDecoder().decode(bytes)) as unknown);
}

export async function remove(path: string): Promise<void> {
  await rm(path, { force: true, recursive: true });
}
