import { MAX_FILE_BYTES, type DroppedFile, type Skipped } from '@/core/recognize';

/**
 * Turning a drop or a file picker into `DroppedFile`s with relative paths, so
 * recognition can see that `id_ed25519.pub` sits beside `id_ed25519`. Files are
 * listed first (cheap) and their bytes read later, in batches, so a big folder
 * never freezes the page.
 */

/** Folders that never hold credentials worth importing and can hold thousands of files. */
const SKIPPED_FOLDERS = new Set([
  '.git',
  'node_modules',
  '.DS_Store',
  '__MACOSX',
  '.next',
  'dist',
  'build',
  'Pods',
]);

/** More files than this in one drop is almost surely the wrong folder; the rest are left out. */
export const MAX_FILES = 5000;

/** A file found but not read yet. */
export interface PendingFile {
  path: string;
  file: File;
}

export interface Listing {
  files: PendingFile[];
  /** Files left out before reading (too large, or past `MAX_FILES`). */
  skipped: Skipped[];
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

function readEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

function entryFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

/** Adds a file to the listing unless it's too large or the listing is full. */
function add(listing: Listing, path: string, file: File) {
  if (file.size > MAX_FILE_BYTES) {
    listing.skipped.push({ path, reason: 'larger than 1 MB, so probably not a credential' });
  } else if (listing.files.length >= MAX_FILES) {
    listing.skipped.push({ path, reason: `past the first ${MAX_FILES} files` });
  } else {
    listing.files.push({ path, file });
  }
}

/** Walks a dropped folder. `readEntries` returns at most a hundred or so per call, so it loops until empty. */
async function walk(entry: FileSystemEntry, listing: Listing): Promise<void> {
  if (SKIPPED_FOLDERS.has(entry.name)) return;
  const path = entry.fullPath.replace(/^\//, '');
  if (isFileEntry(entry)) {
    add(listing, path, await entryFile(entry));
    return;
  }
  if (!isDirectoryEntry(entry)) return;
  const reader = entry.createReader();
  // Sequential on purpose: the order files are listed in is the order they're shown, and
  // `MAX_FILES` cuts off at the same place every time.
  // oxlint-disable-next-line no-await-in-loop
  for (let batch = await readEntries(reader); batch.length > 0; batch = await readEntries(reader)) {
    // oxlint-disable-next-line no-await-in-loop
    for (const child of batch) await walk(child, listing);
  }
}

/**
 * Lists what was dropped, walking folders. The entries must be taken from the
 * `DataTransfer` synchronously, before the first await, or the browser empties it.
 */
export async function listDrop(data: DataTransfer): Promise<Listing> {
  const listing: Listing = { files: [], skipped: [] };
  const entries: FileSystemEntry[] = [];
  const loose: File[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry();
    if (entry) entries.push(entry);
    else {
      const file = item.getAsFile();
      if (file) loose.push(file);
    }
  }
  if (entries.length === 0 && loose.length === 0) loose.push(...Array.from(data.files));
  // oxlint-disable-next-line no-await-in-loop -- keeps the listing order stable
  for (const entry of entries) await walk(entry, listing);
  for (const file of loose) add(listing, file.name, file);
  return listing;
}

/** Lists files from a picker. A folder picker gives each file its `webkitRelativePath`. */
export function listPicked(files: FileList): Listing {
  const listing: Listing = { files: [], skipped: [] };
  for (const file of Array.from(files)) {
    const path = file.webkitRelativePath || file.name;
    if (path.split('/').some((segment) => SKIPPED_FOLDERS.has(segment))) continue;
    add(listing, path, file);
  }
  return listing;
}

/** Whether a drag carries files (and not text or a link from the page). */
export function hasFiles(data: DataTransfer | null): boolean {
  return Boolean(data && Array.from(data.types).includes('Files'));
}

/**
 * Splits files into batches that keep each folder together, so siblings (a key
 * and its `.pub`, a certificate and its key) are recognised in the same pass.
 * A folder bigger than `size` becomes a batch of its own.
 */
export function batchByFolder(files: PendingFile[], size: number): PendingFile[][] {
  const folders = new Map<string, PendingFile[]>();
  for (const f of files) {
    const folder = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    const list = folders.get(folder) ?? [];
    list.push(f);
    folders.set(folder, list);
  }
  const batches: PendingFile[][] = [];
  let current: PendingFile[] = [];
  for (const group of folders.values()) {
    if (current.length > 0 && current.length + group.length > size) {
      batches.push(current);
      current = [];
    }
    current.push(...group);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Reads a batch's bytes. */
export async function readBatch(batch: PendingFile[]): Promise<DroppedFile[]> {
  return Promise.all(
    batch.map(async ({ path, file }) => ({
      name: path,
      bytes: new Uint8Array(await file.arrayBuffer()),
    })),
  );
}

/** Gives the browser a frame to paint and handle input between batches. */
export function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
