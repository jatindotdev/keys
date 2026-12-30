import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ageOps } from '@/vault/age-ops';
import { Session } from '@/vault/session';
import { PasskeyHints } from '@/vault/storage';
import { FakeHost, FakePasskeys, TEST_SCRYPT_LOG_N } from '@/vault/test/fakes';

import { VERSION_PATH } from '../../shared/version';
import { type Agent, startAgent } from '../agent';
import { checkAppReadsOurFormat } from '../app-version';
import type { Clipboard } from '../clipboard';
import { lockSettings, readAccess, requireConfig } from '../config';
import { systemTimeZone } from '../lock';
import type { Context } from '../main';
import { paths } from '../paths';
import { remoteFetch, remoteStorage } from '../remote';
import { SeenFile } from '../seen';
import { cliSession, NodeHost } from '../session';
import { checkSlot } from '../slot-check';
import { SoftwareEnclave } from './software-enclave';

/**
 * The CLI against the real Worker code (`worker/app.ts`) in process, on an
 * in-memory R2 with the dev Access stand-in (`DEV_SKIP_ACCESS`), plus a web
 * device (the app's `Session` with fake passkeys) to make the vault and check
 * what the CLI saved. The Enclave is a software P-256 key.
 */

export const URL_BASE = 'https://keys.test';
export const TEST_BUILD = 'test-build';

/** What the API asks R2 to check before a put. */
type OnlyIf = Headers | { etagMatches: string };

function etag(bytes: Uint8Array | undefined): string | undefined {
  return bytes && Buffer.from(bytes).toString('hex');
}

/** Just enough of R2 for the API: conditional puts, head, list, get, delete. */
export function memoryBucket() {
  const store = new Map<string, Uint8Array>();
  /** When each object's bytes were stored, moved on whenever a test puts other bytes there. */
  const times = new WeakMap<Uint8Array, Date>();
  let clock = 0;
  function uploaded(bytes: Uint8Array): Date {
    const at = times.get(bytes) ?? new Date(++clock);
    times.set(bytes, at);
    return at;
  }
  const bucket = {
    async put(key: string, body: ArrayBuffer, options?: { onlyIf?: OnlyIf }) {
      const onlyIf = options?.onlyIf;
      if (onlyIf instanceof Headers) {
        if (onlyIf.get('if-none-match') === '*' && store.has(key)) return null;
      } else if (onlyIf && etag(store.get(key)) !== onlyIf.etagMatches) return null;
      store.set(key, new Uint8Array(body));
      return { size: body.byteLength, uploaded: new Date(0) };
    },
    async head(key: string) {
      return store.has(key) ? { key } : null;
    },
    async get(key: string) {
      const bytes = store.get(key);
      if (!bytes) return null;
      const arrayBuffer = () => Promise.resolve(new Uint8Array(bytes).buffer);
      return { body: bytes, httpEtag: '"e"', etag: etag(bytes), arrayBuffer };
    },
    async list({ prefix }: { prefix: string }) {
      const objects = [...store.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, bytes]) => ({ key, size: bytes.byteLength, uploaded: uploaded(bytes) }));
      return { objects, truncated: false };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
  return { store, bucket };
}

export class MemoryClipboard implements Clipboard {
  text = '';
  write(text: string) {
    this.text = text;
    return Promise.resolve();
  }
  read() {
    return Promise.resolve(this.text);
  }
}

/** The part of the Worker's Hono app the harness calls. */
interface WorkerApp {
  request(
    url: string,
    init: RequestInit,
    env: unknown,
    ctx: { waitUntil: (work: Promise<unknown>) => void; passThroughOnException: () => void },
  ): Response | Promise<Response>;
}

/**
 * Loaded at run time so the CLI's typecheck doesn't need the Workers types; the
 * Worker's own tests check `app` itself.
 */
const WORKER_APP = '../../worker/app.ts';

