import {
  type DotenvEntry,
  ENV_OFF,
  envPlan,
  exportDotenvFor,
  FILE_ENV_PREFIX,
  isValidEnvName,
} from '@/core/env';
import {
  appleKeyIdFromFileName,
  fileNameError,
  missingSecret,
  removeFile,
  renameFile,
} from '@/core/files';
import { providerLabel } from '@/core/history';
import {
  changeKindFields,
  DEFAULT_KIND,
  isSecretField,
  kind as kindDef,
  kindLabel,
  type KindDef,
  normalize,
  parseEnvironment,
  resolveKind,
} from '@/core/kinds';
import { appendVersion, currentVersion } from '@/core/merge';
import type {
  Credential,
  CredentialVersion,
  Environment,
  ExpiresSource,
  FileRef,
  VaultDoc,
} from '@/core/model';
import { newId } from '@/core/model';
import { rotateUrl } from '@/core/providers';
import { rows, tagsOf } from '@/core/select';
import { deleteTag, findTagByName, makeTag, tagCounts, tagNameError } from '@/core/tags';

import { CliError, EXIT } from './errors';

/**
 * What the CLI's commands do to a vault document, with no I/O: the agent
 * (`agent.ts`) runs these on the unlocked vault. Listing, search, `describe`
 * and `listTags` never return values; `getValue`, `env` and `set` are the only
 * ones that touch them, and `getValue` only for a field named explicitly.
 */

/**
 * Which credential a command means: by `id` exactly, or by `name` without case,
 * narrowed by `env` when several share a name.
 */
export interface CredentialRef {
  name?: string;
  id?: string;
  env?: string;
}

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

/** Live credentials, or with `deleted` the ones in Recently deleted. */
function live(
  vault: VaultDoc,
  deleted = false,
): { credential: Credential; current: CredentialVersion }[] {
  return Object.values(vault.credentials)
    .map((credential) => ({ credential, current: currentVersion(credential) }))
    .filter(({ current }) => Boolean(current.deleted) === deleted);
}

export function parseEnv(value: string | undefined): Environment | undefined {
  if (value === undefined) return undefined;
  const result = parseEnvironment(value);
  if (!result.ok) throw new CliError(result.message, EXIT.usage);
  return result.environment;
}

/**
 * The credential `ref` names: by id exactly, else by name without case (an id typed
 * as the name works too). Undefined when there's none; throws a usage error listing
 * the matches when several share the name.
 */
export function findCredential(
  vault: VaultDoc,
  ref: CredentialRef,
  deleted = false,
): { credential: Credential; current: CredentialVersion } | undefined {
  const all = live(vault, deleted);
  if (ref.id !== undefined) return all.find(({ credential }) => credential.id === ref.id);
  const name = ref.name ?? '';
  const environment = parseEnv(ref.env);
  const byId = all.find(({ credential }) => credential.id === name);
  if (byId) return byId;
  const key = name.trim().toLocaleLowerCase();
  const matches = all.filter(
    ({ current }) =>
      current.name.trim().toLocaleLowerCase() === key &&
      (environment === undefined || current.environment === environment),
  );
  if (matches.length > 1) {
    const lines = matches.map(
      ({ credential, current }) =>
        `  ${credential.id}  ${current.name}  ${kindLabel(current.kind, vault.customKinds)}  ${current.environment ?? 'no environment'}`,
    );
    throw new CliError(
      `${matches.length} credentials are called ${name}:\n${lines.join('\n')}\nAdd --env, or pick one with --id.`,
      EXIT.usage,
    );
  }
  return matches[0];
}

export function requireCredential(vault: VaultDoc, ref: CredentialRef) {
  const found = findCredential(vault, ref);
  if (found) return found;
  throw new CliError(
    ref.id === undefined
      ? `No credential called ${ref.name ?? ''}. Try keys search.`
      : `No credential has the id ${ref.id}. Try keys ls --ids.`,
    EXIT.notFound,
  );
}

/** A credential in Recently deleted, for `keys restore`. */
function requireDeleted(vault: VaultDoc, ref: CredentialRef) {
  const found = findCredential(vault, ref, true);
  if (found) return found;
  const what = ref.id === undefined ? (ref.name ?? '') : `the id ${ref.id}`;
  throw new CliError(
    findCredential(vault, ref)
      ? `${what} isn’t deleted.`
      : `Nothing in Recently deleted matches ${what}.`,
    EXIT.notFound,
  );
}

