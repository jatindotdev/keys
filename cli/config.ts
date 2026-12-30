import { excludeFromBackups } from './backup-exclusion';
import { CliError, EXIT } from './errors';
import { readIfExists, readJson, writePrivate } from './files';
import { DEFAULT_LOCK, isLockMode, type LockMode, type LockSettings, parseDayEnd } from './lock';
import type { Paths } from './paths';

/** What `keys login` set up on this Mac. */
export interface Config {
  url: string;
  /** This Mac's slot: `keys/<slotId>.age`. */
  slotId: string;
  /** Its name in Settings, e.g. "CLI on studio-mac". */
  label: string;
  /** When an unlock ends (`keys config lock`); unset means `DEFAULT_LOCK.mode`. */
  lock?: LockMode;
  /** When the day ends in day mode, `HH:MM` (`keys config day-end`). */
  dayEnd?: string;
}

/** This Mac's lock settings, with the defaults filled in. */
export function lockSettings(config: Config): LockSettings {
  return { mode: config.lock ?? DEFAULT_LOCK.mode, dayEnd: config.dayEnd ?? DEFAULT_LOCK.dayEnd };
}

/** The Cloudflare Access service token the CLI sends with every request. */
export interface AccessToken {
  clientId: string;
  clientSecret: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export async function readConfig(p: Paths): Promise<Config | undefined> {
  const value = await readJson(p.config);
  if (value === undefined) return undefined;
  if (
    isRecord(value) &&
    typeof value.url === 'string' &&
    typeof value.slotId === 'string' &&
    typeof value.label === 'string'
  ) {
    const dayEnd = typeof value.dayEnd === 'string' ? parseDayEnd(value.dayEnd) : undefined;
    return {
      url: value.url,
      slotId: value.slotId,
      label: value.label,
      // A setting that doesn't read falls back to its default.
      ...(isLockMode(value.lock) ? { lock: value.lock } : {}),
      ...(dayEnd ? { dayEnd } : {}),
    };
  }
  throw new CliError(`${p.config} is damaged. Run keys logout, then keys login.`, EXIT.setup);
}

export async function requireConfig(p: Paths): Promise<Config> {
  const config = await readConfig(p);
  if (!config) throw new CliError('This Mac isn’t set up. Run keys login.', EXIT.setup);
  return config;
}

export async function writeConfig(p: Paths, config: Config): Promise<void> {
  await writePrivate(p.config, `${JSON.stringify(config, null, 2)}\n`);
}

export async function readAccess(p: Paths): Promise<AccessToken | undefined> {
  const value = await readJson(p.access);
  if (value === undefined) return undefined;
  if (
    isRecord(value) &&
    typeof value.clientId === 'string' &&
    typeof value.clientSecret === 'string'
  ) {
    return { clientId: value.clientId, clientSecret: value.clientSecret };
  }
  throw new CliError(`${p.access} is damaged. Run keys logout, then keys login.`, EXIT.setup);
}

/** Saves the service token, kept out of backups from the moment the file has its name. */
export async function writeAccess(p: Paths, token: AccessToken): Promise<void> {
  await writePrivate(p.access, `${JSON.stringify(token)}\n`, { prepare: excludeFromBackups });
}

/** Keeps a service token an earlier CLI saved out of backups too. */
export async function excludeAccessFromBackups(p: Paths): Promise<void> {
  if (await readIfExists(p.access)) await excludeFromBackups(p.access);
}

/** Local dev servers have no Cloudflare Access, so no service token is needed. */
export function isLocalUrl(url: string): boolean {
  const { hostname } = new URL(url);
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * Whether `keys login` may use this URL: https, since every request carries the
 * service token, or a local dev server.
 */
export function isAllowedUrl(url: string): boolean {
  const { protocol } = new URL(url);
  return protocol === 'https:' || (protocol === 'http:' && isLocalUrl(url));
}

/** A line's value without a `NAME=` prefix or quotes. */
function unquote(line: string): string {
  return line.replace(/^[A-Z_]+=/, '').replaceAll(/^["']|["']$/g, '');
}

/**
 * Parses a service token typed or piped in: two lines (client id, then secret),
 * optionally as `CF_ACCESS_CLIENT_ID=...` / `CF_ACCESS_CLIENT_SECRET=...`, or the
 * JSON `{ "clientId", "clientSecret" }`.
 */
export function parseAccessToken(text: string): AccessToken | undefined {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const value: unknown = JSON.parse(trimmed);
      if (
        isRecord(value) &&
        typeof value.clientId === 'string' &&
        typeof value.clientSecret === 'string'
      ) {
        return { clientId: value.clientId.trim(), clientSecret: value.clientSecret.trim() };
      }
    } catch {
      return undefined;
    }
    return undefined;
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length !== 2) return undefined;
  const [first = '', second = ''] = lines;
  const byName = (name: string) => lines.find((l) => l.startsWith(`${name}=`));
  const id = byName('CF_ACCESS_CLIENT_ID') ?? first;
  const secret = byName('CF_ACCESS_CLIENT_SECRET') ?? second;
  const token = { clientId: unquote(id), clientSecret: unquote(secret) };
  return token.clientId && token.clientSecret ? token : undefined;
}
