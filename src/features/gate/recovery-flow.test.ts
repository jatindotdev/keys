import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';

import { ageOps } from '@/vault/age-ops';
import { NoRecoveryKeyError, NotNewRecoveryKeyError, Session } from '@/vault/session';
import { ApiStorage, PasskeyHints } from '@/vault/storage';
import { FakeHost, FakePasskeys, TEST_SCRYPT_LOG_N } from '@/vault/test/fakes';
import type { FirstRecoveryOutcome, RecoveryOutcome } from '@/vault/types';

import {
  RECOVERY_KEY,
  RECOVERY_PATH,
  RETIRED_PREFIX,
  vaultKey,
  WAITING_RECOVERY_PREFIX,
} from '../../../shared/objects';
import {
  type EndingLine,
  type EndingPage,
  endingOfChecking,
  endingOfTyping,
  endingOfUndo,
} from './recovery-ending';

/**
 * Setting up, making a first recovery key, replacing, finishing and undoing, from the session through the real Worker to a bucket, with
 * every request in turn failed, lost, late or sent twice, and with a second device in between.
 * Each time, what the screen would say is compared with the files that are really there.
 *
 * The bucket is in memory, but for the races inside the Worker, which run on Cloudflare's own
 * local R2. `VITE_TEST_R2=1` runs everything there, which takes about two minutes.
 */

const START_TIMEOUT_MS = 30_000;
const MATRIX_TIMEOUT_MS = 60_000;
/** A late request lands after its sender gave up on it, and before a swap counts as settled. */
const LATE_MS = 15;
const SETTLE_MS = 400;
const SETUP_RETRY_MS = 4;
/** More requests than any one action makes, so every one of them has its turn. */
const MAX_REQUESTS = 30;
/** The requests of one look at which key works: two listings and the file in place. */
const LOOK_REQUESTS = 3;
const WRONG_KEY = 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA';

let r2: Bucket;
let dispose: () => Promise<void>;
let dbCount = 0;
let bucketCount = 0;

beforeAll(async () => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `app` in `worker/app.ts`
  ({ app } = (await import(WORKER_APP)) as { app: WorkerApp });
  const proxy = await getPlatformProxy<{ VAULT: Bucket }>({
    configPath: 'worker/test/r2.wrangler.json',
    persist: false,
  });
  r2 = proxy.env.VAULT;
  dispose = proxy.dispose;
}, START_TIMEOUT_MS);

afterAll(() => dispose());

/** What the Worker uses of R2. */
interface StoredObject {
  key: string;
  size: number;
  uploaded: Date;
  etag: string;
  httpEtag: string;
}
interface StoredBody extends StoredObject {
  body: BodyInit;
  arrayBuffer: () => Promise<ArrayBuffer>;
}
interface Bucket {
  get: (key: string) => Promise<StoredBody | null>;
  head: (key: string) => Promise<StoredObject | null>;
  put: (
    key: string,
    value: ArrayBuffer,
    options?: { onlyIf?: Headers | { etagMatches: string } },
  ) => Promise<StoredObject | null>;
  delete: (keys: string | string[]) => Promise<void>;
  list: (options: { prefix?: string }) => Promise<{ objects: StoredObject[]; truncated: boolean }>;
}

/** Everything on local R2, not only the races. */
const ALL_ON_R2 = import.meta.env.VITE_TEST_R2 === '1';

/** A bucket of its own inside local R2, so worlds can run side by side. */
function r2Bucket(): Bucket {
  const own = `${bucketCount++}/`;
  return {
    get: (key) => r2.get(own + key),
    head: (key) => r2.head(own + key),
    put: (key, value, options) => r2.put(own + key, value, options),
    delete: (keys) => r2.delete([keys].flat().map((key) => own + key)),
    list: async ({ prefix = '' }) => {
      const { objects } = await r2.list({ prefix: own + prefix });
      const inside = objects.map(({ key, size, uploaded, etag, httpEtag }) => ({
        key: key.slice(own.length),
        size,
        uploaded,
        etag,
        httpEtag,
      }));
      return { objects: inside, truncated: false };
    },
  };
}

async function later<T>(work: () => T): Promise<T> {
  await pause(0);
  return work();
}