async function workerApp(): Promise<WorkerApp> {
  const module: unknown = await import(/* @vite-ignore */ WORKER_APP);
  if (typeof module === 'object' && module !== null && 'app' in module) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the Worker's Hono app
    return module.app as WorkerApp;
  }
  throw new Error('worker/app.ts has no app export.');
}

let dbCount = 0;

/** The real setup's folder, which no test may touch. */
const REAL_HOME = paths({}).home;

/** The Worker's object API. */
const API_BASE = '/api/objects';

/** A clock tests can set: unset fields follow the real clock and zone. */
export interface TestClock {
  time?: number;
  zone?: string;
}

/** The agent's host on the test clock. */
class TestHost extends NodeHost {
  constructor(private readonly clock: TestClock) {
    super();
  }
  override now() {
    return this.clock.time ?? Date.now();
  }
  override timeZone() {
    return this.clock.zone ?? systemTimeZone();
  }
}

/** How often test agents check whether to lock, so tests needn't wait a second. */
const TEST_TICK_MS = 10;

export async function world({ idleMs, tickMs }: { idleMs?: number; tickMs?: number } = {}) {
  const clock: TestClock = {};
  const { store, bucket } = memoryBucket();
  const app = await workerApp();
  const bindings = {
    VAULT: bucket,
    ASSETS: { fetch: async () => new Response('page') },
    ACCESS_TEAM_DOMAIN: '',
    ACCESS_AUD: '',
    DEV_SKIP_ACCESS: '1',
  };
  /** The CLI's requests' service token client ids. */
  const clientIds: (string | null)[] = [];
  /** The CLI's requests' hosts. */
  const hosts: string[] = [];
  let refuse = false;
  let down = false;
  /** Replaces the Worker's answer to `/api/version`, as an older or newer app would give. */
  let versionAnswer: (() => Response) | undefined;
  /** Replaces the Worker's answers to the CLI's object requests. */
  let objectAnswer: (() => Response | Promise<Response>) | undefined;
  const serve =
    (fromWeb: boolean): typeof fetch =>
    async (input, init) => {
      if (down && !fromWeb) throw new TypeError('fetch failed');
      if (refuse)
        return new Response(null, {
          status: 302,
          headers: { location: 'https://login', 'content-type': 'text/html' },
        });
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (versionAnswer && url.pathname === VERSION_PATH) return versionAnswer();
      if (objectAnswer && !fromWeb && url.pathname.startsWith(API_BASE)) return objectAnswer();
      const body = request.method === 'PUT' ? await request.arrayBuffer() : undefined;
      const headers = new Headers(request.headers);
      if (body) headers.set('content-length', String(body.byteLength));
      if (!fromWeb) {
        clientIds.push(headers.get('cf-access-client-id'));
        hosts.push(new URL(request.url).host);
      }
      // The Worker honours DEV_SKIP_ACCESS only on localhost, so the request reaches
      // it there, whatever host the CLI was given.
      const local = new URL(`${url.pathname}${url.search}`, 'http://localhost');
      const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined };
      return app.request(local.href, { method: request.method, headers, body }, bindings, ctx);
    };
  const fetcher = serve(false);

  const web = new Session({
    storage: remoteStorage(URL_BASE, undefined, serve(true)),
    hints: new PasskeyHints(`cli-test-${dbCount++}`),
    crypto: ageOps,
    passkeys: new FakePasskeys(),
    rpId: 'localhost',
    host: new FakeHost(),
    recoveryLogN: TEST_SCRYPT_LOG_N,
  });

  // The socket path must stay under macOS's 104-byte limit, so not the long scratch path.
  const home = await mkdtemp(join(tmpdir(), 'keys-cli-'));
  // Anything that reads `paths()` from the environment lands in the temp folder too.
  process.env.KEYS_HOME = home;
  const p = paths();
  if (p.home !== home || p.home === REAL_HOME) {
    throw new Error('Tests must run with KEYS_HOME set to a temp folder.');
  }
  let launches = 0;
  let slotChecks = 0;
  const enclave = new SoftwareEnclave();
  const clipboard = new MemoryClipboard();
  const agents: Agent[] = [];
  const output = { out: '', err: '', bytes: [] as Uint8Array[] };
  let tty = false;
  let interactive = false;
  const answers: string[] = [];
  let stdin: string | undefined;
  const execs: { command: string[]; env: Record<string, string> }[] = [];

  const ctx: Context = {
    agentMode: false,
    build: TEST_BUILD,
    paths: p,
    enclave,
    fetcher,
    launch: async (identity) => {
      launches += 1;
      const config = await requireConfig(p);
      const host = new TestHost(clock);
      const lock = lockSettings(config);
      const session = cliSession(remoteStorage(config.url, await readAccess(p), fetcher), host, {
        idleLock: lock.mode === 'idle',
        seen: new SeenFile(p, config.url),
      });
      await session.unlockWithSlot(() => Promise.resolve(identity));
      const access = await readAccess(p);
      agents.push(
        await startAgent({
          socketPath: p.socket,
          build: ctx.build,
          session,
          host,
          clipboard,
          lock,
          checkSlot: () => {
            slotChecks += 1;
            return checkSlot(config, access, fetcher);
          },
          tickMs: tickMs ?? TEST_TICK_MS,
          beforeSave: () => checkAppReadsOurFormat(remoteFetch(config.url, access, fetcher)),
          idleMs,
        }),
      );
    },
    warn: (m) => (output.err += `${m}\n`),
    say: (m) => (output.err += `${m}\n`),
    out: (t) => (output.out += t),
    outBytes: (b) => output.bytes.push(b),
    stdoutIsTTY: () => tty,
    interactive: () => interactive,
    bundleDir: home,
    prompter: {
      ask: (question) => {
        const answer = answers.shift();
        return answer === undefined
          ? Promise.reject(new Error(`Unexpected question: ${question}`))
          : Promise.resolve(answer);
      },
    },
    readStdin: () => {
      const value = stdin;
      stdin = undefined;
      return Promise.resolve(value);
    },
    exec: (command, env) => {
      execs.push({ command, env });
      return Promise.resolve(0);
    },
    now: () => clock.time ?? Date.now(),
    timeZone: () => clock.zone ?? systemTimeZone(),
  };

  return {
    store,
    web,
    ctx,
    paths: p,
    enclave,
    clipboard,
    clock,
    clientIds,
    hosts,
    execs,
    output,
    answer: (...a: string[]) => answers.push(...a),
    pipe: (text: string) => {
      stdin = text;
    },
    /** How many times an agent was started. */
    launches: () => launches,
    /** How many times agents asked whether the slot still exists. */
    slotChecks: () => slotChecks,
    /** Makes stdin and stderr terminals, so `logout` may ask. */
    interactiveTerminal: (on: boolean) => {
      interactive = on;
    },
    /** Makes stdout a terminal, or a pipe again. */
    terminal: (on: boolean) => {
      tty = on;
    },
    /** Makes the server unreachable for the CLI. */
    serverDown: (on: boolean) => {
      down = on;
    },
    refuseAccess: (on: boolean) => {
      refuse = on;
    },
    /** Answers `/api/version` with this instead of the Worker; undefined restores it. */
    answerVersion: (answer: (() => Response) | undefined) => {
      versionAnswer = answer;
    },
    /** Answers the CLI's object requests with this instead of the Worker; undefined restores it. */
    answerObjects: (answer: (() => Response | Promise<Response>) | undefined) => {
      objectAnswer = answer;
    },
    /** Resolves once every agent has stopped and finished its queued writes. */
    agentsStopped: async () => {
      await Promise.all(agents.map((a) => a.stop()));
    },
    async cleanup() {
      await Promise.all(agents.map((a) => a.stop()));
      // A write the agent still has in flight can land mid-removal (ENOTEMPTY); rm retries then.
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
      delete process.env.KEYS_HOME;
    },
  };
}
