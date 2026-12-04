import { type DotenvEntry, exportDotenvFor } from '@/core/env';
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
import type { Credential, CredentialVersion, Environment, VaultDoc } from '@/core/model';
import { newId } from '@/core/model';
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
 * The credential `ref` names: by id exactly, else by name without case (an id typed
 * as the name works too). Undefined when there's none; throws a usage error listing
 * the matches when several share the name.
 */
export function findCredential(
  vault: VaultDoc,
  ref: CredentialRef,
): { credential: Credential; current: CredentialVersion } | undefined {
  const all = live(vault);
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

function requireCredential(vault: VaultDoc, ref: CredentialRef) {
  const found = findCredential(vault, ref);
  if (found) return found;
  throw new CliError(
    ref.id === undefined
      ? `No credential called ${ref.name ?? ''}. Try keys search.`
      : `No credential has the id ${ref.id}. Try keys ls --ids.`,
    EXIT.notFound,
  );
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
  /** Characters in the notes; the notes themselves may hold secrets. */
  notesLength: number;
  /** The kind's fields in its order, then any others the credential has. */
  fields: FieldInfo[];
  files: { name: string; size: number; type?: string }[];
}

export function describe(vault: VaultDoc, ref: CredentialRef): Detail {
  const { credential, current } = requireCredential(vault, ref);
  const def = kindDef(current.kind, vault.customKinds);
  const keys = [
    ...new Set([...(def?.fields.map((f) => f.key) ?? []), ...Object.keys(current.fields)]),
  ];
  return {
    id: credential.id,
    name: current.name,
    kind: kindLabel(current.kind, vault.customKinds),
    kindId: current.kind,
    tags: tagsOf(current, vault.tags).map((t) => t.name),
    ...(current.environment ? { environment: current.environment } : {}),
    ...(current.expiresAt ? { expiresAt: current.expiresAt } : {}),
    notesLength: current.notes.length,
    fields: keys.map((key) => ({
      key,
      label: fieldLabel(def, key),
      set: Boolean(current.fields[key]),
      secret: isSecretField(current.kind, key, vault.customKinds),
    })),
    files: Object.entries(current.files).map(([name, file]) => ({
      name,
      size: file.size,
      ...(file.type ? { type: file.type } : {}),
    })),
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

/** The object id of an attached file: its exact name, else its name without case. */
export function fileRef(
  vault: VaultDoc,
  ref: CredentialRef,
  file: string,
): { name: string; id: string; size: number } {
  const { current } = requireCredential(vault, ref);
  const names = Object.keys(current.files);
  const name =
    names.find((n) => n === file) ??
    names.find((n) => n.toLocaleLowerCase() === file.toLocaleLowerCase());
  const found = name === undefined ? undefined : current.files[name];
  if (name === undefined || !found) {
    throw new CliError(
      `${current.name} has no file ${file}. ${names.length > 0 ? `Files: ${names.join(', ')}.` : 'It has no files.'}`,
      EXIT.notFound,
    );
  }
  return { name, id: found.id, size: found.size };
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
 * same mapping and warnings as the web's `.env` export.
 */
export function envEntries(
  vault: VaultDoc,
  tag: string,
  env?: string,
): { entries: DotenvEntry[]; warnings: string[]; count: number } {
  const found = requireTag(vault, tag);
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

/** A change to a credential or a tag, other than a value: `keys tag`, `rename`, `kind` and the tag commands. */
export type Edit =
  | { type: 'tag'; ref: CredentialRef; tags: string[] }
  | { type: 'untag'; ref: CredentialRef; tags: string[] }
  | { type: 'rename'; ref: CredentialRef; to: string }
  | { type: 'kind'; ref: CredentialRef; kind: string }
  | { type: 'tag-rename'; tag: string; to: string }
  | { type: 'tag-delete'; tag: string };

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
    case 'tag-rename':
      return renameTag(draft, edit.tag, edit.to);
    case 'tag-delete':
      return removeTag(draft, edit.tag);
    default:
      throw new CliError('Unknown change.', EXIT.usage);
  }
}
