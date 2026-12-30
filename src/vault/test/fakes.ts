import {
  type ObjectInfo,
  RECOVERY_KEY,
  type RecoverySwap,
  vaultKey,
  vaultVersion,
} from '../../../shared/objects';
import { sha256Hex } from '../../../shared/sha256';
import { ageOps } from '../age-ops';
import { toBase64Url } from '../encoding';
import {
  PasskeyCancelledError,
  type PasskeyRef,
  type Passkeys,
  slotIdForCredential,
  WrongPasskeyError,
} from '../passkeys';
import type { SessionHost } from '../session';
import { ApiRequestError, ConflictError, type ObjectStorage, OfflineError } from '../storage';

/** scrypt work factor for tests only, so recovery wraps take milliseconds. */
export const TEST_SCRYPT_LOG_N = 4;

/** The Worker's API and its bucket in memory, with a switch for going offline. */
export class MemoryStorage implements ObjectStorage {
  readonly objects = new Map<string, { bytes: Uint8Array; uploaded: string }>();
  offline = false;
  /** Runs before a put lands, to let a test slip in another device's write. */
  beforePut: ((key: string) => Promise<void>) | undefined;
  /** Runs before a recovery swap lands, or after it with its answer still on the way. */
  beforeSwap: (() => Promise<void>) | undefined;
  afterSwap: (() => void) | undefined;
  puts: string[] = [];
  gets: string[] = [];
  lists: string[] = [];
  private writes = 0;
  /** The server's clock. Each write is later than the last. */
  now = () => ++this.writes;

  private check() {
    if (this.offline) throw new OfflineError();
  }

  /** Writes past the API, as someone with the bucket's own credentials (or a fault) could. */
  tamper(key: string, bytes: Uint8Array) {
    this.objects.set(key, { bytes, uploaded: new Date(this.now()).toISOString() });
  }

  list(prefix: string): Promise<ObjectInfo[]> {
    this.check();
    this.lists.push(prefix);
    return Promise.resolve(
      [...this.objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, o]) => ({ key, size: o.bytes.length, uploaded: o.uploaded }))
        .toSorted((a, b) => a.key.localeCompare(b.key)),
    );
  }

  get(key: string): Promise<Uint8Array> {
    this.check();
    this.gets.push(key);
    const o = this.objects.get(key);
    if (!o) return Promise.reject(new ApiRequestError(404, 'not-found'));
    return Promise.resolve(new Uint8Array(o.bytes));
  }

  async put(key: string, bytes: Uint8Array): Promise<string | undefined> {
    this.check();
    const hook = this.beforePut;
    if (hook) {
      this.beforePut = undefined;
      await hook(key);
    }
    if (this.objects.has(key)) throw new ConflictError(key);
    // The Worker's `no-previous`: also a 409.
    const version = vaultVersion(key);
    if (version !== undefined && version > 1 && !this.objects.has(vaultKey(version - 1))) {
      throw new ConflictError(key);
    }
    this.puts.push(key);
    this.tamper(key, new Uint8Array(bytes));
    return this.objects.get(key)?.uploaded;
  }

  delete(key: string): Promise<void> {
    this.check();
    this.objects.delete(key);
    return Promise.resolve();
  }

  async replaceRecovery({ from, sha256, replaces }: RecoverySwap): Promise<void> {
    this.check();
    await this.beforeSwap?.();
    this.check();
    const hash = async (key: string) => {
      const object = this.objects.get(key);
      return object && sha256Hex(object.bytes);
    };
    if ((await hash(RECOVERY_KEY)) !== sha256) {
      const waiting = this.objects.get(from);
      if ((await hash(RECOVERY_KEY)) !== replaces) throw new ApiRequestError(409, 'changed');
      if (!waiting) throw new ApiRequestError(404, 'not-found');
      if ((await hash(from)) !== sha256) throw new ApiRequestError(409, 'changed');
      this.tamper(RECOVERY_KEY, waiting.bytes);
    }
    this.objects.delete(from);
    this.afterSwap?.();
  }
}

/**
 * Passkeys without WebAuthn: each "passkey" wraps with its credential id as an
 * age passphrase. `choose` picks which passkey the person "selects" next.
 */
export class FakePasskeys implements Passkeys {
  readonly created: PasskeyRef[] = [];
  choose: PasskeyRef | undefined;
  /** When set, prompts stay open until aborted. */
  hang = false;
  prompts = 0;

  private async promptOnce(signal: AbortSignal) {
    this.prompts++;
    if (signal.aborted) throw new PasskeyCancelledError();
    if (!this.hang) return;
    await new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new PasskeyCancelledError()));
    });
  }

  async create(_label: string, signal: AbortSignal): Promise<PasskeyRef> {
    await this.promptOnce(signal);
    const raw = crypto.getRandomValues(new Uint8Array(16));
    const ref: PasskeyRef = {
      slotId: await slotIdForCredential(raw),
      credentialId: toBase64Url(raw),
      transports: ['internal'],
    };
    this.created.push(ref);
    return ref;
  }

  async wrap(ref: PasskeyRef, secret: string, signal: AbortSignal): Promise<Uint8Array> {
    await this.promptOnce(signal);
    return ageOps.wrapWithPassphrase(ref.credentialId, secret, TEST_SCRYPT_LOG_N);
  }

  async unwrap(
    slots: ReadonlyMap<string, Uint8Array>,
    known: readonly PasskeyRef[],
    signal: AbortSignal,
  ) {
    await this.promptOnce(signal);
    const ref = this.choose ?? known[0] ?? this.created[0];
    const file = ref && slots.get(ref.slotId);
    if (!ref || !file) throw new WrongPasskeyError();
    return { secret: await ageOps.unwrapWithPassphrase(ref.credentialId, file), ref };
  }
}

/** A clock, timers and page events the test drives by hand. */
export class FakeHost implements SessionHost {
  time = Date.parse('2026-12-04T10:00:00.000Z');
  private timers: { ms: number; next: number; fn: () => void }[] = [];
  private inputs = new Set<() => void>();
  private focuses = new Set<() => void>();

  now() {
    return this.time;
  }

  every(ms: number, fn: () => void) {
    const timer = { ms, next: this.time + ms, fn };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((t) => t !== timer);
    };
  }

  onInput(fn: () => void) {
    this.inputs.add(fn);
    return () => void this.inputs.delete(fn);
  }

  onFocus(fn: () => void) {
    this.focuses.add(fn);
    return () => void this.focuses.delete(fn);
  }

  /** Moves the clock, firing due timers in order. */
  advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.next <= end).toSorted((a, b) => a.next - b.next)[0];
      if (!due) break;
      this.time = due.next;
      due.next += due.ms;
      due.fn();
    }
    this.time = end;
  }

  /** Jumps the clock without firing timers, as a throttled background tab does. */
  sleep(ms: number) {
    this.time += ms;
    for (const t of this.timers) t.next = this.time + t.ms;
  }

  input() {
    for (const fn of this.inputs) fn();
  }

  focus() {
    for (const fn of this.focuses) fn();
  }

  get timerCount() {
    return this.timers.length;
  }
}
