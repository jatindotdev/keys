import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import {
  folderDefaults,
  folderOf,
  groupByFolder,
  NO_CHOICES,
  rowChoice,
} from '@/core/import/folder-tags';
import {
  addImported,
  BATCH_FILES,
  batchByFolder,
  clashes,
  dedupeAgainst,
  MAX_FILES,
  type PreparedImport,
  SKIPPED_FOLDERS,
  tagsToCreate,
  takenNames,
} from '@/core/import/plan';
import { kindLabel, parseEnvironment } from '@/core/kinds';
import type { Environment, FileRef, Tag, VaultDoc } from '@/core/model';
import {
  answerQuestion,
  APPLE_PURPOSES,
  type ApplePurpose,
  type Candidate,
  MAX_FILE_BYTES,
  recognizeFilesReport,
  type Skipped,
} from '@/core/recognize';
import { findTagByName, makeTag } from '@/core/tags';
import type { Session } from '@/vault/session';

import { CliError, EXIT } from './errors';

/**
 * `keys import`: the web's Import page from the terminal. The agent reads the files
 * (the client sends only absolute paths, so a big folder never fills the socket),
 * recognises them in the web's folder-sized batches, applies the web's folder tags and
 * clash rule, and saves every credential in one `Session.save`. The plan it returns has
 * names, kinds, file names, field names and tags, never a value.
 */

export interface ImportRequest {
  /** Absolute paths of the files and folders to read. */
  paths: string[];
  /** Tag names added to every item; missing ones are made. */
  tags: string[];
  env?: string;
  /** Folders suggest tags, as on the web. */
  folderTags: boolean;
  /** Answers "What is this Apple key for?" for every Apple key. */
  applePurpose?: string;
  /** Plan only; nothing is encrypted or saved. */
  dryRun: boolean;
}

export type PlanStatus = 'import' | 'duplicate' | 'needs-answer';

export interface PlanItem {
  name: string;
  kind: string;
  kindLabel: string;
  source: string;
  files: string[];
  /** Field keys that hold a value. Never the values. */
  fields: string[];
  /** Tag names; `newTags` says which are made by this import. */
  tags: string[];
  environment?: Environment;
  expiresAt?: string;
  status: PlanStatus;
  /** Why it's skipped, or how it was recognised. */
  note: string;
}

export interface ImportResult {
  items: PlanItem[];
  skipped: Skipped[];
  /** Names of the tags this import makes (or would make). */
  newTags: string[];
  /** Credentials saved; 0 on a dry run. */
  imported: number;
  saved: boolean;
}

/** A file found on disk and read, with its path as the web would give it. */
interface ReadFile {
  path: string;
  bytes: Uint8Array;
}

const TOO_LARGE = 'larger than 1 MB, so probably not a credential';