/** The same in memory, a turn of the event loop per call. */
function memoryBucket(): Bucket {
  const store = new Map<string, { bytes: ArrayBuffer; uploaded: Date }>();
  let clock = Date.now();
  const find = (key: string): StoredBody | null => {
    const found = store.get(key);
    if (!found) return null;
    const { bytes, uploaded } = found;
    // As R2's: the same for the same bytes.
    const etag = new Uint8Array(bytes).join();
    return {
      key,
      size: bytes.byteLength,
      uploaded,
      etag,
      httpEtag: '"e"',
      body: bytes,
      arrayBuffer: () => Promise.resolve(bytes.slice()),
    };
  };
  return {
    get: (key) => later(() => find(key)),
    head: (key) => later(() => find(key)),
    put: (key, value, { onlyIf } = {}) =>
      later(() => {
        const current = find(key);
        if (onlyIf instanceof Headers ? current : onlyIf && current?.etag !== onlyIf.etagMatches) {
          return null;
        }
        store.set(key, { bytes: value.slice(), uploaded: new Date(++clock) });
        return find(key);
      }),
    delete: (keys) =>
      later(() => {
        for (const key of [keys].flat()) store.delete(key);
      }),
    list: ({ prefix = '' }) =>
      later(() => ({
        objects: [...store.keys()]
          .filter((key) => key.startsWith(prefix))
          .toSorted()
          .flatMap((key) => find(key) ?? []),
        truncated: false,
      })),
  };
}

const newBucket = () => (ALL_ON_R2 ? r2Bucket() : memoryBucket());

/** The Worker's Hono app, imported by a path TypeScript doesn't follow into the Worker's types. */
interface WorkerApp {
  request: (url: string, init: RequestInit, env: unknown, ctx: unknown) => Promise<Response>;
}
const WORKER_APP = '../../../worker/app.ts';
let app: WorkerApp;

/** What was said and wasn't so. */
type Wrongs = string[];

/** Runs `body` for every request an action makes, each in a world of its own. */
async function atEveryRequest(
  body: (at: number) => Promise<{ hit: boolean; wrongs: Wrongs }>,
): Promise<Wrongs> {
  const runs = await Promise.all(Array.from({ length: MAX_REQUESTS }, (_, at) => body(at)));
  if (!runs[0]?.hit || runs.at(-1)?.hit) throw new Error('Not every request had its turn.');
  return runs.flatMap(({ wrongs }, at) => wrongs.map((wrong) => `request ${at}: ${wrong}`));
}

type Send = () => Promise<Response>;
/** What the network does with one request. */
type Network = (send: Send, path: string, method: string) => Promise<Response>;

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
const lost = () => Promise.reject(new TypeError('Failed to fetch'));

class Device {
  readonly session: Session;
  network: Network = (send) => send();
  /** Requests still on their way after their sender gave up. */
  readonly late: Promise<unknown>[] = [];

  constructor(
    public bucket: Bucket,
    readonly passkeys = new FakePasskeys(),
  ) {
    this.session = new Session({
      storage: new ApiStorage((input, init) => this.fetch(input, init)),
      hints: new PasskeyHints(`flow-test-${dbCount++}`),
      crypto: ageOps,
      passkeys,
      rpId: 'localhost',
      host: new FakeHost(),
      recoveryLogN: TEST_SCRYPT_LOG_N,
      swapSettleMs: SETTLE_MS,
      setupRetryMs: SETUP_RETRY_MS,
    });
  }

  private async fetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
    const path = typeof input === 'string' ? input : '';
    const headers = new Headers(init.headers);
    const body = init.body ? await new Response(init.body).arrayBuffer() : undefined;
    if (body) headers.set('content-length', String(body.byteLength));
    const send = async () =>
      app.request(path, { method: init.method, headers, body }, bindings(this.bucket), {
        waitUntil: () => undefined,
        passThroughOnException: () => undefined,
        props: {},
      });
    return this.network(send, path, init.method ?? 'GET');
  }
}

function bindings(bucket: Bucket) {
  return { VAULT: bucket, ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '', DEV_SKIP_ACCESS: '1' };
}

/** Everything one device can meet at one request. */
const FAULTS = {
  'never sent': () => lost(),
  'answer lost': async (send) => {
    await send();
    return lost();
  },
  'landing late, answer lost': (send, _path, device) => {
    device.late.push(pause(LATE_MS).then(send));
    return lost();
  },
  'sent twice at once': async (send) => {
    const [, second] = await Promise.all([send(), send()]);
    return second;
  },
  'sent again later': (send, _path, device) => {
    device.late.push(pause(LATE_MS).then(send));
    return send();
  },
  'answer lost, then offline': async (send, _path, device) => {
    await send();
    device.network = () => lost();
    return lost();
  },
} satisfies Record<string, (send: Send, path: string, device: Device) => Promise<Response>>;
type Fault = keyof typeof FAULTS;
const FAULT_NAMES = Object.keys(FAULTS).filter((name): name is Fault => name in FAULTS);

