import { type DotenvEntry, exportDotenvFor } from '@/core/env';
import {
  DEFAULT_KIND,
  kind as kindDef,
  kindLabel,
  type KindDef,
  normalize,
  parseEnvironment,
  resolveKind,
} from '@/core/kinds';
import { appendVersion, currentVersion } from '@/core/merge';
import type { Credential, CredentialVersion, Environment, VaultDoc } from '@/core/model';
import { newId } from '@/core/model';
import { rows, tagsOf } from '@/core/select';
import { findTagByName } from '@/core/tags';

import { CliError, EXIT } from './errors';

/**
 * What the CLI's commands do to a vault document, with no I/O: the agent
 * (`agent.ts`) runs these on the unlocked vault. Listing and search never return
 * values; `get`, `env` and `set` are the only ones that touch them.
 */

/** One line of `keys ls` and `keys search`: no values. */
export interface Summary {
  id: string;
  name: string;
  kind: string;
  tags: string[];
  environment?: Environment;
  expiresAt?: string;
}

function summary(vault: VaultDoc, id: string, v: CredentialVersion): Summary {
  return {
    id,
    name: v.name,
    kind: kindLabel(v.kind, vault.customKinds),
    tags: tagsOf(v, vault.tags).map((t) => t.name),
    ...(v.environment ? { environment: v.environment } : {}),
    ...(v.expiresAt ? { expiresAt: v.expiresAt } : {}),
  };
}

/** Field keys are never secret, so search can match them; values never. */
const neverSecret = () => false;

/** Live credentials matching `query` (the web's search: name, kind, provider, tags, `tag:x`), by name. */
export function search(vault: VaultDoc, query = '', now = new Date()): Summary[] {
  return rows(vault, { view: 'all', query, warningDays: 0 }, now, neverSecret, (v) => [
    kindLabel(v.kind, vault.customKinds),
  ]).map((row) => summary(vault, row.id, row.current));
}

function live(vault: VaultDoc): { credential: Credential; current: CredentialVersion }[] {
  return Object.values(vault.credentials)
    .map((credential) => ({ credential, current: currentVersion(credential) }))
    .filter(({ current }) => !current.deleted);
}

function parseEnv(value: string | undefined): Environment | undefined {
  if (value === undefined) return undefined;
  const result = parseEnvironment(value);
  if (!result.ok) throw new CliError(result.message, EXIT.usage);
  return result.environment;
}

/**
 * The credential called `name` (no case), or with that id. `env` narrows
 * credentials that share a name. Throws when there's none, or several.
 */
export function findCredential(
  vault: VaultDoc,
  name: string,
  env?: string,
): { credential: Credential; current: CredentialVersion } | undefined {
  const environment = parseEnv(env);
  const all = live(vault);
  const byId = all.find(({ credential }) => credential.id === name);
  if (byId) return byId;
  const key = name.trim().toLocaleLowerCase();
  const matches = all.filter(
    ({ current }) =>
      current.name.trim().toLocaleLowerCase() === key &&
      (environment === undefined || current.environment === environment),
  );
  if (matches.length > 1) {
    const envs = matches.map(({ current }) => current.environment ?? 'no environment');
    throw new CliError(
      `${matches.length} credentials are called ${name} (${envs.join(', ')}). Add --env, or use the id from keys ls --ids.`,
      EXIT.usage,
    );
  }
  return matches[0];
}

function requireCredential(vault: VaultDoc, name: string, env?: string) {
  const found = findCredential(vault, name, env);
  if (!found) throw new CliError(`No credential called ${name}. Try keys search.`, EXIT.notFound);
  return found;
}

function fieldLabel(def: KindDef | undefined, key: string): string {
  return def?.fields.find((f) => f.key === key)?.label ?? key;
}

/** A field key from what was typed: its key or label, without case, spaces or dashes. */
function resolveField(def: KindDef | undefined, keys: readonly string[], typed: string) {
  const want = normalize(typed);
  const known = def?.fields.map((f) => f.key) ?? [];
  const candidates = [...new Set([...known, ...keys])];
  return candidates.find(
    (key) => normalize(key) === want || normalize(fieldLabel(def, key)) === want,
  );
}

/**
 * One value. Without a field, the kind's main secret, or the only field that has
 * a value. Files aren't values here.
 */
