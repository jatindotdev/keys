import { chmod } from 'node:fs/promises';
import { createConnection, createServer, type Server, type Socket } from 'node:net';

import type { Session } from '@/vault/session';
import { OfflineError } from '@/vault/storage';

import type { Clipboard } from './clipboard';
import { CliError, EXIT, type ExitCode } from './errors';
import { FILE_MODE, remove } from './files';
import {
  type AgentRequest,
  type AgentResponse,
  type AgentResult,
  isAgentRequest,
  type StampedRequest,
} from './protocol';
import type { NodeHost } from './session';
import {
  applyEdit,
  describe,
  type EditResult,
  envEntries,
  fileRef,
  getValue,
  listTags,
  search,
  setValue,
} from './vault-ops';

/**
 * The session agent: after one unlock, a background process holds the vault
 * key (inside `Session`) in memory and answers requests on a unix socket. It
 * exits 10 minutes after the last request, on `keys lock`, or when the vault's
 * own auto-lock fires, whichever is first. Nothing decrypted is written to disk;
 * the ciphertext cache is.
 */

/** How long the agent stays unlocked after its last request. */
export const AGENT_IDLE_MS = 10 * 60_000;

/** Keeps the socket's backlog of half-written requests from growing without bound. */
const MAX_REQUEST_BYTES = 1024 * 1024;

export interface AgentOptions {
  socketPath: string;
  /** This agent's build (`runningBuild`); a request stamped with another is refused. */
  build: string;
  session: Session;
  host: NodeHost;
  clipboard: Clipboard;
  /**
   * Runs before every save and throws to stop it: the CLI checks that the deployed
   * app reads the vault format it writes (`checkAppReadsOurFormat`).
   */
  beforeSave?: () => Promise<void>;
  idleMs?: number;
  /** Called once, after the agent has stopped and the clipboard is cleared. */
  onExit?: () => void;
}

export interface Agent {
  server: Server;
  stop(): Promise<void>;
}

function failure(error: unknown): { message: string; code: ExitCode } {
  if (error instanceof CliError) return { message: error.message, code: error.code };
  if (error instanceof OfflineError) {
    return { message: 'Can’t reach Keys. Changes need a connection.', code: EXIT.failed };
  }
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

export async function startAgent(options: AgentOptions): Promise<Agent> {
  const { socketPath, session, host, clipboard } = options;
  const idleMs = options.idleMs ?? AGENT_IDLE_MS;
  let deadline = host.now() + idleMs;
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

  const status = (): AgentResult => {
    const snap = session.getSnapshot();
    return {
      op: 'status',
      status: {
        version: snap.version,
        savedAt: snap.vault?.savedAt,
        locksInMs: Math.max(0, deadline - host.now()),
        ...(snap.sync.kind === 'error' || snap.sync.kind === 'offline'
          ? { syncError: snap.sync.kind === 'error' ? snap.sync.message : 'Offline.' }
          : {}),
      },
    };
  };

  function vault() {
    const v = session.getSnapshot().vault;
    if (!v) throw new CliError('Keys locked. Run the command again to unlock.', EXIT.locked);
    return v;
  }

  async function handle(request: AgentRequest): Promise<AgentResult> {
    switch (request.op) {
      case 'status':
        return status();
      case 'list':
        await session.refresh();
        return { op: 'list', items: search(vault(), request.query) };
      case 'show':
        await session.refresh();
        return { op: 'show', detail: describe(vault(), request.ref) };
      case 'get': {
        await session.refresh();
        return { op: 'get', ...getValue(vault(), request.ref, request.field) };
      }
      case 'file': {
        await session.refresh();
        const file = fileRef(vault(), request.ref, request.file);
        const bytes = await session.readFile(file.id);
        return { op: 'file', name: file.name, base64: Buffer.from(bytes).toString('base64') };
      }
      case 'tags':
        await session.refresh();
        return { op: 'tags', tags: listTags(vault()) };
      case 'copy': {
        await session.refresh();
        const v = vault();
        const { field, value } = getValue(v, request.ref, request.field);
        await clearClipboard();
        await clipboard.write(value);
        const seconds = v.settings.clipboardClearSeconds;
        const timer = setTimeout(() => void clearClipboard(), seconds * 1000);
        copied = { value, timer };
        // Stay up until the clipboard is cleared, even past the idle limit.
        deadline = Math.max(deadline, host.now() + seconds * 1000);
        return { op: 'copy', field, clearAfterSeconds: seconds };
      }
      case 'env': {
        await session.refresh();
        return { op: 'env', ...envEntries(vault(), request.tag, request.env) };
      }
      case 'set': {
        await session.refresh();
        let result: { created: boolean; field: string } | undefined;
        const { op: _op, ...set } = request;
        await options.beforeSave?.();
        await session.save((draft) => {
          result = setValue(draft, set);
        });
        if (!result) throw new CliError('Couldn’t save.');
        return { op: 'set', ...result };
      }
      case 'edit': {
        await session.refresh();
        // A dry run first, so an edit with nothing to do saves no new vault version.
        const dry = applyEdit(structuredClone(vault()), request.edit);
        if (!dry.changed) return { op: 'edit', ...dry };
        await options.beforeSave?.();
        let result: EditResult | undefined;
        await session.save((draft) => {
          result = applyEdit(draft, request.edit);
        });
        if (!result) throw new CliError('Couldn’t save.');
        return { op: 'edit', ...result };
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
      request = parsed;
      host.touch();
      deadline = Math.max(deadline, host.now() + idleMs);
      const result = await handle(request);
      const sync = session.getSnapshot().sync;
      response = {
        ok: true,
        result,
        ...(sync.kind === 'error' || sync.kind === 'offline'
          ? { syncError: sync.kind === 'error' ? sync.message : 'Offline.' }
          : {}),
      };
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
      options.onExit?.();
    })();
    return stopping;
  }

  // The vault's own auto-lock (its `autoLockMinutes`) ends the agent too.
  const unsubscribe = session.subscribe(() => {
    if (session.getSnapshot().status.kind !== 'unlocked') void stop();
  });
  const ticker = setInterval(() => {
    if (host.now() >= deadline) void stop();
  }, 1000);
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