/** Runs `act` with `meet` at request number `at`. Says if there was one, and how many after. */
async function withRequest<T>(
  device: Device,
  at: number,
  meet: (send: Send, path: string) => Promise<Response>,
  act: () => Promise<T>,
): Promise<{ result: T; hit: boolean; left: number }> {
  let count = 0;
  device.network = (send, path) => (count++ === at ? meet(send, path) : send());
  const result = await act();
  device.network = (send) => send();
  return { result, hit: count > at, left: count - at - 1 };
}

async function opensFile(bucket: Bucket, key: string, name: string): Promise<boolean> {
  const object = await bucket.get(name);
  if (!object) return false;
  const bytes = new Uint8Array(await object.arrayBuffer());
  return ageOps.unwrapWithPassphrase(key, bytes).then(
    () => true,
    () => false,
  );
}

const isLive = (bucket: Bucket, key: string) => opensFile(bucket, key, RECOVERY_KEY);

async function names(bucket: Bucket, prefix: string): Promise<string[]> {
  return (await bucket.list({ prefix })).objects.map(({ key }) => key);
}

/** Whether Keys takes this key at all: the one in place, or one waiting. */
async function opensKeys(bucket: Bucket, key: string): Promise<boolean> {
  const files = [RECOVERY_KEY, ...(await names(bucket, WAITING_RECOVERY_PREFIX))];
  return (await Promise.all(files.map((name) => opensFile(bucket, key, name)))).includes(true);
}

interface World {
  bucket: Bucket;
  device: Device;
  old: string;
  fresh: string;
}

/** `untrue` for a first recovery key. */
async function untrueFirst(
  said: string,
  { works }: FirstRecoveryOutcome,
  { bucket, fresh }: Pick<World, 'bucket' | 'fresh'>,
): Promise<Wrongs> {
  if (works === 'unknown') return /keep it/i.test(said) ? [] : [said];
  const isThere = (await bucket.head(RECOVERY_KEY)) !== null;
  const found = (await isLive(bucket, fresh)) ? 'new' : isThere ? 'another' : 'none';
  return works === found ? [] : [`${said} (${found})`];
}

/** What is said and isn't true of the files there now. */
async function untrue(
  said: string,
  outcome: RecoveryOutcome,
  { bucket, old, fresh }: World,
): Promise<Wrongs> {
  if ('isFirst' in outcome) return untrueFirst(said, outcome, { bucket, fresh });
  if (outcome.works === 'unknown') return /keep both/i.test(said) ? [] : [said];
  const isNewWaiting =
    outcome.works === 'old'
      ? outcome.newKey === 'waiting'
      : 'isNewKeyWaiting' in outcome && outcome.isNewKeyWaiting;
  const claims = [
    (await isLive(bucket, old)) === (outcome.works === 'old'),
    (await isLive(bucket, fresh)) === (outcome.works === 'new'),
    (await opensKeys(bucket, fresh)) === (outcome.works === 'new' || isNewWaiting),
  ];
  return claims.includes(false) ? [`${said} (${claims.join()})`] : [];
}

/** What is said and leaves someone who does as told without a key that works. */
async function unsafe(
  said: string,
  outcome: RecoveryOutcome,
  { bucket, old, fresh }: World,
): Promise<Wrongs> {
  if ('isFirst' in outcome) {
    const isGivenUp = /throw it away/.test(said);
    return isGivenUp && (await isLive(bucket, fresh)) ? [`${said} (not safe)`] : [];
  }
  if (outcome.works === 'another') return [];
  const isNewGivenUp = /throw it away|the new one doesn’t/.test(said);
  const isOldGivenUp = outcome.works === 'new';
  const kept = [...(isOldGivenUp ? [] : [old]), ...(isNewGivenUp ? [] : [fresh])];
  const live = await Promise.all(kept.map((key) => isLive(bucket, key)));
  return live.includes(true) ? [] : [`${said} (not safe)`];
}

function wordsOf(ending: 'done' | EndingPage | EndingLine | { toast: string }): string {
  if (ending === 'done') return 'Your new recovery key works. The old one no longer opens Keys.';
  if ('line' in ending) return ending.line;
  return 'toast' in ending ? ending.toast : `${ending.title}. ${ending.text}`;
}
const typingWords = (outcome: RecoveryOutcome) => wordsOf(endingOfTyping(outcome));

async function check(world: World, said: string, outcome: RecoveryOutcome): Promise<Wrongs> {
  const { late } = world.device;
  // With a request still on its way, the files may change right after the answer.
  const wrongs = late.length === 0 ? await untrue(said, outcome, world) : [];
  await Promise.all(late.splice(0));
  return [...wrongs, ...(await unsafe(said, outcome, world))];
}

/** The new key shown and saved, not typed yet. */
async function shown(bucket = newBucket()): Promise<World> {
  const device = new Device(bucket);
  await device.session.start();
  const { recoveryKey: old } = await device.session.setup('Mac');
  const { recoveryKey: fresh } = await device.session.startRecoveryReplacement();
  return { bucket, device, old, fresh };
}