export function getValue(
  vault: VaultDoc,
  name: string,
  field?: string,
  env?: string,
): { field: string; value: string } {
  const { current } = requireCredential(vault, name, env);
  const def = kindDef(current.kind, vault.customKinds);
  const filled = Object.keys(current.fields).filter((key) => current.fields[key]);
  const describe = () =>
    filled.length > 0
      ? `Fields: ${filled.map((key) => fieldLabel(def, key)).join(', ')}.`
      : 'It has no values.';
  let key: string | undefined;
  if (field !== undefined) {
    key = resolveField(def, filled, field);
    if (key === undefined || !current.fields[key]) {
      throw new CliError(`${current.name} has no ${field}. ${describe()}`, EXIT.notFound);
    }
  } else if (def?.mainSecret && current.fields[def.mainSecret]) {
    key = def.mainSecret;
  } else if (filled.length === 1) {
    key = filled[0];
  }
  if (key === undefined) {
    throw new CliError(`Say which field of ${current.name}. ${describe()}`, EXIT.usage);
  }
  return { field: key, value: current.fields[key] ?? '' };
}

/**
 * The env vars for every live credential with `tag` (and `env`, when given): the
 * same mapping and warnings as the web's `.env` export.
 */
export function envEntries(
  vault: VaultDoc,
  tag: string,
  env?: string,
): { entries: DotenvEntry[]; warnings: string[]; count: number } {
  const found = findTagByName(tag, vault.tags);
  if (!found) {
    const names = vault.tags.map((t) => t.name);
    throw new CliError(
      `No tag called ${tag}.${names.length > 0 ? ` Tags: ${names.join(', ')}.` : ''}`,
      EXIT.notFound,
    );
  }
  const environment = parseEnv(env);
  const { entries, warnings, count } = exportDotenvFor(vault, {
    tags: [found.id],
    ...(environment ? { environment } : {}),
  });
  return { entries, warnings, count };
}

export interface SetRequest {
  name: string;
  field: string;
  value: string;
  /** For a new credential. Defaults to the web's default kind. */
  kind?: string;
  env?: string;
}

/**
 * Sets one field, as a new version (history keeps the old value). Creates the
 * credential when no live one has that name. Run inside `Session.save`, so a
 * save racing another device re-applies like any web edit.
 */
export function setValue(
  draft: VaultDoc,
  request: SetRequest,
): { created: boolean; field: string } {
  const value = request.value.replace(/\r?\n$/, '');
  if (!value) throw new CliError('The value is empty. Pipe it in on stdin.', EXIT.usage);
  const found = findCredential(draft, request.name, request.env);
  if (found) {
    if (request.kind !== undefined) {
      throw new CliError(
        `${found.current.name} exists. --kind is only for a new credential.`,
        EXIT.usage,
      );
    }
    const def = kindDef(found.current.kind, draft.customKinds);
    const field = fieldFor(def, Object.keys(found.current.fields), request.field);
    appendVersion(found.credential, {
      ...found.current,
      fields: { ...found.current.fields, [field]: value },
    });
    return { created: false, field };
  }
  const kindId = request.kind === undefined ? DEFAULT_KIND : kindIdFor(draft, request.kind);
  const def = kindDef(kindId, draft.customKinds);
  const field = fieldFor(def, [], request.field);
  const environment = parseEnv(request.env);
  const credential: Credential = { id: newId(), versions: [] };
  draft.credentials[credential.id] = credential;
  appendVersion(
    credential,
    {
      kind: kindId,
      name: request.name.trim(),
      tags: [],
      ...(environment ? { environment } : {}),
      notes: '',
      fields: { [field]: value },
      files: {},
      env: {},
    },
    [],
  );
  return { created: true, field };
}

function kindIdFor(vault: VaultDoc, typed: string): string {
  const result = resolveKind(typed, vault.customKinds);
  if (result.ok) return result.kind.id;
  throw new CliError(result.message, EXIT.usage);
}

/** A field the kind has (by key or label), or any name for kinds that take any field. */
function fieldFor(def: KindDef | undefined, existing: readonly string[], typed: string): string {
  if (!def || def.acceptsAnyField) return resolveField(def, existing, typed) ?? typed.trim();
  const key = resolveField(def, existing, typed);
  if (key !== undefined) return key;
  throw new CliError(
    `A ${def.label} has no ${typed}. Fields: ${def.fields.map((f) => f.label).join(', ')}.`,
    EXIT.usage,
  );
}
