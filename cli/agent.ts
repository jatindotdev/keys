import { chmod, readFile } from 'node:fs/promises';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { basename } from 'node:path';

import { readExpiry, type ExpiryResult } from '@/core/expiry';
import { firstVersion } from '@/core/import/plan';
import { kind as kindDef, kindLabel } from '@/core/kinds';
import type { CredentialVersion, FileRef, VaultDoc } from '@/core/model';
import { APPLE_PURPOSES, recognizeFilesReport } from '@/core/recognize';
import { FileTooLargeError, type Session } from '@/vault/session';

import { MAX_OBJECT_BYTES } from '../shared/objects';
import { handleMore, isMoreRequest } from './agent-more';
import type { Clipboard } from './clipboard';
import { CliError, EXIT, type ExitCode } from './errors';
import { FILE_MODE, remove } from './files';
import { answerKnown, parseApplePurpose, runImport } from './import';
import { dayEndAfter, type LockSettings } from './lock';
import {
  type AgentRequest,
  type AgentResponse,
  type AgentResult,
  isAgentRequest,
  type StampedRequest,
} from './protocol';
import { refreshed } from './refreshed';
import type { NodeHost } from './session';
import type { SlotState } from './slot-check';
import {
  addCredential,
  applyEdit,
  attachName,
  checkNewName,
  describe,
  type Edit,
  type EditResult,
  envEntries,
  type ExpiryUpdate,
  fieldLabels,
  fileRef,
  getNotes,
  getValue,
  kindIdFor,
  listTags,
  parseEnv,
  readsExpiry,
  requireCredential,
  search,
  setValue,
} from './vault-ops';
import { readOnlyTrouble, vaultTrouble } from './vault-trouble';

/**
 * The session agent: after one unlock, a background process holds the vault
 * key (inside `Session`) in memory and answers requests on a unix socket. When
 * it locks depends on the lock mode (`LockSettings`):
 * - `day`: when the day ends (`dayEndAfter`, by the wall clock in the current
 *   zone). Idle time never locks it; its `Session` must be made with `idleLock: false`.
 * - `manual`: never by time. Its `Session` also needs `idleLock: false`.
 * - `idle`: `AGENT_IDLE_MS` after the last request, or when the vault's own
 *   auto-lock fires.
 * All of them also lock on `keys lock`, and when this Mac's slot was removed
 * (`checkSlot`, every `SLOT_CHECK_MS`). No part of the vault is written to disk.
 */

/** Idle mode: how long the agent stays unlocked after its last request. */
export const AGENT_IDLE_MS = 10 * 60_000;
/** How often the agent asks the server whether this Mac's slot still exists. */
export const SLOT_CHECK_MS = 60 * 60_000;
/** When it asks again after no usable answer (offline, or a Mac that just woke). */
export const SLOT_RETRY_MS = 5 * 60_000;
/** How often the agent checks whether it should lock. */
const TICK_MS = 1000;
/** How long stopping waits for a queued save or refresh to finish writing. */
export const STOP_DRAIN_MS = 2000;

/** Keeps the socket's backlog of half-written requests from growing without bound. */
const MAX_REQUEST_BYTES = 1024 * 1024;

export interface AgentOptions {
  socketPath: string;
  /** This agent's build (`runningBuild`); a request stamped with another is refused. */
  build: string;
  session: Session;
  host: NodeHost;
  clipboard: Clipboard;
  lock: LockSettings;
  /**
   * Runs before every save and throws to stop it: the CLI checks that the deployed
   * app reads the vault format it writes (`checkAppReadsOurFormat`).
   */
  beforeSave?: () => Promise<void>;
  /** Whether this Mac's slot is still on the server; only `removed` locks. */
  checkSlot: () => Promise<SlotState>;
  idleMs?: number;
  tickMs?: number;
  /** Called once, after the agent has stopped and the clipboard is cleared. */
  onExit?: () => void;
}

export interface Agent {
  server: Server;
  stop(): Promise<void>;
}

/** Plaintext bytes in a megabyte, for the size limit's message. */
const MB = 1024 * 1024;

const TOO_LARGE = `Keys keeps files up to ${MAX_OBJECT_BYTES / MB} MB.`;

function failure(error: unknown): { message: string; code: ExitCode } {
  const known = vaultTrouble(error) ?? error;
  if (known instanceof CliError) return { message: known.message, code: known.code };
  if (error instanceof FileTooLargeError) return { message: TOO_LARGE, code: EXIT.usage };
  return {
    message: error instanceof Error ? error.message : 'Something went wrong.',
    code: EXIT.failed,
  };
}