/** The provider's label and where to rotate it, as the web's detail shows them. */
function providerInfo(v: CredentialVersion): { provider?: string; providerUrl?: string } {
  const label = providerLabel(v);
  const url = rotateUrl(v.provider, v.providerCredential);
  return { ...(label ? { provider: label } : {}), ...(url ? { providerUrl: url } : {}) };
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

/** One field of a credential, described without its value. */
export interface FieldInfo {
  key: string;
  label: string;
  /** Whether it has a value. */
  set: boolean;
  /** Whether the kind hides it (unknown fields count as secret). */
  secret: boolean;
  env?: EnvInfo;
}

/**
 * The env var a field or file goes in. `source` is `own` when the credential's
 * own `env` entry names it, else `default` (its kind, provider or name).
 * `exported` is false for an own entry `envPlan` skips: an empty field, an
 * invalid name, a name another field already took, or an entry that turns the
 * export off (`off`, with an empty `name`).
 */
export interface EnvInfo {
  name: string;
  source: 'own' | 'default';
  exported: boolean;
  off?: true;
}

/** A credential described for `keys show`: everything but values and notes' text. */
export interface Detail {
  id: string;
  name: string;
  kind: string;
  kindId: string;
  tags: string[];
  environment?: Environment;
  expiresAt?: string;
  /** The provider and its credential ("Stripe secret key"), and where to rotate it. */
  provider?: string;
  providerUrl?: string;
  /** Characters in the notes; the notes themselves may hold secrets. */
  notesLength: number;
  /** The kind's fields in its order, then any others the credential has. */
  fields: FieldInfo[];
  files: { name: string; size: number; type?: string; env?: EnvInfo }[];
  /** Why an env name was skipped: names credentials, fields and variables, never values. */
  envWarnings: string[];
}

/** Each field's and file's env var, keyed as `CredentialVersion.env` is. */
function envInfo(vault: VaultDoc, current: CredentialVersion) {
  const plan = envPlan(current, vault.customKinds);
  const info = new Map<string, EnvInfo>();
  for (const { field, name } of plan.names) {
    info.set(field, {
      name,
      source: current.env[field] === name ? 'own' : 'default',
      exported: true,
    });
  }
  for (const [key, name] of Object.entries(current.env)) {
    if (info.has(key)) continue;
    info.set(key, {
      name,
      source: 'own',
      exported: false,
      ...(name === ENV_OFF ? { off: true } : {}),
    });
  }
  return { info, warnings: plan.warnings };
}

export function describe(vault: VaultDoc, ref: CredentialRef): Detail {
  const { credential, current } = requireCredential(vault, ref);
  const def = kindDef(current.kind, vault.customKinds);
  const keys = [
    ...new Set([...(def?.fields.map((f) => f.key) ?? []), ...Object.keys(current.fields)]),
  ];
  const env = envInfo(vault, current);
  const withEnv = (key: string) => {
    const found = env.info.get(key);
    return found ? { env: found } : {};
  };
  return {
    id: credential.id,
    name: current.name,
    kind: kindLabel(current.kind, vault.customKinds),
    kindId: current.kind,
    tags: tagsOf(current, vault.tags).map((t) => t.name),
    ...(current.environment ? { environment: current.environment } : {}),
    ...(current.expiresAt ? { expiresAt: current.expiresAt } : {}),
    ...providerInfo(current),
    notesLength: current.notes.length,
    fields: keys.map((key) => ({
      key,
      label: fieldLabel(def, key),
      set: Boolean(current.fields[key]),
      secret: isSecretField(current.kind, key, vault.customKinds),
      ...withEnv(key),
    })),
    files: Object.entries(current.files).map(([name, file]) => ({
      name,
      size: file.size,
      ...(file.type ? { type: file.type } : {}),
      ...withEnv(`${FILE_ENV_PREFIX}${name}`),
    })),
    envWarnings: env.warnings,
  };
}

/** One value, only for a field named explicitly. Files aren't values here. */
export function getValue(
  vault: VaultDoc,
  ref: CredentialRef,
  field: string | undefined,
): { field: string; value: string; secret: boolean } {
  const { current } = requireCredential(vault, ref);
  const def = kindDef(current.kind, vault.customKinds);
  const filled = Object.keys(current.fields).filter((key) => current.fields[key]);
  const fields =
    filled.length > 0
      ? `Fields: ${filled.map((key) => fieldLabel(def, key)).join(', ')}.`
      : 'It has no values.';
  if (field === undefined) {
    throw new CliError(`Say which field of ${current.name}. ${fields}`, EXIT.usage);
  }
  const key = resolveField(def, filled, field);
  if (key === undefined || !current.fields[key]) {
    throw new CliError(`${current.name} has no ${field}. ${fields}`, EXIT.notFound);
  }
  return {
    field: key,
    value: current.fields[key] ?? '',
    secret: isSecretField(current.kind, key, vault.customKinds),
  };
}

/** A credential's notes, for `keys get --notes`. Notes may hold secrets, so they count as secret. */
export function getNotes(
  vault: VaultDoc,
  ref: CredentialRef,
): { field: string; value: string; secret: true } {
  const { current } = requireCredential(vault, ref);
  if (!current.notes) throw new CliError(`${current.name} has no notes.`, EXIT.notFound);
  return { field: 'notes', value: current.notes, secret: true };
}

/** The object id of an attached file: its exact name, else its name without case. */
export function fileRef(
  vault: VaultDoc,
  ref: CredentialRef,
  file: string,
): { name: string; id: string; size: number } {
  const { current } = requireCredential(vault, ref);
  const name = fileName(current, file);
  const found = current.files[name];
  if (!found) throw new CliError(`${current.name} has no file ${file}.`, EXIT.notFound);
  return { name, id: found.id, size: found.size };
}

/** An attached file's name: exact, else without case. Throws listing the files when there's none. */
function fileName(current: CredentialVersion, file: string): string {
  const names = Object.keys(current.files);
  const name =
    names.find((n) => n === file) ??
    names.find((n) => n.toLocaleLowerCase() === file.toLocaleLowerCase());
  if (name !== undefined) return name;
  throw new CliError(
    `${current.name} has no file ${file}. ${names.length > 0 ? `Files: ${names.join(', ')}.` : 'It has no files.'}`,
    EXIT.notFound,
  );
}

/** One line of `keys tags`. */
export interface TagInfo {
  name: string;
  icon: string;
  colour: string;
  /** Live credentials with this tag. */
  count: number;
}

export function listTags(vault: VaultDoc): TagInfo[] {
  const counts = tagCounts(vault);
  return vault.tags.map((t) => ({
    name: t.name,
    icon: t.icon,
    colour: t.colour,
    count: counts.get(t.id) ?? 0,
  }));
}

/**
 * The env vars for every live credential with `tag` (and `env`, when given): the
 * same mapping and warnings as the web's `.env` export, without risky names
 * (`src/core/risky-env.ts`) other than those in `allow`.
 */
export function envEntries(
  vault: VaultDoc,
  tag: string,
  env?: string,
  allow: readonly string[] = [],
): { entries: DotenvEntry[]; warnings: string[]; count: number } {
  const found = requireTag(vault, tag);
  const environment = parseEnv(env);
  const { entries, warnings, count } = exportDotenvFor(vault, {
    tags: [found.id],
    ...(environment ? { environment } : {}),
    guard: { allow },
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
  const found = findCredential(draft, { name: request.name, env: request.env });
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

export function kindIdFor(vault: VaultDoc, typed: string): string {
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

/** A change to a credential or a tag, other than a value: `keys tag`, `rename`, `kind` and the tag commands. */
export type Edit =
  | { type: 'tag'; ref: CredentialRef; tags: string[] }
  | { type: 'untag'; ref: CredentialRef; tags: string[] }
  | { type: 'rename'; ref: CredentialRef; to: string }
  | { type: 'kind'; ref: CredentialRef; kind: string }
  /** `name` undefined clears the credential's own entry; `ENV_OFF` turns the export off. */
  | { type: 'env-name'; ref: CredentialRef; target: EnvTarget; name?: string }
  | { type: 'tag-rename'; tag: string; to: string }
  | { type: 'tag-delete'; tag: string }
  /** `date` (an ISO time) undefined clears the expiry. */
  | { type: 'expiry'; ref: CredentialRef; date?: string; source: ExpiresSource; never?: true }
  | { type: 'unset'; ref: CredentialRef; field: string }
  /** An empty `notes` removes them. */
  | { type: 'notes'; ref: CredentialRef; notes: string }
  /** `environment` undefined clears it. */
  | { type: 'environment'; ref: CredentialRef; environment?: string }
  /** `expiry` is the date read again from the files after the change, when the credential reads it. */
  | { type: 'attach'; ref: CredentialRef; name: string; file: FileRef; expiry?: ExpiryUpdate }
  | { type: 'detach'; ref: CredentialRef; file: string; expiry?: ExpiryUpdate }
  | { type: 'file-rename'; ref: CredentialRef; file: string; to: string }
  | { type: 'delete'; ref: CredentialRef }
  | { type: 'restore'; ref: CredentialRef };

/** An expiry read again from a credential: a date, or none when it says it never expires. */
export interface ExpiryUpdate {
  expiresAt?: string;
  expiresSource?: ExpiresSource;
}

/** A field (by key or label) or an attached file, for `keys env-name`. */
export type EnvTarget = { field: string } | { file: string };

/** What an edit did, in words for the terminal. `changed` is false when there was nothing to do. */
export interface EditResult {
  changed: boolean;
  message: string;
}

/** A new version of `found` with `change` applied, like every web edit. */
function newVersion(
  found: { credential: Credential; current: CredentialVersion },
  change: Partial<CredentialVersion>,
) {
  const { versionId: _id, parents: _parents, createdAt: _created, ...rest } = found.current;
  appendVersion(found.credential, { ...rest, ...change });
}

function requireTag(vault: VaultDoc, name: string) {
  const tag = findTagByName(name, vault.tags);
  if (tag) return tag;
  const names = vault.tags.map((t) => t.name);
  throw new CliError(
    `No tag called ${name}.${names.length > 0 ? ` Tags: ${names.join(', ')}.` : ''}`,
    EXIT.notFound,
  );
}

function addTags(draft: VaultDoc, ref: CredentialRef, names: string[]): EditResult {
  const found = requireCredential(draft, ref);
  const ids = [...found.current.tags];
  const added: string[] = [];
  const created: string[] = [];
  for (const typed of names) {
    if (!typed.trim()) throw new CliError('A tag name can’t be blank.', EXIT.usage);
    let tag = findTagByName(typed, draft.tags);
    if (!tag) {
      tag = makeTag(typed, draft.tags);
      draft.tags.push(tag);
      created.push(tag.name);
    }
    if (!ids.includes(tag.id)) {
      ids.push(tag.id);
      added.push(tag.name);
    }
  }
  const name = found.current.name;
  if (added.length === 0) return { changed: false, message: `${name} already has those tags.` };
  newVersion(found, { tags: ids });
  const made = created.length > 0 ? ` New tags: ${created.join(', ')}.` : '';
  return { changed: true, message: `Tagged ${name} ${added.join(', ')}.${made}` };
}

function removeTags(draft: VaultDoc, ref: CredentialRef, names: string[]): EditResult {
  const found = requireCredential(draft, ref);
  const drop = names.map((n) => requireTag(draft, n));
  const ids = found.current.tags.filter((id) => !drop.some((t) => t.id === id));
  const removed = drop.filter((t) => found.current.tags.includes(t.id)).map((t) => t.name);
  const name = found.current.name;
  if (removed.length === 0) return { changed: false, message: `${name} has none of those tags.` };
  newVersion(found, { tags: ids });
  return { changed: true, message: `Removed ${removed.join(', ')} from ${name}.` };
}

function rename(draft: VaultDoc, ref: CredentialRef, to: string): EditResult {
  const found = requireCredential(draft, ref);
  const name = to.trim();
  if (!name) throw new CliError('The new name is blank.', EXIT.usage);
  if (name === found.current.name) {
    return { changed: false, message: `It’s already called ${name}.` };
  }
  newVersion(found, { name });
  return { changed: true, message: `Renamed ${found.current.name} to ${name}.` };
}

/**
 * Changes the kind only when nothing would be lost: every field with a value
 * must have a place in the new kind (the main secret moves to the new kind's,
 * as on the web), and files need a kind that keeps files. Empty fields drop.
 */
function changeKind(draft: VaultDoc, ref: CredentialRef, typed: string): EditResult {
  const found = requireCredential(draft, ref);
  const { current } = found;
  const to = kindDef(kindIdFor(draft, typed), draft.customKinds);
  if (!to) throw new CliError(`Unknown kind "${typed}".`, EXIT.usage);
  if (to.id === current.kind) {
    return { changed: false, message: `${current.name} is already a ${to.label}.` };
  }
  const from = kindDef(current.kind, draft.customKinds);
  const change = changeKindFields(current.fields, from, to);
  const lost = change.dropped.filter((key) => current.fields[key]);
  const files = to.files ? [] : Object.keys(current.files);
  if (lost.length > 0 || files.length > 0) {
    const what = [
      ...(lost.length > 0 ? [`fields ${lost.map((k) => fieldLabel(from, k)).join(', ')}`] : []),
      ...(files.length > 0 ? [`files ${files.join(', ')}`] : []),
    ];
    throw new CliError(
      `A ${to.label} has no place for ${current.name}’s ${what.join(' and ')}. Nothing changed.`,
      EXIT.usage,
    );
  }
  const env = { ...current.env };
  const moved = change.moved;
  if (moved && env[moved.from] !== undefined) {
    env[moved.to] = env[moved.from] ?? '';
    delete env[moved.from];
  }
  newVersion(found, { kind: to.id, fields: change.fields, env });
  return { changed: true, message: `${current.name} is now a ${to.label}.` };
}

/**
 * Sets the credential's own env var name for a field or file, turns its export
 * off (`ENV_OFF`), or clears it (`name` undefined) so the default applies. The field must be one of its
 * kind's, as `envPlan` requires.
 */
function setEnvName(
  draft: VaultDoc,
  ref: CredentialRef,
  target: EnvTarget,
  typed: string | undefined,
): EditResult {
  const found = requireCredential(draft, ref);
  const { current } = found;
  const def = kindDef(current.kind, draft.customKinds);
  if (def?.acceptsAnyField) {
    throw new CliError(
      `A ${def.label}’s field names are its env var names. Rename the field instead.`,
      EXIT.usage,
    );
  }
  let key: string;
  let what: string;
  if ('file' in target) {
    const name = fileName(current, target.file);
    key = `${FILE_ENV_PREFIX}${name}`;
    what = `file ${name}`;
  } else {
    key = fieldFor(def, def ? [] : Object.keys(current.fields), target.field);
    what = fieldLabel(def, key);
  }
  const env = { ...current.env };
  if (typed === undefined) {
    if (env[key] === undefined) {
      return { changed: false, message: `${current.name} has no env name of its own for ${what}.` };
    }
    delete env[key];
    newVersion(found, { env });
    const fallback = envPlan({ ...current, env }, draft.customKinds).names.find(
      (n) => n.field === key,
    );
    const now = fallback ? `It now uses the default, ${fallback.name}.` : 'It has no env name now.';
    return { changed: true, message: `Cleared ${current.name}’s own env name for ${what}. ${now}` };
  }
  if (typed === ENV_OFF) {
    if (env[key] === ENV_OFF) {
      return { changed: false, message: `${current.name}’s ${what} already isn’t exported.` };
    }
    env[key] = ENV_OFF;
    newVersion(found, { env });
    return { changed: true, message: `${current.name}’s ${what} isn’t exported now.` };
  }
  const name = typed.trim();
  if (!isValidEnvName(name)) {
    throw new CliError(
      `${name || 'A blank name'} isn’t a valid env var name. Use letters, digits and _, not starting with a digit.`,
      EXIT.usage,
    );
  }
  if (env[key] === name) {
    return { changed: false, message: `${current.name}’s ${what} already goes in ${name}.` };
  }
  env[key] = name;
  newVersion(found, { env });
  const warnings = envPlan({ ...current, env }, draft.customKinds).warnings;
  const note = warnings.length > 0 ? `\n${warnings.join('\n')}` : '';
  return { changed: true, message: `${current.name}’s ${what} now goes in ${name}.${note}` };
}

function renameTag(draft: VaultDoc, typed: string, to: string): EditResult {
  const tag = requireTag(draft, typed);
  const name = to.trim();
  const error = tagNameError(name, draft.tags, tag.id);
  if (error) throw new CliError(error, EXIT.usage);
  if (name === tag.name) return { changed: false, message: `It’s already called ${name}.` };
  const old = tag.name;
  tag.name = name;
  return { changed: true, message: `Renamed tag ${old} to ${name}.` };
}

function removeTag(draft: VaultDoc, typed: string): EditResult {
  const tag = requireTag(draft, typed);
  const count = deleteTag(draft, tag.id);
  const from = count === 1 ? '1 credential' : `${count} credentials`;
  return {
    changed: true,
    message: `Deleted ${tag.name}.${count > 0 ? ` Removed it from ${from}.` : ''}`,
  };
}

/**
 * Applies `edit` to a draft inside `Session.save`, so every change is a new
 * version and a save racing another device re-applies like any web edit.
 */
export function applyEdit(draft: VaultDoc, edit: Edit): EditResult {
  switch (edit.type) {
    case 'tag':
      return addTags(draft, edit.ref, edit.tags);
    case 'untag':
      return removeTags(draft, edit.ref, edit.tags);
    case 'rename':
      return rename(draft, edit.ref, edit.to);
    case 'kind':
      return changeKind(draft, edit.ref, edit.kind);
    case 'env-name':
      return setEnvName(draft, edit.ref, edit.target, edit.name);
    case 'tag-rename':
      return renameTag(draft, edit.tag, edit.to);
    case 'tag-delete':
      return removeTag(draft, edit.tag);
    case 'expiry':
      return setExpiry(draft, edit);
    case 'unset':
      return unsetField(draft, edit.ref, edit.field);
    case 'notes':
      return setNotes(draft, edit.ref, edit.notes);
    case 'environment':
      return setEnvironment(draft, edit.ref, edit.environment);
    case 'attach':
      return attachFile(draft, edit);
    case 'detach':
      return detachFile(draft, edit);
    case 'file-rename':
      return fileRename(draft, edit.ref, edit.file, edit.to);
    case 'delete':
      return setDeleted(draft, edit.ref, true);
    case 'restore':
      return setDeleted(draft, edit.ref, false);
    default:
      throw new CliError('Unknown change.', EXIT.usage);
  }
}

type Content = Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'>;

/** The current version's content, to change and append as a new version. */
function contentOf(current: CredentialVersion): Content {
  const { versionId: _id, parents: _parents, createdAt: _created, ...rest } = current;
  return structuredClone(rest);
}

/** `content` with its expiry replaced by `update` (none when it's empty). */
function withExpiry(content: Content, update: ExpiryUpdate): Content {
  const { expiresAt: _at, expiresSource: _source, ...rest } = content;
  return {
    ...rest,
    ...(update.expiresAt ? { expiresAt: update.expiresAt } : {}),
    ...(update.expiresAt && update.expiresSource ? { expiresSource: update.expiresSource } : {}),
  };
}

/** Whether the credential's expiry is read from itself (the editor's "Read from the credential"). */
export function readsExpiry(current: CredentialVersion): boolean {
  return Boolean(current.expiresAt && current.expiresSource && current.expiresSource !== 'manual');
}

function day(iso: string | undefined): string {
  return iso ? iso.slice(0, 10) : '';
}

/** What a re-read expiry says, for the end of a message. */
function expiryNote(before: CredentialVersion, update: ExpiryUpdate | undefined): string {
  if (!update) return '';
  if (!update.expiresAt) return ' It says it never expires now, so it has no expiry.';
  if (update.expiresAt === before.expiresAt) return '';
  return ` Expiry read again: ${day(update.expiresAt)}.`;
}

function setExpiry(draft: VaultDoc, edit: Extract<Edit, { type: 'expiry' }>): EditResult {
  const found = requireCredential(draft, edit.ref);
  const { current } = found;
  const name = current.name;
  if (edit.date === undefined) {
    if (!current.expiresAt) {
      return {
        changed: false,
        message: edit.never
          ? `${name} says it never expires. It has no expiry.`
          : `${name} has no expiry.`,
      };
    }
    appendVersion(found.credential, withExpiry(contentOf(current), {}));
    return {
      changed: true,
      message: edit.never
        ? `${name} says it never expires. Cleared its expiry.`
        : `Cleared ${name}’s expiry.`,
    };
  }
  if (current.expiresAt === edit.date && current.expiresSource === edit.source) {
    return { changed: false, message: `${name} already expires ${day(edit.date)}.` };
  }
  appendVersion(
    found.credential,
    withExpiry(contentOf(current), { expiresAt: edit.date, expiresSource: edit.source }),
  );
  const how = edit.source === 'manual' ? '' : ' (read from the credential)';
  return { changed: true, message: `${name} expires ${day(edit.date)}${how}.` };
}

function unsetField(draft: VaultDoc, ref: CredentialRef, typed: string): EditResult {
  const found = requireCredential(draft, ref);
  const { current } = found;
  const def = kindDef(current.kind, draft.customKinds);
  const key = resolveField(def, Object.keys(current.fields), typed);
  if (key === undefined) throw new CliError(`${current.name} has no ${typed}.`, EXIT.notFound);
  const label = fieldLabel(def, key);
  if (!(key in current.fields)) {
    return { changed: false, message: `${current.name}’s ${label} is already empty.` };
  }
  const fields = { ...current.fields };
  delete fields[key];
  const missing = missingSecret(def, fields, current.files);
  if (missing) {
    throw new CliError(
      `${current.name} needs its ${missing.label.toLowerCase()}. Set a new one with keys set instead.`,
      EXIT.usage,
    );
  }
  const env = { ...current.env };
  // An any-field kind's field is its own env var; a fixed field keeps its env name for later.
  if (def?.acceptsAnyField || !def) delete env[key];
  appendVersion(found.credential, { ...contentOf(current), fields, env });
  return { changed: true, message: `Cleared ${current.name}’s ${label}.` };
}

function setNotes(draft: VaultDoc, ref: CredentialRef, notes: string): EditResult {
  const found = requireCredential(draft, ref);
  const { current } = found;
  if (current.notes === notes) {
    return {
      changed: false,
      message: notes
        ? `${current.name}’s notes are already that.`
        : `${current.name} has no notes.`,
    };
  }
  appendVersion(found.credential, { ...contentOf(current), notes });
  return {
    changed: true,
    message: notes ? `Saved ${current.name}’s notes.` : `Removed ${current.name}’s notes.`,
  };
}

function setEnvironment(
  draft: VaultDoc,
  ref: CredentialRef,
  typed: string | undefined,
): EditResult {
  const found = requireCredential(draft, ref);
  const { current } = found;
  const environment = parseEnv(typed);
  if (current.environment === environment) {
    return {
      changed: false,
      message: environment
        ? `${current.name} is already ${environment}.`
        : `${current.name} has no environment.`,
    };
  }
  const { environment: _old, ...rest } = contentOf(current);
  appendVersion(found.credential, { ...rest, ...(environment ? { environment } : {}) });
  return {
    changed: true,
    message: environment
      ? `${current.name} is ${environment} now.`
      : `Cleared ${current.name}’s environment.`,
  };
}

/** Checks a kind keeps files, as the editor shows its Files group only for those. */
function requireFilesKind(vault: VaultDoc, current: CredentialVersion): void {
  const def = kindDef(current.kind, vault.customKinds);
  if (def && !def.files) {
    throw new CliError(`A ${def.label} doesn’t keep files.`, EXIT.usage);
  }
}

/** The kind whose `key_id` field an `AuthKey_<id>.p8` name fills. */
const APPLE_KEY_KIND = 'apple.p8';

/** The name an attached file is saved under, checked as the web checks it. Same name replaces. */
export function attachName(vault: VaultDoc, ref: CredentialRef, typed: string): string {
  const { current } = requireCredential(vault, ref);
  requireFilesKind(vault, current);
  const name = typed.trim();
  const same = Object.keys(current.files).find(
    (n) => n.toLocaleLowerCase() === name.toLocaleLowerCase(),
  );
  const error = fileNameError(name, current.files, same);
  if (error) throw new CliError(error, EXIT.usage);
  return same ?? name;
}

function attachFile(draft: VaultDoc, edit: Extract<Edit, { type: 'attach' }>): EditResult {
  const found = requireCredential(draft, edit.ref);
  const { current } = found;
  const name = attachName(draft, edit.ref, edit.name);
  const replacing = name in current.files;
  let content: Content = { ...contentOf(current), files: { ...current.files, [name]: edit.file } };
  // As the web editor: an Apple key's empty Key ID comes from its AuthKey_<id>.p8 name.
  const keyId = current.kind === APPLE_KEY_KIND ? appleKeyIdFromFileName(name) : undefined;
  const fillKeyId = keyId !== undefined && !current.fields.key_id;
  if (fillKeyId) content = { ...content, fields: { ...content.fields, key_id: keyId } };
  if (edit.expiry) content = withExpiry(content, edit.expiry);
  appendVersion(found.credential, content);
  const verb = replacing ? `Replaced ${name} on` : `Attached ${name} to`;
  const keyNote = fillKeyId ? ` Key ID ${keyId}, from the file name.` : '';
  return {
    changed: true,
    message: `${verb} ${current.name}.${keyNote}${expiryNote(current, edit.expiry)}`,
  };
}

function detachFile(draft: VaultDoc, edit: Extract<Edit, { type: 'detach' }>): EditResult {
  const found = requireCredential(draft, edit.ref);
  const { current } = found;
  const name = fileName(current, edit.file);
  const next = removeFile(current, name);
  const def = kindDef(current.kind, draft.customKinds);
  const missing = missingSecret(def, current.fields, next.files);
  if (missing) {
    throw new CliError(
      `${current.name} needs its ${missing.label.toLowerCase()} or a file. Attach the new file first, or set the ${missing.label.toLowerCase()}.`,
      EXIT.usage,
    );
  }
  let content: Content = { ...contentOf(current), ...next };
  if (edit.expiry) content = withExpiry(content, edit.expiry);
  appendVersion(found.credential, content);
  return {
    changed: true,
    message: `Removed ${name} from ${current.name}.${expiryNote(current, edit.expiry)}`,
  };
}

function fileRename(draft: VaultDoc, ref: CredentialRef, file: string, to: string): EditResult {
  const found = requireCredential(draft, ref);
  const { current } = found;
  const name = fileName(current, file);
  let next;
  try {
    next = renameFile(current, name, to);
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : 'Can’t rename it.', EXIT.usage);
  }
  if (next === current) return { changed: false, message: `It’s already called ${name}.` };
  appendVersion(found.credential, { ...contentOf(current), ...next });
  return { changed: true, message: `Renamed ${name} to ${to.trim()} on ${current.name}.` };
}

/** Moves a credential to Recently deleted, or back, as the web's More menu does. */
function setDeleted(draft: VaultDoc, ref: CredentialRef, deleted: boolean): EditResult {
  const found = deleted ? requireCredential(draft, ref) : requireDeleted(draft, ref);
  const { current } = found;
  appendVersion(found.credential, { ...contentOf(current), deleted });
  return {
    changed: true,
    message: deleted
      ? `Deleted ${current.name}. It’s in Recently deleted; keys restore brings it back.`
      : `Restored ${current.name}.`,
  };
}

/** What `keys new` saves: its first version, made by `newCredential`. */
export interface NewCredential {
  name: string;
  kind: string;
  /** Tag names; missing ones are made as `keys tag` makes them. */
  tags: string[];
  env?: string;
}

/** The new credential's name, checked free: no live credential has it in that environment. */
export function checkNewName(vault: VaultDoc, name: string, env: string | undefined): string {
  const trimmed = name.trim();
  if (!trimmed) throw new CliError('Give it a name.', EXIT.usage);
  const environment = parseEnv(env);
  const taken = live(vault).find(
    ({ current }) =>
      current.name.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase() &&
      current.environment === environment,
  );
  if (taken) {
    throw new CliError(
      `${taken.current.name} exists${environment ? ` in ${environment}` : ''}. Pick another name.`,
      EXIT.usage,
    );
  }
  return trimmed;
}

/**
 * Adds a credential with `content` as its first version, tagged with `tags` by
 * name (missing tags made as the web makes them). Run inside `Session.save`.
 */
export function addCredential(draft: VaultDoc, content: Content, tags: string[]): string[] {
  const ids: string[] = [];
  const created: string[] = [];
  for (const typed of tags) {
    if (!typed.trim()) throw new CliError('A tag name can’t be blank.', EXIT.usage);
    let tag = findTagByName(typed, draft.tags);
    if (!tag) {
      tag = makeTag(typed, draft.tags);
      draft.tags.push(tag);
      created.push(tag.name);
    }
    if (!ids.includes(tag.id)) ids.push(tag.id);
  }
  checkNewName(draft, content.name, content.environment);
  const credential: Credential = { id: newId(), versions: [] };
  draft.credentials[credential.id] = credential;
  appendVersion(credential, { ...content, tags: ids }, []);
  return created;
}

/** A kind's label and fields, for `keys new` messages. */
export function fieldLabels(vault: VaultDoc, kindId: string, keys: string[]): string[] {
  const def = kindDef(kindId, vault.customKinds);
  return keys.map((key) => fieldLabel(def, key));
}