const refusingSwaps: Network = (send, path) => (path === RECOVERY_PATH ? lost() : send());

/** The new wrap stored and not in place, as left behind by a lost connection. */
async function halfDone(bucket = newBucket()): Promise<World> {
  const world = await shown(bucket);
  world.device.network = refusingSwaps;
  const outcome = await world.device.session.finishRecoveryReplacement(world.fresh);
  if (outcome.works !== 'old') throw new Error('The swap got through.');
  world.device.network = (send) => send();
  world.device.session.cancelRecoveryReplacement();
  return world;
}

/** A vault with no recovery key, and the first one shown and saved, not typed yet. */
async function firstShown(bucket = newBucket()): Promise<World> {
  const device = new Device(bucket);
  await device.session.start();
  const { recoveryKey: old } = await device.session.setup('Mac');
  await bucket.delete(RECOVERY_KEY);
  await device.session.refresh();
  const { recoveryKey: fresh } = await device.session.startFirstRecovery();
  return { bucket, device, old, fresh };
}

/** What a page opened now would pass on. */
const sinceOf = (session: Device['session']) => session.getSnapshot().recovery?.unfinishedSince;

async function resumed(bucket = newBucket()): Promise<World> {
  const world = await halfDone(bucket);
  await world.device.session.resumeRecoveryReplacement(sinceOf(world.device.session));
  return world;
}

async function secondDevice({ bucket, device }: World): Promise<Device> {
  const other = new Device(bucket, device.passkeys);
  await other.session.unlockWithPasskey();
  return other;
}

/** Presses the button again until it's over, checking the words each time. */
async function retryToTheEnd(world: World, first: RecoveryOutcome): Promise<Wrongs> {
  const wrongs: Wrongs = [];
  let outcome = first;
  for (let tries = 0; tries < 3; tries++) {
    const ending = endingOfTyping(outcome);
    if (ending === 'done' || !('line' in ending)) break;
    outcome = await world.device.session.finishRecoveryReplacement(world.fresh);
    wrongs.push(...(await check(world, typingWords(outcome), outcome)));
  }
  return outcome.works === 'new' ? wrongs : [...wrongs, `never done: ${typingWords(outcome)}`];
}

/** The typed keys that were taken for the new one although they aren't, while it can be retried. */
async function wrongKeysTaken({ device, old }: World, last: RecoveryOutcome): Promise<Wrongs> {
  const ending = endingOfTyping(last);
  if (ending === 'done' || !('line' in ending)) return [];
  const taken: Wrongs = [];
  for (const [name, typed] of Object.entries({ 'a wrong key': WRONG_KEY, 'the old key': old })) {
    const error = await device.session.finishRecoveryReplacement(typed).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    if (!(error instanceof NotNewRecoveryKeyError)) taken.push(`${name} was taken`);
  }
  return taken;
}

const TYPING = {
  'a new key': shown,
  'a new key left waiting': resumed,
  'a first key': firstShown,
};

describe.concurrent.each(Object.entries(TYPING))('typing %s', (_name, begin) => {
  /** Types the new key with one fault, then goes on as `next` does. */
  const typeWith = (
    fault: Fault,
    next: (world: World, result: RecoveryOutcome) => Promise<Wrongs>,
  ) =>
    atEveryRequest(async (at) => {
      const world = await begin();
      const { device, fresh } = world;
      const { result, hit } = await withRequest(
        device,
        at,
        (send, path) => FAULTS[fault](send, path, device),
        () => device.session.finishRecoveryReplacement(fresh),
      );
      return { hit, wrongs: await next(world, result) };
    });

  it.each(FAULT_NAMES)(
    'says what is true with any request %s, and goes on from there',
    async (fault) => {
      const wrongs = await typeWith(fault, async (world, result) => [
        ...(await check(world, typingWords(result), result)),
        ...(await retryToTheEnd(world, result)),
      ]);
      expect(wrongs).toEqual([]);
    },
    MATRIX_TIMEOUT_MS,
  );

  it.each(FAULT_NAMES)(
    'never takes a wrong key when a request before was %s',
    async (fault) => {
      const wrongs = await typeWith(fault, async (world, result) => {
        const taken = await wrongKeysTaken(world, result);
        await Promise.all(world.device.late.splice(0));
        return taken;
      });
      expect(wrongs).toEqual([]);
    },
    MATRIX_TIMEOUT_MS,
  );

  it(
    'says what is true after a lock at any request, at the next unlock',
    async () => {
      const wrongs = await atEveryRequest(async (at) => {
        const world = await begin();
        const { device, fresh } = world;
        const { session } = device;
        const { hit } = await withRequest(
          device,
          at,
          async (send) => {
            const response = await send();
            session.lock();
            return response;
          },
          () => session.finishRecoveryReplacement(fresh).catch(() => undefined),
        );
        if (!hit) return { hit, wrongs: [] };
        await session.unlockWithPasskey();
        const outcome = await session.checkRecovery();
        if (!outcome) return { hit, wrongs: ['nothing said'] };
        const found = await check(world, wordsOf(endingOfChecking(outcome)), outcome);
        const isWaiting = outcome.works === 'old' && outcome.newKey === 'waiting';
        const { recovery, noRecovery } = session.getSnapshot();
        const isShownWaiting = recovery?.unfinishedSince !== undefined;
        if ((noRecovery?.kind === 'none') !== (outcome.works === 'none')) {
          found.push('Settings offers Create for something else');
        }
        if (isShownWaiting !== isWaiting) found.push('Settings shows something else');
        if (await session.checkRecovery()) found.push('said twice');
        return { hit, wrongs: found };
      });
      expect(wrongs).toEqual([]);
    },
    MATRIX_TIMEOUT_MS,
  );
});

