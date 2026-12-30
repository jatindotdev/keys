import { type DotenvEntry, exportDotenv, exportDotenvFor } from '@/core/env';
import {
  contentOf,
  describeChanges,
  newestFirst,
  providerLabel,
  restoreVersion,
  sameContent,
  versionTitle,
} from '@/core/history';
import {
  hasCapability,
  isSecretField,
  kind as kindDef,
  kindLabel,
  normalize,
  parseEnvironment,
} from '@/core/kinds';
import { appendVersion, heads } from '@/core/merge';
import {
  type Credential,
  type CredentialVersion,
  isTagColour,
  type SlotType,
  TAG_COLOURS,
  type VaultDoc,
} from '@/core/model';
import { credentialsWithShape, findProvider } from '@/core/providers';
import { isRotationDays, ROTATION_DAYS } from '@/core/rotation';
import { rows, tagsOf } from '@/core/select';
import { findTagByName, makeTag, TAG_ICON_IDS, tagNameError } from '@/core/tags';
import type { UnknownSlot } from '@/vault/types';

import { CliError, EXIT } from './errors';
import {
  type CredentialRef,
  type EditResult,
  findCredential,
  requireCredential,
  type Summary,
} from './vault-ops';

/**
 * The vault side of the CLI's views, history, rotation, provider, tag appearance,
 * one-time codes, unlock slots and `.env` for one or every credential. Pure, like
 * `vault-ops.ts`: the agent runs these on the unlocked vault, changes inside
 * `Session.save`. Nothing here returns a value except `totpSeed` and `envScope`.
 */

/** The web's attention views and Recently deleted, as `keys ls` flags. */
export const VIEWS = ['expiring', 'rotation', 'conflicts', 'deleted'] as const;
export type ListView = (typeof VIEWS)[number];

/** One line of a view: the `ls` summary plus what put it there. */
export interface ViewItem extends Summary {
  /** Days until it expires; negative once expired. */
  expiresInDays?: number;
  /** Days until rotation is due; negative when overdue. */
  rotationDueInDays?: number;
  /** When it was deleted (the deleting version's time). */
  deletedAt?: string;
  /** How many versions are heads: two or more is an edit in two places. */
  heads?: number;
}

function secretKeys(vault: VaultDoc) {
  return (kind: string, key: string) => isSecretField(kind, key, vault.customKinds);
}

function summaryOf(vault: VaultDoc, id: string, v: CredentialVersion): Summary {
  return {
    id,
    name: v.name,
    kind: kindLabel(v.kind, vault.customKinds),
    tags: tagsOf(v, vault.tags).map((t) => t.name),
    ...(v.environment ? { environment: v.environment } : {}),
    ...(v.expiresAt ? { expiresAt: v.expiresAt } : {}),
  };
}

/**
 * The web's view, with its rules and order (`rows` in `src/core/select.ts`): expiring
 * within the vault's warning days (expired included), rotation due, edited in two
 * places, or deleted.
 */
export function viewItems(vault: VaultDoc, view: ListView, now = new Date()): ViewItem[] {
  const filter = { view, warningDays: vault.settings.expiryWarningDays };
  return rows(vault, filter, now, secretKeys(vault)).map((row) => ({
    ...summaryOf(vault, row.id, row.current),
    ...(view === 'expiring' && row.expiresInDays !== undefined
      ? { expiresInDays: row.expiresInDays }
      : {}),
    ...(view === 'rotation' && row.rotationDueInDays !== undefined
      ? { rotationDueInDays: row.rotationDueInDays }
      : {}),
    ...(view === 'deleted' ? { deletedAt: row.current.createdAt } : {}),
    ...(view === 'conflicts' ? { heads: heads(row.credential).length } : {}),
  }));
}

type Found = { credential: Credential; current: CredentialVersion };

/**
 * A credential by `ref`, live ones first, then deleted ones (history and revert work
 * on both, as the web's History does).
 */
function findAny(vault: VaultDoc, ref: CredentialRef): Found {
  return findCredential(vault, ref) ?? findCredential(vault, ref, true) ?? requireLive(vault, ref);
}

const requireLive = requireCredential;

/** One version in `keys history`: when, what kind of change, and what changed (names only). */
export interface HistoryEntry {
  /** 1 for the oldest; what `keys revert` takes. */
  number: number;
  versionId: string;
  createdAt: string;
  title: string;
  /** Field, file and tag names; never a value or the notes. */
  changes: string[];
  current: boolean;
  /** One of two or more heads: an edit made in two places. */
  otherEdit: boolean;
  deleted: boolean;
}

