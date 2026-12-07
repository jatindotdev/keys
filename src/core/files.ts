import { FILE_ENV_PREFIX } from './env';
import type { KindDef } from './kinds';
import type { FileRef } from './model';

/**
 * Rules for a credential's attached files, shared by the web editor and the CLI
 * (`keys attach`, `keys detach`, `keys file-rename`), so both name and rename
 * files the same way.
 */

/** Characters a file name can't hold: a name is one file, never a path. */
const SLASH = /[/\\]/;

/**
 * Why `name` can't be a file name on a credential holding `files`, or undefined
 * when it can. `except` is the file being renamed, which may keep its own name
 * or change only its case. Names are compared without case.
 */
export function fileNameError(
  name: string,
  files: Readonly<Record<string, FileRef>>,
  except?: string,
): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return 'Give the file a name.';
  if (SLASH.test(trimmed)) return 'A file name can’t have slashes.';
  if (trimmed === '.' || trimmed === '..') return 'Give the file a name.';
  const key = trimmed.toLocaleLowerCase();
  const clash = Object.keys(files).some(
    (other) => other !== except && other.toLocaleLowerCase() === key,
  );
  return clash ? 'Another file has this name.' : undefined;
}

/** `AuthKey_<id>.p8`: Apple's download name carries the key's ten-character id. */
const APPLE_KEY_FILE = /^AuthKey_([A-Z0-9]{10})\.p8$/;

/**
 * The Apple key id in a `.p8` file's name (`AuthKey_<id>.p8`), or undefined. The web
 * editor and `keys attach` fill an empty Key ID with it.
 */
export function appleKeyIdFromFileName(name: string): string | undefined {
  return APPLE_KEY_FILE.exec(name)?.[1];
}

/** The parts of a version a file rename touches. */
export interface FilesAndEnv {
  files: Record<string, FileRef>;
  env: Record<string, string>;
}

/**
 * `from` renamed to `to` (trimmed), keeping the files' order and moving the
 * file's own env name with it. Throws with `fileNameError`'s message when `to`
 * isn't allowed; returns the input unchanged when the name is the same.
 */
export function renameFile(current: FilesAndEnv, from: string, to: string): FilesAndEnv {
  if (!(from in current.files)) throw new Error(`There’s no file called ${from}.`);
  const next = to.trim();
  const error = fileNameError(next, current.files, from);
  if (error) throw new Error(error);
  if (next === from) return current;
  const files: Record<string, FileRef> = {};
  for (const [name, ref] of Object.entries(current.files)) files[name === from ? next : name] = ref;
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(current.env)) {
    env[key === `${FILE_ENV_PREFIX}${from}` ? `${FILE_ENV_PREFIX}${next}` : key] = value;
  }
  return { files, env };
}

/** `name` removed, with its own env name. */
export function removeFile(current: FilesAndEnv, name: string): FilesAndEnv {
  const files = { ...current.files };
  delete files[name];
  const env = { ...current.env };
  delete env[`${FILE_ENV_PREFIX}${name}`];
  return { files, env };
}

/**
 * The field a credential still needs: its kind's first secret field when that's
 * empty and no file holds the secret instead. Undefined when nothing is missing.
 */
export function missingSecret(
  def: KindDef | undefined,
  fields: Readonly<Record<string, string>>,
  files: Readonly<Record<string, FileRef>>,
): { key: string; label: string } | undefined {
  if (!def || def.acceptsAnyField) return undefined;
  const main = def.fields.find((f) => f.secret);
  if (!main || fields[main.key]?.trim() || Object.keys(files).length > 0) return undefined;
  return { key: main.key, label: main.label };
}