describe.concurrent('undoing', () => {
  it.each(FAULT_NAMES)(
    'says what is true with any request %s',
    async (fault) => {
      const wrongs = await atEveryRequest(async (at) => {
        const world = await halfDone();
        const { device } = world;
        const { result, hit } = await withRequest(
          device,
          at,
          (send, path) => FAULTS[fault](send, path, device),
          () =>
            device.session.undoRecoveryReplacement(sinceOf(device.session)).catch(() => undefined),
        );
        // The refresh after the passkey failed: nothing was tried and nothing is said.
        const found = result ? await check(world, wordsOf(endingOfUndo(result)), result) : [];
        await Promise.all(device.late.splice(0));
        const again =
          result?.works === 'unknown' ? await device.session.checkRecovery() : undefined;
        if (again) found.push(...(await untrue(wordsOf(endingOfChecking(again)), again, world)));
        return { hit, wrongs: found };
      });
      expect(wrongs).toEqual([]);
    },
    MATRIX_TIMEOUT_MS,
  );

  it('says the new key is in place when the swap landed and both answers were lost', async () => {
    const world = await shown();
    const { device, fresh } = world;
    device.network = async (send, path) => {
      if (path !== RECOVERY_PATH) return send();
      return FAULTS['answer lost, then offline'](send, path, device);
    };
    const outcome = await device.session.finishRecoveryReplacement(fresh);
    expect(outcome).toEqual({ works: 'unknown' });
    device.session.cancelRecoveryReplacement();
    expect(device.session.getSnapshot().recovery?.isUnchecked).toBe(true);
    device.network = (send) => send();
    const undone = await device.session.undoRecoveryReplacement(sinceOf(device.session));
    expect(undone).toEqual({ works: 'new' });
    expect(await untrue(wordsOf(endingOfUndo(undone)), undone, world)).toEqual([]);
    expect(device.session.getSnapshot().recovery?.isUnchecked).toBeUndefined();
  });
});

/** What a second device does while the first is at it. `theirs` was made before. */
const MEANWHILE = {
  finishes: async (other: Device, fresh: string) => {
    await other.session.resumeRecoveryReplacement(sinceOf(other.session));
    await other.session.finishRecoveryReplacement(fresh);
  },
  undoes: async (other: Device) => {
    await other.session.undoRecoveryReplacement(sinceOf(other.session));
  },
  'puts its own key in place': async (other: Device, _fresh: string, theirs: string) => {
    await other.session.finishRecoveryReplacement(theirs);
  },
};
type Meanwhile = keyof typeof MEANWHILE;
const MEANWHILE_NAMES = Object.keys(MEANWHILE).filter(
  (name): name is Meanwhile => name in MEANWHILE,
);
const WHEN = ['before', 'after'] as const;