export interface History {
  id: string;
  name: string;
  deleted: boolean;
  /** Edited in two places: `keys revert` with one of the heads keeps it. */
  conflict: boolean;
  /** Newest first. */
  versions: HistoryEntry[];
}

/** Oldest first, by time then id, as every device orders them: a new version only adds a number. */
function oldestFirst(credential: Credential): CredentialVersion[] {
  return newestFirst(credential).toReversed();
}

/** Each version's number in `keys history`: 1 for the oldest. */
function versionNumbers(credential: Credential): Map<string, number> {
  return new Map(oldestFirst(credential).map((v, i) => [v.versionId, i + 1]));
}

export function history(vault: VaultDoc, ref: CredentialRef): History {
  const { credential, current } = findAny(vault, ref);
  const byId = new Map(credential.versions.map((v) => [v.versionId, v]));
  const tips = heads(credential);
  const conflict = tips.length > 1;
  const numbers = versionNumbers(credential);
  return {
    id: credential.id,
    name: current.name,
    deleted: Boolean(current.deleted),
    conflict,
    versions: newestFirst(credential).map((v) => {
      const prev = v.parents[0] ? byId.get(v.parents[0]) : undefined;
      return {
        number: numbers.get(v.versionId) ?? 0,
        versionId: v.versionId,
        createdAt: v.createdAt,
        title: versionTitle(v, byId),
        changes: describeChanges(prev, v, vault),
        current: v.versionId === current.versionId,
        otherEdit: conflict && v.versionId !== current.versionId && tips.includes(v),
        deleted: Boolean(v.deleted),
      };
    }),
  };
}

/** A change other than a value, beyond `Edit`: revert, rotation, provider, tag appearance. */
export type Change =
  /** `version`: its number in `keys history`, or its version id. */
  | { type: 'revert'; ref: CredentialRef; version: string }
  /** `days` undefined turns the reminder off. */
  | { type: 'rotate'; ref: CredentialRef; days?: number }
  /** `provider` undefined clears it. */
  | { type: 'provider'; ref: CredentialRef; provider?: string }
  | { type: 'tag-new'; name: string; icon?: string; colour?: string }
  | { type: 'tag-edit'; name: string; icon?: string; colour?: string };

function versionFor(credential: Credential, typed: string): CredentialVersion {
  const trimmed = typed.trim();
  const n = /^\d+$/.test(trimmed) ? Number(trimmed) : undefined;
  const found =
    n === undefined
      ? credential.versions.find((v) => v.versionId === trimmed)
      : oldestFirst(credential)[n - 1];
  if (found) return found;
  throw new CliError(
    `No version ${typed}. Versions are 1 to ${credential.versions.length} (keys history).`,
    EXIT.notFound,
  );
}

/**
 * The web's "Restore this version" and, with a head of an edit made in two places,
 * "Keep this one": a copy becomes the newest version, made from every head, so it
 * also settles the conflict. A restored version is never a deletion.
 */
function revert(draft: VaultDoc, ref: CredentialRef, typed: string): EditResult {
  const { credential, current } = findAny(draft, ref);
  const version = versionFor(credential, typed);
  const tips = heads(credential);
  const number = versionNumbers(credential).get(version.versionId) ?? 0;
  if (tips.length > 1 && tips.includes(version)) {
    restoreVersion(credential, contentOf(version));
    return {
      changed: true,
      message: `Kept version ${number} of ${version.name}. The other edit stays in history.`,
    };
  }
  if (version.deleted) {
    throw new CliError(
      `Version ${number} is a deletion. Pick another version (keys history).`,
      EXIT.usage,
    );
  }
  if (tips.length <= 1 && sameContent(version, current)) {
    return { changed: false, message: `${current.name} already holds version ${number}.` };
  }
  restoreVersion(credential, { ...contentOf(version), deleted: false });
  return {
    changed: true,
    message: `Restored version ${number} of ${version.name}. The one before stays in history.`,
  };
}

/** A new version of `found` with `change` applied and the `clear` fields removed. */
function newVersion(
  found: Found,
  change: Partial<CredentialVersion>,
  clear: readonly ('rotateEveryDays' | 'provider' | 'providerCredential')[] = [],
) {
  const { versionId: _id, parents: _parents, createdAt: _created, ...rest } = found.current;
  const next = { ...rest, ...change };
  for (const key of clear) delete next[key];
  appendVersion(found.credential, next);
}

