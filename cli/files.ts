import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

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
 * two logins can't overwrite each other's key.
 */
export async function writePrivate(
  path: string,
  data: string | Uint8Array,
  { createOnly = false }: { createOnly?: boolean } = {},
): Promise<void> {
  await writeFile(path, data, { mode: FILE_MODE, flag: createOnly ? 'wx' : 'w' });
  await chmod(path, FILE_MODE);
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