/** Whether something is already listening on the socket. */
export function isListening(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

const staleResponse: AgentResponse = {
  ok: false,
  message: 'The Keys agent is from another build.',
  code: EXIT.failed,
  stale: true,
};

const lockedResponse: AgentResponse = {
  ok: false,
  message: 'Keys locked. Run the command again to unlock.',
  code: EXIT.locked,
  locked: true,
};

/** An expiry read from a credential as saved values: a date, or none when it never expires. */
function expiryUpdate(result: ExpiryResult, suffix: string): ExpiryUpdate {
  if (result.ok) return { expiresAt: result.date.toISOString(), expiresSource: result.source };
  if (result.reason === 'never') return {};
  throw new CliError(`${result.message}${suffix}`, EXIT.usage);
}

/** A local file for `attach` and `new --from`, within the size Keys stores. */
async function readLocal(path: string): Promise<Uint8Array> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch {
    throw new CliError(`Can’t read ${path}.`, EXIT.notFound);
  }
  if (bytes.byteLength > MAX_OBJECT_BYTES) throw new CliError(TOO_LARGE, EXIT.usage);
  return new Uint8Array(bytes);
}

/** Waits for `done`, but no longer than `STOP_DRAIN_MS`, so a hung request can't keep the agent alive. */
async function drained(done: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, STOP_DRAIN_MS);
  });
  await Promise.race([done, cap]);
  clearTimeout(timer);
}

