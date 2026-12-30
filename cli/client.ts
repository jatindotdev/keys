import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { ApiRequestError, OfflineError } from '@/vault/storage';

import { slotKey } from '../shared/objects';
import {
  type AccessToken,
  type Config,
  excludeAccessFromBackups,
  readAccess,
  requireConfig,
} from './config';
import { type Enclave, openSlot } from './enclave';
import { CliError, EXIT } from './errors';
import { readIfExists } from './files';
import { type Paths, removeOldCache } from './paths';
import {
  type AgentRequest,
  type AgentResponse,
  type AgentResult,
  isAgentResponse,
  type StampedRequest,
} from './protocol';
import { remoteStorage } from './remote';
import { vaultTrouble } from './vault-trouble';

/** How long a new agent may take to load the vault and start listening. */
const AGENT_START_TIMEOUT_MS = 30_000;
/** argv[2] that makes the bundle run as the agent (`main.ts`). */
export const AGENT_ARG = '__agent';
/** argv[2] `install.sh` runs on the new build after an update (`main.ts`). */
export const AFTER_UPDATE_ARG = '__after-update';
/** How long `lockAgent` waits for a locked agent to remove its socket. */
const LOCK_WAIT_MS = 2000;
const LOCK_POLL_MS = 20;
/** What an agent from before build stamps answers for an op it doesn't know. */
const UNKNOWN_REQUEST = 'Unknown request.';

/** Sends one request to a running agent; undefined when none is running. */
export function ask(socketPath: string, req: StampedRequest): Promise<AgentResponse | undefined> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = '';
    let connected = false;
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      connected = true;
      socket.write(`${JSON.stringify(req)}\n`);
    });
    socket.on('data', (chunk: string) => (buffer += chunk));
    socket.on('end', () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(buffer);
      } catch {
        parsed = undefined;
      }
      if (isAgentResponse(parsed)) resolve(parsed);
      else reject(new CliError('The Keys agent stopped. Run the command again.'));
    });
    socket.on('error', (error) => {
      if (!connected) resolve(undefined);
      else reject(error);
    });
  });
}

/**
 * Starts the agent with the unlocked identity. The real one spawns this bundle
 * detached (`AGENT_ARG`) and hands the identity over a pipe, never argv or a file.
 */
export type AgentLauncher = (identity: string) => Promise<void>;

/** The agent's one-line answer when it couldn't start. */
export function failureLine(error: CliError): string {
  return `error ${error.code} ${error.message}`;
}

function startFailure(line: string): CliError {
  const [, digits, message] = /^error (\d) (.+)$/.exec(line) ?? [];
  const code = Object.values(EXIT).find((c) => String(c) === digits);
  return new CliError(message ?? 'The Keys agent failed to start.', code ?? EXIT.failed);
}

export function processLauncher(script: string): AgentLauncher {
  return (identity) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script, AGENT_ARG], {
        detached: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      let out = '';
      const timer = setTimeout(() => {
        finish(new CliError('The Keys agent didn’t start in time.'));
      }, AGENT_START_TIMEOUT_MS);
      function finish(error?: Error) {
        clearTimeout(timer);
        child.stdout.removeAllListeners();
        child.stdout.destroy();
        child.unref();
        if (error) reject(error);
        else resolve();
      }
      child.on('error', () => finish(new CliError('Couldn’t start the Keys agent.')));
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        out += chunk;
        const line = out.split('\n')[0];
        if (!out.includes('\n') || line === undefined) return;
        if (line === 'ready') finish();
        else finish(startFailure(line));
      });
      child.on('exit', () => {
        if (!out.includes('\n')) finish(new CliError('The Keys agent failed to start.'));
      });
      child.stdin.end(`${JSON.stringify({ identity })}\n`);
    });
}