describe.concurrent('two devices', () => {
  const ACTIONS = {
    'typing a new key': {
      begin: shown,
      act: ({ device, fresh }: World) => device.session.finishRecoveryReplacement(fresh),
      say: typingWords,
    },
    'finishing one left waiting': {
      begin: resumed,
      act: ({ device, fresh }: World) => device.session.finishRecoveryReplacement(fresh),
      say: typingWords,
    },
    'going on with one left waiting': {
      begin: halfDone,
      act: ({ device }: World) => device.session.resumeRecoveryReplacement(sinceOf(device.session)),
      say: (outcome: RecoveryOutcome) => wordsOf(endingOfChecking(outcome)),
    },
    undoing: {
      begin: halfDone,
      act: ({ device }: World) => device.session.undoRecoveryReplacement(sinceOf(device.session)),
      say: (outcome: RecoveryOutcome) => wordsOf(endingOfUndo(outcome)),
    },
  };
  const cases = Object.keys(ACTIONS).flatMap((action) =>
    MEANWHILE_NAMES.flatMap((meanwhile) => WHEN.map((when) => ({ action, meanwhile, when }))),
  );

  it.each(cases)(
    '$action while the other $meanwhile $when any request',
    async ({ action, meanwhile, when }) => {
      const found = Object.entries(ACTIONS).find(([name]) => name === action);
      if (!found) throw new Error('No such action.');
      const [, { begin, act, say }] = found;
      const wrongs = await atEveryRequest(async (at) => {
        const world = await begin();
        const { bucket, device, fresh } = world;
        const other = await secondDevice(world);
        let theirs = '';
        if (meanwhile === 'puts its own key in place') {
          // Made before anything waits, as two people pressing Replace at once would.
          const waiting = await names(bucket, WAITING_RECOVERY_PREFIX);
          const [name] = waiting;
          const kept = name ? await bucket.get(name).then((o) => o?.arrayBuffer()) : undefined;
          if (name) await bucket.delete(name);
          theirs = (await other.session.startRecoveryReplacement()).recoveryKey;
          if (name && kept) await bucket.put(name, kept);
        }
        const step = () => MEANWHILE[meanwhile](other, fresh, theirs).catch(() => undefined);
        const { result, hit, left } = await withRequest(
          device,
          at,
          async (send) => {
            if (when === 'before') await step();
            const response = await send();
            if (when === 'after') await step();
            return response;
          },
          () => act(world).catch(() => undefined),
        );
        if (!result) return { hit, wrongs: [] };
        const said = say(result);
        // What the other did during the last look, or after it, can't be in the outcome.
        if (!hit || left >= LOOK_REQUESTS) {
          return { hit, wrongs: await untrue(said, result, world) };
        }
        return { hit, wrongs: when === 'before' ? await unsafe(said, result, world) : [] };
      });
      expect(wrongs).toEqual([]);
    },
    MATRIX_TIMEOUT_MS,
  );

  it('an undo during the swap keeps the old key, and both devices say so', async () => {
    const world = await resumed(r2Bucket());
    const { bucket: real, device, fresh } = world;
    const other = await secondDevice(world);
    let undone: RecoveryOutcome | undefined;
    device.bucket = new Proxy(real, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== 'function') return value;
        return async (key: string, ...rest: unknown[]) => {
          const isRetiring = name === 'put' && key.startsWith(RETIRED_PREFIX);
          if (isRetiring)
            undone = await other.session.undoRecoveryReplacement(sinceOf(other.session));
          return Reflect.apply(value, target, [key, ...rest]);
        };
      },
    });
    const outcome = await device.session.finishRecoveryReplacement(fresh);
    expect(undone).toEqual({ works: 'old', newKey: 'removed' });
    expect(outcome).toEqual({ works: 'old', newKey: 'removed' });
    expect(await untrue(typingWords(outcome), outcome, world)).toEqual([]);
    expect(await names(real, RETIRED_PREFIX)).toEqual([]);
  });

  it('an undo during the swap’s last write says the new key is in place', async () => {
    const world = await resumed(r2Bucket());
    const { bucket: real, device, fresh } = world;
    const other = await secondDevice(world);
    let undoing: Promise<RecoveryOutcome> | undefined;
    device.bucket = new Proxy(real, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== 'function') return value;
        return async (key: string, ...rest: unknown[]) => {
          if (name === 'put' && key === RECOVERY_KEY) {
            // Lands once the undo has removed the waiting wrap and read the old one in place.
            const looked = new Promise<void>((resolve) => {
              other.network = async (send, path) => {
                const isUndone = (await names(real, WAITING_RECOVERY_PREFIX)).length === 0;
                const response = await send();
                if (isUndone && path.endsWith(RECOVERY_KEY)) resolve();
                return response;
              };
            });
            undoing = other.session.undoRecoveryReplacement(sinceOf(other.session));
            await looked;
          }
          return Reflect.apply(value, target, [key, ...rest]);
        };
      },
    });
    const outcome = await device.session.finishRecoveryReplacement(fresh);
    const undone = await undoing;
    expect(outcome).toEqual({ works: 'new' });
    expect(undone).toEqual({ works: 'new' });
    expect(await untrue(typingWords(outcome), outcome, world)).toEqual([]);
  });

  it('pressing again while the first swap is still on its way ends with the new key', async () => {
    const lates = [1, 5, 10, 20, 40, 80].map(async (lateMs) => {
      const world = await shown(r2Bucket());
      const { bucket, device, fresh } = world;
      let sent = false;
      device.network = (send, path) => {
        if (path !== RECOVERY_PATH || sent) return send();
        sent = true;
        device.late.push(pause(lateMs).then(send));
        return lost();
      };
      const first = await device.session.finishRecoveryReplacement(fresh);
      const wrongs = await retryToTheEnd(world, first);
      await Promise.all(device.late);
      const retired = await names(bucket, RETIRED_PREFIX);
      return { wrongs, isLive: await isLive(bucket, fresh), retired: retired.length };
    });
    const done = { wrongs: [], isLive: true, retired: 1 };
    expect(await Promise.all(lates)).toEqual(lates.map(() => done));
  });
});

