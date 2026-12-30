import { hostname } from 'node:os';

import { newId } from '@/core/model';
import { WrongRecoveryKeyError } from '@/vault/session';

import { slotKey } from '../shared/objects';
import { ask, type ClientContext, explain } from './client';
import {
  type AccessToken,
  isLocalUrl,
  parseAccessToken,
  readAccess,
  readConfig,
  writeAccess,
  writeConfig,
} from './config';
import { openSlot, wrapForSlot } from './enclave';
import { CliError, EXIT } from './errors';
import { ensureDir, readIfExists, remove } from './files';
import { remoteStorage } from './remote';
import { cliSession, NodeHost } from './session';
import type { Prompter } from './tty';

export interface LoginContext extends ClientContext {
  prompter: Prompter;
  /** Piped stdin, or undefined when stdin is a terminal. */
  readStdin: () => Promise<string | undefined>;
  /** Prints progress on stderr. */
  say: (message: string) => void;
}

/** "CLI on studio-mac": the slot's name in Settings. */
export function defaultLabel(): string {
  return `CLI on ${hostname().replace(/\.local$/, '')}`;
}

async function askAccess(ctx: LoginContext): Promise<AccessToken> {
  const piped = await ctx.readStdin();
  if (piped !== undefined) {
    const token = parseAccessToken(piped);
    if (!token) {
      throw new CliError(
        'Pipe the service token as two lines: the client id, then the secret.',
        EXIT.usage,
      );
    }
    return token;
  }
  const clientId = (await ctx.prompter.ask('Access service token client id: ')).trim();
  const clientSecret = (await ctx.prompter.ask('Client secret: ', { hidden: true })).trim();
  if (!clientId || !clientSecret)
    throw new CliError('The service token needs both parts.', EXIT.usage);
  return { clientId, clientSecret };
}

/**
 * Sets this Mac up: the service token, the recovery key (to open the vault once,
 * as the web does, with scrypt), a new Secure Enclave key, and a CLI slot
 * `keys/<slot>.age` for it, named in the vault by a normal save. Then one Touch
 * ID to check the new slot opens, which leaves Keys unlocked.
 */
export async function login(ctx: LoginContext, url: string, label: string): Promise<void> {
  const p = ctx.paths;
  const existing = await readConfig(p);
  if (existing) {
    throw new CliError(
      `This Mac is already set up (${existing.label}). Run keys logout first.`,
      EXIT.usage,
    );
  }
  await ensureDir(p.home);
  const access = isLocalUrl(url) ? undefined : await askAccess(ctx);
  const storage = remoteStorage(url, access, ctx.fetcher);
  try {
    await storage.list('keys/');
  } catch (error) {
    throw explain(error);
  }
  const host = new NodeHost();
  const session = cliSession(storage, host);
  await session.start();
  const { status } = session.getSnapshot();
  if (status.kind === 'empty')
    throw new CliError(`No vault yet. Set it up at ${url} first.`, EXIT.setup);
  if (status.kind !== 'locked') throw new CliError('Can’t reach Keys. Check your connection.');

  const recoveryKey = await ctx.prompter.ask('Recovery key: ', { hidden: true });
  ctx.say('Opening the vault. This takes a few seconds.');
  try {
    await session.unlockWithRecovery(recoveryKey);
  } catch (error) {
    if (error instanceof WrongRecoveryKeyError) throw new CliError(error.message, EXIT.locked);
    throw explain(error);
  }

  try {
    const publicKey = (await readIfExists(p.enclaveKey))
      ? await ctx.enclave.publicKey(p.enclaveKey)
      : await ctx.enclave.create(p.enclaveKey);
    const slotId = newId();
    await session.addSlot({ slotId, type: 'cli', label }, (identity) =>
      wrapForSlot(publicKey, identity),
    );
    if (access) await writeAccess(p, access);
    await writeConfig(p, { url, slotId, label });

    ctx.say('Touch ID once to check this Mac’s key.');
    const slot = await storage.get(slotKey(slotId));
    const identity = await openSlot(ctx.enclave, p.enclaveKey, slot);
    await ctx.launch(identity);
  } catch (error) {
    throw explain(error);
  } finally {
    session.lock();
  }
}

/** Removes this Mac's files. The slot itself stays until it's removed in Settings. */
export async function logout(ctx: ClientContext): Promise<string | undefined> {
  const p = ctx.paths;
  const config = await readConfig(p).catch(() => undefined);
  await ask(p.socket, { op: 'lock' }).catch(() => undefined);
  const hadAccess = (await readAccess(p).catch(() => undefined)) !== undefined;
  await Promise.all([p.config, p.access, p.enclaveKey, p.seen, p.oldCache, p.socket].map(remove));
  if (!config && !hadAccess) return undefined;
  return config?.label;
}