export interface ClientContext {
  paths: Paths;
  /** This CLI's build (`runningBuild`), stamped on every request. */
  build: string;
  enclave: Enclave;
  launch: AgentLauncher;
  /** Replaces `fetch` (tests reach the Worker in process). */
  fetcher?: typeof fetch;
  /** Prints a warning on stderr. */
  warn: (message: string) => void;
}

const REFUSED_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308, 401, 403]);

/** Turns storage errors into what the person can do about them. */
export function explain(error: unknown, config?: Pick<Config, 'label'>): unknown {
  const trouble = vaultTrouble(error);
  if (trouble) return trouble;
  if (error instanceof ApiRequestError && REFUSED_STATUSES.has(error.status)) {
    return new CliError(
      'Cloudflare Access refused the service token. Run keys logout, then keys login with a current token.',
      EXIT.setup,
    );
  }
  if (error instanceof ApiRequestError && error.status === 404 && config) {
    return new CliError(
      `This Mac’s slot (${config.label}) was removed. Run keys logout, then keys login.`,
      EXIT.setup,
    );
  }
  if (error instanceof OfflineError)
    return new CliError('Can’t reach Keys. Check your connection.');
  return error;
}

/** This Mac's slot file, from the server. */
async function slotFile(
  ctx: ClientContext,
  config: Config,
  access: AccessToken | undefined,
): Promise<Uint8Array> {
  try {
    return await remoteStorage(config.url, access, ctx.fetcher).get(slotKey(config.slotId));
  } catch (error) {
    throw explain(error, config);
  }
}

/** One Touch ID (or password) prompt, then an agent holding the vault key. */
export async function unlock(ctx: ClientContext): Promise<void> {
  const config = await requireConfig(ctx.paths);
  const access = await readAccess(ctx.paths);
  await removeOldCache(ctx.paths);
  await excludeAccessFromBackups(ctx.paths);
  if (!(await readIfExists(ctx.paths.enclaveKey))) {
    throw new CliError('This Mac’s key is missing. Run keys logout, then keys login.', EXIT.setup);
  }
  const slot = await slotFile(ctx, config, access);
  const identity = await openSlot(ctx.enclave, ctx.paths.enclaveKey, slot);
  await ctx.launch(identity);
}

/**
 * Locks a running agent, as `keys lock` does, and waits until its socket is
 * gone so a new agent can take the path. False when none was running.
 */
export async function lockAgent(socketPath: string): Promise<boolean> {
  if (!(await ask(socketPath, { op: 'lock' }))) return false;
  await socketGone(socketPath);
  return true;
}

/** Waits up to `LOCK_WAIT_MS` for a locking agent to remove its socket. */
async function socketGone(socketPath: string): Promise<void> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      await stat(socketPath);
    } catch {
      return;
    }
    await sleep(LOCK_POLL_MS);
  }
}

/** An agent from another build: it refused the request, or doesn't know the op (an older one). */
function isStale(response: AgentResponse): boolean {
  return !response.ok && (response.stale === true || response.message === UNKNOWN_REQUEST);
}

/**
 * Sends a request, unlocking first when no agent is running. An agent from
 * another build (left running by `keys update`) does nothing with it: it is
 * locked, and the request is sent once more after a new unlock. So is a
 * request that reached an agent whose day had already ended.
 */
export async function request(ctx: ClientContext, req: AgentRequest): Promise<AgentResult> {
  const stamped: StampedRequest = { ...req, build: ctx.build };
  let response = await ask(ctx.paths.socket, stamped);
  if (response && isStale(response)) {
    await lockAgent(ctx.paths.socket);
    ctx.warn('Keys was running an older build. Locked it, so this unlocks the new one.');
    response = undefined;
  } else if (response && !response.ok && response.locked) {
    await socketGone(ctx.paths.socket);
    response = undefined;
  }
  if (!response) {
    await unlock(ctx);
    response = await ask(ctx.paths.socket, stamped);
  }
  if (!response) throw new CliError('The Keys agent didn’t answer. Run the command again.');
  if (!response.ok) throw new CliError(response.message, response.code);
  return response.result;
}