/** What can go on being wrong, so trying again doesn't help. */
const LASTING_FAULTS = {
  'offline from then on': () => lost(),
  'answers lost from then on': async (send) => {
    await send();
    return lost();
  },
  'only writes failing from then on': (send, _path, method) => (method === 'PUT' ? lost() : send()),
  'refused by the server from then on': () => Promise.resolve(new Response('', { status: 500 })),
  'met by a sign-in page from then on': () =>
    Promise.resolve(
      new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } }),
    ),
} satisfies Record<string, (send: Send, path: string, method: string) => Promise<Response>>;
type LastingFault = keyof typeof LASTING_FAULTS;
const LASTING_NAMES = Object.keys(LASTING_FAULTS).filter(
  (name): name is LastingFault => name in LASTING_FAULTS,
);

/** What holds however setup ended, once the network is back. */
async function checkSetup(
  { bucket, device }: { bucket: Bucket; device: Device },
  ended: string | Error,
): Promise<Wrongs> {
  const { session, passkeys } = device;
  await Promise.all(device.late.splice(0));
  const wrongs: Wrongs = [];
  if (typeof ended === 'string') {
    if (!(await isLive(bucket, ended))) wrongs.push('the key shown doesn’t open the vault');
    return wrongs;
  }
  const isVaultThere = (await bucket.head(vaultKey(1))) !== null;
  if (!(ended instanceof NoRecoveryKeyError)) {
    if (session.getSnapshot().status.kind === 'unlocked') wrongs.push('open, with no word of it');
    const next = new Device(bucket, passkeys);
    await next.session.start();
    if (isVaultThere) {
      // The one passkey made is the way in.
      await next.session.unlockWithPasskey().catch(() => wrongs.push('a vault nobody can open'));
    } else {
      const key = await next.session.setup('Again').then(({ recoveryKey }) => recoveryKey);
      if (!(await isLive(bucket, key))) wrongs.push('setup can’t run again');
    }
    return wrongs;
  }
  if (session.getSnapshot().status.kind !== 'unlocked') wrongs.push('not open');
  await session.refresh();
  const { recovery, noRecovery, vault, sync } = session.getSnapshot();
  if (sync.kind === 'error') wrongs.push(sync.message);
  if (vault?.slots.some(({ type }) => type === 'recovery')) wrongs.push('a false record');
  if ((await bucket.head(RECOVERY_KEY)) === null) {
    if (noRecovery?.kind !== 'none') wrongs.push('Settings doesn’t offer Create');
    const { recoveryKey } = await session.startFirstRecovery();
    const outcome = await session.finishRecoveryReplacement(recoveryKey);
    if (outcome.works !== 'new' || !(await isLive(bucket, recoveryKey))) {
      wrongs.push('Create fails');
    }
  } else {
    if (!recovery?.isUnrecorded) wrongs.push('Settings says the key was shown');
    const { recoveryKey } = await session.startRecoveryReplacement();
    const outcome = await session.finishRecoveryReplacement(recoveryKey);
    if (outcome.works !== 'new') wrongs.push('Replace fails');
  }
  const after = session.getSnapshot();
  if (after.recovery?.isUnrecorded !== undefined || after.noRecovery) {
    wrongs.push('Settings doesn’t show the new key');
  }
  return wrongs;
}

const newWorld = async () => {
  const bucket = newBucket();
  const device = new Device(bucket);
  await device.session.start();
  return { bucket, device };
};
const setUp = ({ session }: Device) =>
  session.setup('Mac').then(
    ({ recoveryKey }) => recoveryKey,
    (error: unknown) => (error instanceof Error ? error : new Error('Not an error')),
  );