function rotate(draft: VaultDoc, ref: CredentialRef, days: number | undefined): EditResult {
  const found = requireLive(draft, ref);
  const { current } = found;
  const def = kindDef(current.kind, draft.customKinds);
  if (def && !hasCapability(def, 'rotation')) {
    throw new CliError(`A ${def.label} has no rotation reminder.`, EXIT.usage);
  }
  if (days === undefined) {
    if (current.rotateEveryDays === undefined) {
      return { changed: false, message: `${current.name} has no rotation reminder.` };
    }
    newVersion(found, {}, ['rotateEveryDays']);
    return { changed: true, message: `Turned off ${current.name}’s rotation reminder.` };
  }
  if (!isRotationDays(days)) {
    throw new CliError(`Pick one of ${ROTATION_DAYS.join(', ')} days.`, EXIT.usage);
  }
  if (current.rotateEveryDays === days) {
    return { changed: false, message: `${current.name} already reminds every ${days} days.` };
  }
  newVersion(found, { rotateEveryDays: days });
  return { changed: true, message: `${current.name} reminds you to rotate every ${days} days.` };
}

/**
 * The provider the web's picker offers for this kind (`credentialsWithShape`), typed as
 * its name or alias ("Stripe"), or as `provider/credential` by id or label
 * ("stripe/secret-key", "Stripe/Secret key") when it has several of this kind.
 */
function resolveProvider(draft: VaultDoc, current: CredentialVersion, typed: string) {
  const [providerPart = '', credentialPart] = typed.split('/');
  const label = kindLabel(current.kind, draft.customKinds);
  const options = credentialsWithShape(current.kind);
  const choices = (list: typeof options) =>
    list.map((o) => `${o.provider.id}/${o.credential.id}`).join(', ');
  const p = findProvider(providerPart);
  if (!p) throw new CliError(`No provider called ${providerPart}.`, EXIT.usage);
  const forProvider = options.filter((o) => o.provider.id === p.id);
  if (forProvider.length === 0) {
    throw new CliError(
      options.length > 0
        ? `${p.name} has no ${label}. Providers with one: ${choices(options)}.`
        : `No provider has a ${label}.`,
      EXIT.usage,
    );
  }
  const want = credentialPart === undefined ? undefined : normalize(credentialPart);
  const matching =
    want === undefined
      ? forProvider
      : forProvider.filter(
          (o) => normalize(o.credential.id) === want || normalize(o.credential.label) === want,
        );
  const [only, ...others] = matching;
  if (only && others.length === 0) return only;
  throw new CliError(
    matching.length > 1
      ? `${p.name} has several kinds of ${label}. Say which: ${choices(matching)}.`
      : `${p.name} has no ${credentialPart ?? ''}. Pick one of ${choices(forProvider)}.`,
    EXIT.usage,
  );
}

function setProvider(draft: VaultDoc, ref: CredentialRef, typed: string | undefined): EditResult {
  const found = requireLive(draft, ref);
  const { current } = found;
  if (typed === undefined) {
    if (!current.provider) return { changed: false, message: `${current.name} has no provider.` };
    newVersion(found, {}, ['provider', 'providerCredential']);
    return { changed: true, message: `Removed ${current.name}’s provider.` };
  }
  const { provider: p, credential: c } = resolveProvider(draft, current, typed);
  const next = { provider: p.id, providerCredential: c.id };
  const label = providerLabel(next);
  if (current.provider === p.id && current.providerCredential === c.id) {
    return { changed: false, message: `${current.name} is already a ${label}.` };
  }
  newVersion(found, next);
  return { changed: true, message: `${current.name} is now a ${label}.` };
}

function checkIcon(icon: string | undefined) {
  if (icon !== undefined && !TAG_ICON_IDS.includes(icon)) {
    throw new CliError(`No icon called ${icon}. Icons: ${TAG_ICON_IDS.join(', ')}.`, EXIT.usage);
  }
}

function checkColour(colour: string | undefined) {
  if (colour !== undefined && !isTagColour(colour)) {
    throw new CliError(
      `No colour called ${colour}. Colours: ${TAG_COLOURS.join(', ')}.`,
      EXIT.usage,
    );
  }
}

/** A tag on its own, as the web's New tag: `makeTag`'s default icon and free colour unless given. */
function newTag(draft: VaultDoc, name: string, icon?: string, colour?: string): EditResult {
  const error = tagNameError(name, draft.tags);
  if (error) throw new CliError(error, EXIT.usage);
  checkIcon(icon);
  checkColour(colour);
  const tag = makeTag(name, draft.tags);
  if (icon !== undefined) tag.icon = icon;
  if (colour !== undefined && isTagColour(colour)) tag.colour = colour;
  draft.tags.push(tag);
  return { changed: true, message: `Made tag ${tag.name} (${tag.icon}, ${tag.colour}).` };
}