/** Directory entries in a stable order, so the same folder always lists the same way. */
async function sortedEntries(dir: string) {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Lists and reads the files under `paths`, as the web's drop does: a folder's files are
 * named from the folder itself (`certs/site.pem`), a loose file by its name. Skipped
 * folders are left out, large files and those past `MAX_FILES` are listed as skipped.
 */
export async function readPaths(
  paths: readonly string[],
): Promise<{ files: ReadFile[]; skipped: Skipped[] }> {
  const files: ReadFile[] = [];
  const skipped: Skipped[] = [];
  async function add(full: string, path: string, size: number) {
    if (size > MAX_FILE_BYTES) skipped.push({ path, reason: TOO_LARGE });
    else if (files.length >= MAX_FILES) {
      skipped.push({ path, reason: `past the first ${MAX_FILES} files` });
    } else files.push({ path, bytes: new Uint8Array(await readFile(full)) });
  }
  async function walk(full: string, path: string): Promise<void> {
    // Sequential on purpose: the listing order is the order shown, and `MAX_FILES`
    // cuts off at the same place every time.
    for (const entry of await sortedEntries(full)) {
      if (SKIPPED_FOLDERS.has(entry.name)) continue;
      const childFull = join(full, entry.name);
      const childPath = `${path}/${entry.name}`;
      // oxlint-disable-next-line no-await-in-loop
      if (entry.isDirectory()) await walk(childFull, childPath);
      // oxlint-disable-next-line no-await-in-loop
      else if (entry.isFile()) await add(childFull, childPath, (await stat(childFull)).size);
    }
  }
  for (const full of paths) {
    // oxlint-disable-next-line no-await-in-loop
    const info = await stat(full);
    const name = basename(full);
    if (SKIPPED_FOLDERS.has(name)) continue;
    // oxlint-disable-next-line no-await-in-loop
    if (info.isDirectory()) await walk(full, name);
    // oxlint-disable-next-line no-await-in-loop
    else if (info.isFile()) await add(full, name, info.size);
  }
  return { files, skipped };
}

/** Recognises in the web's batches and tells repeated names apart (" 2"), as the web does. */
export async function recognizeRead(read: {
  files: ReadFile[];
  skipped: Skipped[];
}): Promise<{ candidates: Candidate[]; skipped: Skipped[] }> {
  const found: Candidate[] = [];
  const skipped = [...read.skipped];
  // One batch at a time, like the web, so pairing sees the same siblings.
  for (const batch of batchByFolder(read.files, BATCH_FILES)) {
    try {
      // oxlint-disable-next-line no-await-in-loop
      const report = await recognizeFilesReport(
        batch.map((f) => ({ name: f.path, bytes: f.bytes })),
      );
      found.push(...report.candidates);
      skipped.push(...report.skipped);
    } catch {
      skipped.push(...batch.map((f) => ({ path: f.path, reason: 'couldn’t be read' })));
    }
  }
  return { candidates: dedupeAgainst([], found), skipped };
}

export function parseApplePurpose(value: string | undefined): ApplePurpose | undefined {
  if (value === undefined) return undefined;
  const purpose = APPLE_PURPOSES.find((p) => p.id === value);
  if (!purpose) {
    throw new CliError(
      `--apple-purpose takes ${APPLE_PURPOSES.map((p) => p.id).join(', ')}.`,
      EXIT.usage,
    );
  }
  return purpose.id;
}

export function parseImportEnv(value: string | undefined): Environment | undefined {
  if (value === undefined) return undefined;
  const result = parseEnvironment(value);
  if (!result.ok) throw new CliError(result.message, EXIT.usage);
  return result.environment;
}

/** Answers what the CLI can answer without a secret: the Apple key's purpose. */
export async function answerKnown(
  c: Candidate,
  purpose: ApplePurpose | undefined,
): Promise<Candidate> {
  const question = c.questions.find((q) => q.kind === 'apple-purpose');
  if (!question || !purpose) return c;
  return answerQuestion(c, question, purpose);
}

function unanswered(c: Candidate): string {
  const kinds = new Set(c.questions.map((q) => q.kind));
  if (kinds.has('apple-purpose'))
    return 'Skipped: say what the Apple key is for with --apple-purpose.';
  if (kinds.has('keystore'))
    return 'Skipped: needs the keystore’s passwords. Import it on the web.';
  return 'Skipped: needs the bundle’s password. Import it on the web.';
}

const DUPLICATE_TAGGED = 'Skipped: one with these tags already has this name.';
const DUPLICATE_UNTAGGED = 'Skipped: one with no tags already has this name.';

interface Planned {
  candidate: Candidate;
  tags: string[];
  status: PlanStatus;
  note: string;
}

/**
 * The plan for `candidates` against `vault`: each one's tags (its folder's, as the web
 * suggests them, plus `--tag`), and whether it goes in. A name already used by a
 * credential with exactly the same tags is skipped, the web's default.
 */
export function planImport(
  vault: Pick<VaultDoc, 'credentials' | 'tags'>,
  candidates: readonly Candidate[],
  options: { tags: readonly string[]; folderTags: boolean },
): { planned: Planned[]; newTags: Tag[] } {
  const groups = groupByFolder(candidates, (c) => c.source);
  const { defaults, suggested } = folderDefaults(
    groups.map((g) => g.folder),
    vault.tags,
  );
  const typed: Tag[] = [];
  const extra = options.tags.map((name) => {
    const found =
      findTagByName(name, vault.tags) ??
      (options.folderTags ? findTagByName(name, suggested) : undefined) ??
      findTagByName(name, typed);
    if (found) return found.id;
    const tag = makeTag(name, [...vault.tags, ...suggested, ...typed]);
    typed.push(tag);
    return tag.id;
  });
  const taken = takenNames(vault);
  const planned = candidates.map((candidate): Planned => {
    const folder = options.folderTags
      ? rowChoice(candidate.id, folderOf(candidate.source), NO_CHOICES, defaults)
      : [];
    const tags = [...new Set([...folder, ...extra])];
    if (candidate.questions.length > 0) {
      return { candidate, tags, status: 'needs-answer', note: unanswered(candidate) };
    }
    if (clashes(taken, candidate.name, tags)) {
      return {
        candidate,
        tags,
        status: 'duplicate',
        note: tags.length === 0 ? DUPLICATE_UNTAGGED : DUPLICATE_TAGGED,
      };
    }
    return { candidate, tags, status: 'import', note: candidate.note };
  });
  return { planned, newTags: [...(options.folderTags ? suggested : []), ...typed] };
}

function planItem(
  p: Planned,
  vault: Pick<VaultDoc, 'tags' | 'customKinds'>,
  newTags: Tag[],
): PlanItem {
  const c = p.candidate;
  const names = new Map([...vault.tags, ...newTags].map((t) => [t.id, t.name]));
  return {
    name: c.name.trim(),
    kind: c.kind,
    kindLabel: kindLabel(c.kind, vault.customKinds),
    source: c.source,
    files: Object.keys(c.files),
    fields: Object.entries(c.fields)
      .filter(([, value]) => value !== '')
      .map(([key]) => key),
    tags: p.tags.map((id) => names.get(id) ?? id),
    ...(c.environment ? { environment: c.environment } : {}),
    ...(c.expiresAt ? { expiresAt: c.expiresAt } : {}),
    status: p.status,
    note: p.note,
  };
}

/**
 * The agent's side: reads, recognises and plans; unless it's a dry run, encrypts each
 * chosen candidate's files with `Session.putFile` and adds them all in one save.
 */
export async function runImport(
  session: Session,
  vault: () => VaultDoc,
  request: ImportRequest,
  beforeSave?: () => Promise<void>,
): Promise<ImportResult> {
  const purpose = parseApplePurpose(request.applePurpose);
  const environment = parseImportEnv(request.env);
  let read;
  try {
    read = await readPaths(request.paths);
  } catch {
    throw new CliError('Couldn’t read those files.', EXIT.notFound);
  }
  const recognized = await recognizeRead(read);
  const candidates = await Promise.all(
    recognized.candidates.map(async (c) => {
      const answered = await answerKnown(c, purpose);
      return environment ? { ...answered, environment } : answered;
    }),
  );
  const current = vault();
  const { planned, newTags } = planImport(current, candidates, request);
  const chosen = planned.filter((p) => p.status === 'import');
  const toCreate = tagsToCreate(
    newTags,
    chosen.map((p) => p.tags),
  );
  const result: ImportResult = {
    items: planned.map((p) => planItem(p, current, newTags)),
    skipped: recognized.skipped,
    newTags: toCreate.creating.map((t) => t.name),
    imported: 0,
    saved: false,
  };
  if (request.dryRun || chosen.length === 0) return result;
  await beforeSave?.();
  const prepared: PreparedImport[] = [];
  for (const p of chosen) {
    const files: Record<string, FileRef> = {};
    for (const [name, bytes] of Object.entries(p.candidate.files)) {
      // Sequential so memory stays flat on big imports, as on the web.
      // oxlint-disable-next-line no-await-in-loop
      files[name] = { id: await session.putFile(bytes), size: bytes.length };
    }
    prepared.push({ candidate: p.candidate, files, tags: p.tags });
  }
  await session.save((draft) => {
    addImported(draft, prepared, toCreate);
  });
  return { ...result, imported: prepared.length, saved: true };
}

/** Absolute paths for the agent, which runs in another folder. Missing ones stop the command. */
export async function absolutePaths(paths: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const path of paths) {
    const full = resolve(path);
    try {
      // oxlint-disable-next-line no-await-in-loop
      await stat(full);
    } catch {
      throw new CliError(`Can’t read ${path}.`, EXIT.notFound);
    }
    out.push(full);
  }
  return out;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The plan as text: names, kinds, files, field names and tags. Never a value. */
export function planText(result: ImportResult): string {
  const going = result.items.filter((i) => i.status === 'import');
  const lines: string[] = [];
  for (const item of result.items) {
    const mark = item.status === 'import' ? '+' : '-';
    lines.push(`${mark} ${item.name}  ${item.kindLabel} (${item.kind})`);
    const newTags = new Set(result.newTags);
    const tags = item.tags.map((t) => (newTags.has(t) ? `${t} (new)` : t));
    const details: [string, string][] = [
      ['from', item.source],
      ['files', item.files.join(', ')],
      ['fields', item.fields.join(', ')],
      ['tags', tags.join(', ') || 'none'],
      ['environment', item.environment ?? ''],
      ['expiry', item.expiresAt ? item.expiresAt.slice(0, 10) : ''],
      ['note', item.note],
    ];
    for (const [label, value] of details) if (value) lines.push(`    ${label}: ${value}`);
  }
  if (result.skipped.length > 0) {
    lines.push(`Skipped ${plural(result.skipped.length, 'file', 'files')}:`);
    for (const s of result.skipped) lines.push(`    ${s.path}: ${s.reason}`);
  }
  const summary = [
    `${plural(going.length, 'credential', 'credentials')} to import`,
    result.items.length > going.length ? `${result.items.length - going.length} skipped` : '',
    result.newTags.length > 0 ? plural(result.newTags.length, 'new tag', 'new tags') : '',
  ]
    .filter(Boolean)
    .join(', ');
  lines.push(`${summary}.`);
  return `${lines.join('\n')}\n`;
}