describe.concurrent('setting up', () => {
  it.each(FAULT_NAMES)(
    'leaves a vault that opens, and says what is true, with any request %s',
    async (fault) => {
      const wrongs = await atEveryRequest(async (at) => {
        const world = await newWorld();
        const { device } = world;
        const { result, hit } = await withRequest(
          device,
          at,
          (send, path) => FAULTS[fault](send, path, device),
          () => setUp(device),
        );
        return { hit, wrongs: await checkSetup(world, result) };
      });
      expect(wrongs).toEqual([]);
    },
    MATRIX_TIMEOUT_MS,
  );

  it.each(LASTING_NAMES)(
    'leaves a vault that opens, and says what is true, %s',
    async (fault) => {
      const wrongs = await atEveryRequest(async (at) => {
        const world = await newWorld();
        const { device } = world;
        let count = 0;
        device.network = (send, path, method) =>
          count++ < at ? send() : LASTING_FAULTS[fault](send, path, method);
        const ended = await setUp(device);
        device.network = (send) => send();
        return { hit: count > at, wrongs: await checkSetup(world, ended) };
      });
      expect(wrongs).toEqual([]);
    },
    MATRIX_TIMEOUT_MS,
  );

  it('tries again by itself, and shows the key', async () => {
    const { bucket, device } = await newWorld();
    const failed = new Set<string>();
    device.network = (send, path, method) => {
      if (method !== 'PUT' || failed.has(path)) return send();
      failed.add(path);
      return lost();
    };
    const ended = await setUp(device);
    expect(failed.size).toBe(3);
    expect(typeof ended === 'string' && (await isLive(bucket, ended))).toBe(true);
  });

  it('a second try clears the passkey file of the first', async () => {
    const { bucket, device } = await newWorld();
    device.network = (send, path) => (path.endsWith(vaultKey(1)) ? lost() : send());
    expect(await setUp(device)).toBeInstanceOf(Error);
    expect(await names(bucket, 'keys/')).toHaveLength(1);
    device.network = (send) => send();
    expect(typeof (await setUp(device))).toBe('string');
    expect(await names(bucket, 'keys/')).toHaveLength(2);
  });

  it('two devices at once: one vault, which the winner opens', async () => {
    const bucket = r2Bucket();
    const devices = [new Device(bucket), new Device(bucket)];
    await Promise.all(devices.map(({ session }) => session.start()));
    const ended = await Promise.all(devices.map(setUp));
    const keys = ended.filter((end) => typeof end === 'string');
    expect(keys).toHaveLength(1);
    expect(await isLive(bucket, keys[0] ?? '')).toBe(true);
    expect(await names(bucket, 'keys/')).toHaveLength(2);
    expect(ended.find((end) => end instanceof Error)).toMatchObject({
      message: 'A vault was just set up. Reload Keys to open it.',
    });
  });
});

describe.concurrent('two devices making a first recovery key', () => {
  it.each(WHEN)(
    'the other makes its own %s any request',
    async (when) => {
      const wrongs = await atEveryRequest(async (at) => {
        const world = await firstShown();
        const { bucket, device, fresh } = world;
        const other = await secondDevice(world);
        const { recoveryKey: theirs } = await other.session.startFirstRecovery();
        let otherSaid: RecoveryOutcome | undefined;
        const step = async () => {
          otherSaid = await other.session.finishRecoveryReplacement(theirs);
        };
        const { result, hit } = await withRequest(
          device,
          at,
          async (send) => {
            if (when === 'before') await step();
            const response = await send();
            if (when === 'after') await step();
            return response;
          },
          () => device.session.finishRecoveryReplacement(fresh),
        );
        const found = await check(world, typingWords(result), result);
        if (otherSaid) {
          const theirWorld = { ...world, fresh: theirs };
          found.push(...(await untrue(typingWords(otherSaid), otherSaid, theirWorld)));
          if ([result.works, otherSaid.works].filter((works) => works === 'new').length !== 1) {
            found.push('not one winner');
          }
        }
        if ((await names(bucket, WAITING_RECOVERY_PREFIX)).length > 0) found.push('one waiting');
        return { hit, wrongs: found };
      });
      expect(wrongs).toEqual([]);
    },
    MATRIX_TIMEOUT_MS,
  );

  it('at once on R2: one wins, and both say so', async () => {
    const rounds = Array.from({ length: 10 }, async () => {
      const world = await firstShown(r2Bucket());
      const other = await secondDevice(world);
      const { recoveryKey: theirs } = await other.session.startFirstRecovery();
      const [mine, others] = await Promise.all([
        world.device.session.finishRecoveryReplacement(world.fresh),
        other.session.finishRecoveryReplacement(theirs),
      ]);
      expect([mine.works, others.works].toSorted((a, b) => a.localeCompare(b))).toEqual([
        'another',
        'new',
      ]);
      const winner = mine.works === 'new' ? world.fresh : theirs;
      expect(await isLive(world.bucket, winner)).toBe(true);
    });
    await Promise.all(rounds);
  });
});