export async function startAgent(options: AgentOptions): Promise<Agent> {
  const { socketPath, session, host, clipboard } = options;
  const idleMs = options.idleMs ?? AGENT_IDLE_MS;
  const { mode } = options.lock;
  const unlockedAt = host.now();
  /** Idle mode's deadline; each request pushes it out. */
  let deadline = unlockedAt + idleMs;
  let stopping: Promise<void> | undefined;
  /** The value this agent put on the clipboard, until it clears it. */
  let copied: { value: string; timer: NodeJS.Timeout } | undefined;

  async function clearClipboard() {
    if (!copied) return;
    clearTimeout(copied.timer);
    const { value } = copied;
    copied = undefined;
    try {
      // Only clear what's still ours: something copied since stays.
      if ((await clipboard.read()) === value) await clipboard.write('');
    } catch {
      // No clipboard (a remote shell): nothing to clear.
    }
  }

  /**
   * When the agent locks; undefined in manual mode. Day mode works it out in the
   * current zone on each call.
   */
  function locksAt(): number | undefined {
    if (mode === 'manual') return undefined;
    if (mode === 'day') return dayEndAfter(unlockedAt, options.lock.dayEnd, host.timeZone());
    return deadline;
  }
  function expired(): boolean {
    const at = locksAt();
    return at !== undefined && host.now() >= at;
  }

  /** By the wall clock, so a Mac that slept through it checks right after it wakes. */
  let nextSlotCheck = unlockedAt + SLOT_CHECK_MS;
  let checkingSlot = false;
  async function checkSlotWhenDue() {
    if (checkingSlot || host.now() < nextSlotCheck) return;
    checkingSlot = true;
    const state = await options.checkSlot();
    checkingSlot = false;
    if (state === 'removed') await stop();
    else nextSlotCheck = host.now() + (state === 'present' ? SLOT_CHECK_MS : SLOT_RETRY_MS);
  }

  const status = (): AgentResult => {
    const snap = session.getSnapshot();
    const at = locksAt();
    return {
      op: 'status',
      status: {
        version: snap.version,
        savedAt: snap.vault?.savedAt,
        mode,
        ...(at === undefined ? {} : { locksInMs: Math.max(0, at - host.now()) }),
        ...(mode === 'day' ? { locksAt: at } : {}),
        ...(snap.readOnly
          ? { syncError: readOnlyTrouble(snap.readOnly).message }
          : snap.sync.kind === 'error'
            ? { syncError: snap.sync.message }
            : {}),
      },
    };
  };

  function vault() {
    const v = session.getSnapshot().vault;
    if (!v) throw new CliError('Keys locked. Run the command again to unlock.', EXIT.locked);
    return v;
  }

  /** Decrypted bytes of `files`, by name, for reading an expiry date. Kept in memory only. */
  async function fileBytes(files: Record<string, FileRef>): Promise<Record<string, Uint8Array>> {
    const entries = await Promise.all(
      Object.entries(files).map(
        async ([name, ref]) => [name, await session.readFile(ref.id)] as const,
      ),
    );
    return Object.fromEntries(entries);
  }

  /**
   * The expiry read again after a file change, as the editor does in "Read from
   * the credential" mode; undefined when the credential's expiry isn't read.
   * A date that can no longer be read stops the change, as it stops the editor's save.
   */
  async function reread(
    v: VaultDoc,
    current: CredentialVersion,
    files: Record<string, FileRef>,
    added: Record<string, Uint8Array> = {},
  ): Promise<ExpiryUpdate | undefined> {
    if (!readsExpiry(current)) return undefined;
    const bytes = { ...(await fileBytes(files)), ...added };
    const result = await readExpiry(current.kind, current.fields, bytes, v.customKinds);
    return expiryUpdate(result, ' Nothing changed.');
  }

  /** Runs `edit` inside `Session.save`; a dry run first, so a no-op saves no new vault version. */
  async function runEdit(edit: Edit): Promise<AgentResult> {
    const dry = applyEdit(structuredClone(vault()), edit);
    if (!dry.changed) return { op: 'edit', ...dry };
    await options.beforeSave?.();
    let result: EditResult | undefined;
    await session.save((draft) => {
      result = applyEdit(draft, edit);
    });
    if (!result) throw new CliError('Couldn’t save.');
    return { op: 'edit', ...result };
  }

  async function attach(request: Extract<AgentRequest, { op: 'attach' }>): Promise<AgentResult> {
    const v = vault();
    const { current } = requireCredential(v, request.ref);
    const name = attachName(v, request.ref, request.name);
    const bytes = await readLocal(request.path);
    const old = current.files[name];
    if (old && old.size === bytes.byteLength) {
      const same = Buffer.from(await session.readFile(old.id)).equals(Buffer.from(bytes));
      if (same)
        return { op: 'edit', changed: false, message: `${current.name} already has this ${name}.` };
    }
    const others = { ...current.files };
    delete others[name];
    const expiry = await reread(v, current, others, { [name]: bytes });
    let file: FileRef | undefined;
    const edit = (): Edit => ({
      type: 'attach',
      ref: request.ref,
      name,
      file: file ?? { id: '', size: bytes.byteLength },
      ...(expiry ? { expiry } : {}),
    });
    // Checked first with a placeholder; the file is encrypted and stored only when the save goes ahead.
    applyEdit(structuredClone(v), edit());
    await options.beforeSave?.();
    file = { id: await session.putFile(bytes), size: bytes.byteLength };
    let result: EditResult | undefined;
    await session.save((draft) => {
      result = applyEdit(draft, edit());
    });
    if (!result) throw new CliError('Couldn’t save.');
    return { op: 'edit', ...result };
  }

  async function detach(request: Extract<AgentRequest, { op: 'detach' }>): Promise<AgentResult> {
    const v = vault();
    const { current } = requireCredential(v, request.ref);
    const { name } = fileRef(v, request.ref, request.file);
    const others = { ...current.files };
    delete others[name];
    // Checked before the expiry is read, so a refused removal reads nothing.
    applyEdit(structuredClone(v), { type: 'detach', ref: request.ref, file: name });
    const expiry = await reread(v, current, others);
    return runEdit({ type: 'detach', ref: request.ref, file: name, ...(expiry ? { expiry } : {}) });
  }

  async function readExpiryNow(ref: Extract<AgentRequest, { op: 'expiry-read' }>['ref']) {
    const v = vault();
    const { current } = requireCredential(v, ref);
    const bytes = await fileBytes(current.files);
    const update = expiryUpdate(
      await readExpiry(current.kind, current.fields, bytes, v.customKinds),
      '',
    );
    return runEdit(
      update.expiresAt && update.expiresSource
        ? { type: 'expiry', ref, date: update.expiresAt, source: update.expiresSource }
        : { type: 'expiry', ref, source: 'manual', never: true },
    );
  }

  async function create(request: Extract<AgentRequest, { op: 'new' }>): Promise<AgentResult> {
    const v = vault();
    const kindId = kindIdFor(v, request.kind);
    const def = kindDef(kindId, v.customKinds);
    const label = kindLabel(kindId, v.customKinds);
    const name = checkNewName(v, request.name, request.env);
    const environment = parseEnv(request.env);
    let content: Parameters<typeof addCredential>[1];
    let files: Record<string, Uint8Array> = {};
    if (request.from !== undefined) {
      if (request.value !== undefined) {
        throw new CliError('Give the file or a value on stdin, not both.', EXIT.usage);
      }
      const bytes = await readLocal(request.from);
      const fileName = basename(request.from);
      // The web's Import: recognition fills the kind's fields and keeps the files it needs.
      const report = await recognizeFilesReport([{ name: fileName, bytes }]);
      const found = report.candidates[0];
      if (!found) {
        const reason = report.skipped[0]?.reason ?? 'it doesn’t look like a credential';
        throw new CliError(`Keys didn’t take ${fileName}: ${reason}.`, EXIT.usage);
      }
      const candidate = await answerKnown(found, parseApplePurpose(request.applePurpose));
      if (candidate.kind !== kindId) {
        throw new CliError(
          `${fileName} reads as a ${kindLabel(candidate.kind, v.customKinds)}, not a ${label}. Use --kind ${candidate.kind}.`,
          EXIT.usage,
        );
      }
      if (candidate.questions.some((q) => q.kind === 'apple-purpose')) {
        throw new CliError(
          `Say what ${fileName} is for with --apple-purpose ${APPLE_PURPOSES.map((p) => p.id).join(', ')}.`,
          EXIT.usage,
        );
      }
      if (candidate.questions.length > 0) {
        const asks = candidate.questions.map((q) => q.prompt).join(' ');
        throw new CliError(
          `${fileName} needs answers the CLI can’t take yet. ${asks} Use Import on the web.`,
          EXIT.usage,
        );
      }
      candidate.name = name;
      if (environment) candidate.environment = environment;
      files = candidate.files;
      content = firstVersion(candidate, {}, []);
    } else {
      const main = def && !def.acceptsAnyField ? def.fields.find((f) => f.secret) : undefined;
      const value = request.value?.replace(/\r?\n$/, '');
      if (main && !value) {
        throw new CliError(
          `Pipe the ${main.label.toLowerCase()} in on stdin, or use --from <path>.`,
          EXIT.usage,
        );
      }
      if (!main && value) {
        throw new CliError(`A ${label} has no secret to pipe in. Use --from <path>.`, EXIT.usage);
      }
      content = {
        kind: kindId,
        name,
        tags: [],
        notes: '',
        fields: main && value ? { [main.key]: value } : {},
        files: {},
        env: {},
        ...(environment ? { environment } : {}),
      };
    }
    // Checked on a copy first, so nothing is stored for a credential that can't be added.
    addCredential(structuredClone(v), content, request.tags);
    await options.beforeSave?.();
    const refs: Record<string, FileRef> = {};
    for (const [fileName, bytes] of Object.entries(files)) {
      // oxlint-disable-next-line no-await-in-loop
      refs[fileName] = { id: await session.putFile(bytes), size: bytes.byteLength };
    }
    const saved = { ...content, files: refs };
    let created: string[] = [];
    await session.save((draft) => {
      created = addCredential(draft, saved, request.tags);
    });
    const filled = fieldLabels(v, kindId, Object.keys(saved.fields));
    const parts = [
      `Added ${name}, a ${label}.`,
      ...(request.from !== undefined && filled.length > 0 ? [`Filled ${filled.join(', ')}.`] : []),
      ...(Object.keys(refs).length > 0 ? [`Attached ${Object.keys(refs).join(', ')}.`] : []),
      ...(saved.expiresAt ? [`Expires ${saved.expiresAt.slice(0, 10)}.`] : []),
      ...(created.length > 0 ? [`New tags: ${created.join(', ')}.`] : []),
    ];
    return { op: 'edit', changed: true, message: parts.join(' ') };
  }

  /** Copies `value`, clears it after the vault's clipboard time, and stays up until then. */
  async function copyValue(value: string, seconds: number): Promise<number> {
    await clearClipboard();
    await clipboard.write(value);
    const timer = setTimeout(() => void clearClipboard(), seconds * 1000);
    copied = { value, timer };
    // Stay up until the clipboard is cleared, even past the idle limit.
    deadline = Math.max(deadline, host.now() + seconds * 1000);
    return seconds;
  }

  async function handle(request: AgentRequest): Promise<AgentResult> {
    if (isMoreRequest(request)) {
      return handleMore(request, {
        session,
        vault,
        now: () => host.now(),
        copy: (value) => copyValue(value, vault().settings.clipboardClearSeconds),
        ...(options.beforeSave ? { beforeSave: options.beforeSave } : {}),
      });
    }
    switch (request.op) {
      case 'status':
        return status();
      case 'list':
        await refreshed(session);
        return { op: 'list', items: search(vault(), request.query) };
      case 'show':
        await refreshed(session);
        return { op: 'show', detail: describe(vault(), request.ref) };
      case 'get': {
        await refreshed(session);
        const v = vault();
        const value = request.notes
          ? getNotes(v, request.ref)
          : getValue(v, request.ref, request.field);
        return { op: 'get', ...value };
      }
      case 'file': {
        await refreshed(session);
        const file = fileRef(vault(), request.ref, request.file);
        const bytes = await session.readFile(file.id);
        return { op: 'file', name: file.name, base64: Buffer.from(bytes).toString('base64') };
      }
      case 'tags':
        await refreshed(session);
        return { op: 'tags', tags: listTags(vault()) };
      case 'copy': {
        await refreshed(session);
        const v = vault();
        const { field, value } = request.notes
          ? getNotes(v, request.ref)
          : getValue(v, request.ref, request.field);
        const seconds = await copyValue(value, v.settings.clipboardClearSeconds);
        return { op: 'copy', field, clearAfterSeconds: seconds };
      }
      case 'env': {
        await refreshed(session);
        return { op: 'env', ...envEntries(vault(), request.tag, request.env, request.allow) };
      }
      case 'set': {
        await refreshed(session);
        let result: { created: boolean; field: string } | undefined;
        const { op: _op, ...set } = request;
        await options.beforeSave?.();
        await session.save((draft) => {
          result = setValue(draft, set);
        });
        if (!result) throw new CliError('Couldn’t save.');
        return { op: 'set', ...result };
      }
      case 'edit':
        await refreshed(session);
        return runEdit(request.edit);
      case 'attach':
        await refreshed(session);
        return attach(request);
      case 'detach':
        await refreshed(session);
        return detach(request);
      case 'expiry-read':
        await refreshed(session);
        return readExpiryNow(request.ref);
      case 'new':
        await refreshed(session);
        return create(request);
      case 'import': {
        await refreshed(session);
        const { op: _op, ...importRequest } = request;
        return {
          op: 'import',
          ...(await runImport(session, vault, importRequest, options.beforeSave)),
        };
      }
      case 'lock':
        return { op: 'lock' };
      default:
        throw new CliError('Unknown request.', EXIT.usage);
    }
  }

  async function respond(socket: Socket, line: string) {
    let response: AgentResponse;
    let request: StampedRequest | undefined;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isAgentRequest(parsed)) throw new CliError('Unknown request.', EXIT.usage);
      if (parsed.build !== undefined && parsed.build !== options.build) {
        socket.end(`${JSON.stringify(staleResponse)}\n`);
        return;
      }
      // A Mac that slept past the deadline may get a request before the ticker runs.
      if (expired()) {
        socket.end(`${JSON.stringify(lockedResponse)}\n`);
        void stop();
        return;
      }
      request = parsed;
      host.touch();
      deadline = Math.max(deadline, host.now() + idleMs);
      response = { ok: true, result: await handle(request) };
    } catch (error) {
      response = { ok: false, ...failure(error) };
    }
    socket.end(`${JSON.stringify(response)}\n`);
    if (request?.op === 'lock') void stop();
  }

  const server = createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_REQUEST_BYTES) socket.destroy();
      const newline = buffer.indexOf('\n');
      if (newline >= 0) {
        socket.removeAllListeners('data');
        void respond(socket, buffer.slice(0, newline));
      }
    });
    socket.on('error', () => undefined);
  });

  async function stop(): Promise<void> {
    stopping ??= (async () => {
      clearInterval(ticker);
      unsubscribe();
      await clearClipboard();
      session.lock();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await remove(socketPath);
      await drained(session.settled());
      options.onExit?.();
    })();
    return stopping;
  }

  // The session locking (in idle mode, the vault's own `autoLockMinutes`) ends the agent too.
  const unsubscribe = session.subscribe(() => {
    if (session.getSnapshot().status.kind !== 'unlocked') void stop();
  });
  const ticker = setInterval(() => {
    if (expired()) void stop();
    else void checkSlotWhenDue();
  }, options.tickMs ?? TICK_MS);
  ticker.unref();

  if (await isListening(socketPath)) {
    await stop();
    throw new CliError('Another agent is already running.');
  }
  await remove(socketPath);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  await chmod(socketPath, FILE_MODE);
  return { server, stop };
}