function editTag(draft: VaultDoc, typed: string, icon?: string, colour?: string): EditResult {
  const tag = findTagByName(typed, draft.tags);
  if (!tag) throw new CliError(`No tag called ${typed}.`, EXIT.notFound);
  checkIcon(icon);
  checkColour(colour);
  const nextIcon = icon ?? tag.icon;
  const nextColour = colour !== undefined && isTagColour(colour) ? colour : tag.colour;
  if (nextIcon === tag.icon && nextColour === tag.colour) {
    return { changed: false, message: `${tag.name} is already ${tag.icon}, ${tag.colour}.` };
  }
  tag.icon = nextIcon;
  tag.colour = nextColour;
  return { changed: true, message: `${tag.name} is now ${tag.icon}, ${tag.colour}.` };
}

/** Applies `change` to a draft inside `Session.save`; the agent dry-runs it first. */
export function applyChange(draft: VaultDoc, change: Change): EditResult {
  switch (change.type) {
    case 'revert':
      return revert(draft, change.ref, change.version);
    case 'rotate':
      return rotate(draft, change.ref, change.days);
    case 'provider':
      return setProvider(draft, change.ref, change.provider);
    case 'tag-new':
      return newTag(draft, change.name, change.icon, change.colour);
    case 'tag-edit':
      return editTag(draft, change.name, change.icon, change.colour);
    default:
      throw new CliError('Unknown change.', EXIT.usage);
  }
}

/** The one-time code seed, as the web's detail finds it: a totp kind's `totp` or `seed` field. */
export function totpSeed(vault: VaultDoc, ref: CredentialRef): { name: string; seed: string } {
  const { current } = requireLive(vault, ref);
  const def = kindDef(current.kind, vault.customKinds);
  const field = hasCapability(def, 'totp')
    ? def?.fields.find((f) => (f.key === 'totp' || f.key === 'seed') && current.fields[f.key])
    : undefined;
  const seed = field ? current.fields[field.key] : undefined;
  if (!seed) throw new CliError(`${current.name} has no one-time code seed.`, EXIT.notFound);
  return { name: current.name, seed };
}

/** An unlock slot as `keys slots` lists it: no key material. */
export interface SlotLine {
  type: SlotType;
  label: string;
  createdAt: string;
  /** On the server, but not in the vault's list. */
  unknown?: true;
}

const UNKNOWN_SLOT_LABELS = { passkey: 'Unknown passkey', cli: 'Unknown CLI' } as const;

const SLOT_ORDER: readonly SlotType[] = ['passkey', 'cli', 'recovery'];

/**
 * Passkeys, Macs, the recovery key, then ones the vault doesn't list (Settings shows them too).
 * The recovery key is there when the server has its file, whatever the vault's record says.
 */
export function listSlots(
  vault: VaultDoc,
  unknown: readonly UnknownSlot[] = [],
  recovery?: { madeAt: string } | 'missing',
): SlotLine[] {
  const listed = SLOT_ORDER.flatMap((type): SlotLine[] => {
    if (type === 'recovery' && recovery) {
      if (recovery === 'missing') return [];
      return [{ type, label: 'Recovery key', createdAt: recovery.madeAt }];
    }
    return vault.slots
      .filter((s) => s.type === type)
      .map(({ label, createdAt }) => ({ type, label, createdAt }));
  });
  return [
    ...listed,
    ...unknown.map(({ type, uploaded }): SlotLine => ({
      type,
      label: UNKNOWN_SLOT_LABELS[type],
      createdAt: uploaded,
      unknown: true,
    })),
  ];
}

/**
 * `.env` entries for one credential (`ref`, the web's Copy as .env) or for every live
 * credential (no `ref`; `env` narrows to an environment), with the web export's mapping,
 * without risky names (`src/core/risky-env.ts`) other than those in `allow`.
 */
export function envScope(
  vault: VaultDoc,
  scope: { ref?: CredentialRef; env?: string; allow?: readonly string[] },
): { entries: DotenvEntry[]; warnings: string[]; count: number } {
  const guard = { allow: scope.allow ?? [] };
  if (scope.ref) {
    const { current } = requireLive(vault, scope.ref);
    const { entries, warnings } = exportDotenv([current], vault.customKinds, guard);
    return { entries, warnings, count: 1 };
  }
  const environment = scope.env === undefined ? undefined : parseEnvironmentOrThrow(scope.env);
  const { entries, warnings, count } = exportDotenvFor(vault, {
    tags: [],
    ...(environment ? { environment } : {}),
    guard,
  });
  return { entries, warnings, count };
}

function parseEnvironmentOrThrow(value: string) {
  const result = parseEnvironment(value);
  if (!result.ok) throw new CliError(result.message, EXIT.usage);
  return result.environment;
}
