import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';

import { ApiRequestError, OfflineError } from '@/vault/storage';

import { slotKey } from '../shared/objects';
import { type AccessToken, type Config, readAccess, requireConfig } from './config';
import { type Enclave, openSlot } from './enclave';
import { CliError, EXIT } from './errors';
import { FileCache } from './file-cache';
import { readIfExists } from './files';
import type { Paths } from './paths';
import {
  type AgentRequest,
  type AgentResponse,
  type AgentResult,
  isAgentResponse,
} from './protocol';
import { remoteStorage } from './remote';

/** How long a new agent may take to load the vault and start listening. */
const AGENT_START_TIMEOUT_MS = 30_000;
/** argv[2] that makes the bundle run as the agent (`main.ts`). */
export const AGENT_ARG = '__agent';

/** Sends one request to a running agent; undefined when none is running. */
export function ask(socketPath: string, req: AgentRequest): Promise<AgentResponse | undefined> {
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
        else finish(new CliError(line.replace(/^error /, '') || 'The Keys agent failed to start.'));
      });
      child.on('exit', () => {
        if (!out.includes('\n')) finish(new CliError('The Keys agent failed to start.'));
      });
      child.stdin.end(`${JSON.stringify({ identity })}\n`);
    });
}

export interface ClientContext {
  paths: Paths;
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

/** The slot file from the server, or the cached copy when offline. */
async function slotFile(
  ctx: ClientContext,
  config: Config,
  access: AccessToken | undefined,
): Promise<Uint8Array> {
  const key = slotKey(config.slotId);
  try {
    return await remoteStorage(config.url, access, ctx.fetcher).get(key);
  } catch (error) {
    if (!(error instanceof OfflineError)) throw explain(error, config);
    const cached = (await new FileCache(ctx.paths.cache).getSlots())[key];
    if (!cached) throw explain(error, config);
    return cached;
  }
}

/** One Touch ID (or password) prompt, then an agent holding the vault key. */
export async function unlock(ctx: ClientContext): Promise<void> {
  const config = await requireConfig(ctx.paths);
  const access = await readAccess(ctx.paths);
  if (!(await readIfExists(ctx.paths.enclaveKey))) {
    throw new CliError('This Mac’s key is missing. Run keys logout, then keys login.', EXIT.setup);
  }
  const slot = await slotFile(ctx, config, access);
  const identity = await openSlot(ctx.enclave, ctx.paths.enclaveKey, slot);
  await ctx.launch(identity);
}

/** Sends a request, unlocking first when no agent is running. */
export async function request(ctx: ClientContext, req: AgentRequest): Promise<AgentResult> {
  let response = await ask(ctx.paths.socket, req);
  if (!response) {
    await unlock(ctx);
    response = await ask(ctx.paths.socket, req);
  }
  if (!response) throw new CliError('The Keys agent didn’t answer. Run the command again.');
  if (!response.ok) throw new CliError(response.message, response.code);
  if (response.syncError !== undefined) {
    ctx.warn(`Couldn’t reach Keys, so this is the copy saved on this Mac. ${response.syncError}`);
  }
  return response.result;
}
