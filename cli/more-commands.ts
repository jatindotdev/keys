import type { DotenvEntry } from '@/core/env';
import {
  DEFAULT_PASSWORD_OPTIONS,
  generatePassword,
  PASSPHRASE_WORDS_MAX,
  PASSPHRASE_WORDS_MIN,
  PASSWORD_LENGTH_MAX,
  PASSWORD_LENGTH_MIN,
  type PasswordOptions,
} from '@/core/password';
import { backupTar } from '@/vault/session';

import { request } from './client';
import {
  ArgsError,
  columns,
  type Context,
  credentialRef,
  parse,
  REF_OPTIONS,
  str,
  wholeNumber,
  writeOut,
} from './command-kit';
import { readAccess, requireConfig } from './config';
import { CliError, EXIT } from './errors';
import { remoteStorage } from './remote';
import { type Change, type HistoryEntry, type ListView, VIEWS, type ViewItem } from './vault-more';
import type { CredentialRef } from './vault-ops';

/**
 * `keys` commands for the web's views, history and revert, rotation reminders,
 * providers, tag appearance, the full generator, one-time codes, unlock slots,
 * `.env` for one or every credential, and the encrypted backup. `main.ts` routes to
 * them; the vault side is `vault-more.ts`, run by the agent (`agent-more.ts`).
 */

/** `ls`'s view flags: at most one, else undefined for the plain list. */
export const VIEW_OPTIONS = {
  expiring: { type: 'boolean' },
  rotation: { type: 'boolean' },
  conflicts: { type: 'boolean' },
  deleted: { type: 'boolean' },
} as const;

export function chosenView(values: Partial<Record<ListView, unknown>>): ListView | undefined {
  const picked = VIEWS.filter((view) => values[view] === true);
  if (picked.length > 1) {
    throw new CliError(
      'Pick one of --expiring, --rotation, --conflicts and --deleted.',
      EXIT.usage,
    );
  }
  return picked[0];
}

function days(n: number, ahead: string, behind: string): string {
  if (n === 0) return `${ahead} today`;
  const count = Math.abs(n) === 1 ? '1 day' : `${Math.abs(n)} days`;
  return n > 0 ? `${ahead} in ${count}` : `${behind} ${count} ago`;
}

/** Why an item is in its view, in words. */
function reason(item: ViewItem): string {
  if (item.expiresInDays !== undefined) return days(item.expiresInDays, 'expires', 'expired');
  if (item.rotationDueInDays !== undefined) {
    return days(item.rotationDueInDays, 'rotation due', 'rotation was due');
  }
  if (item.deletedAt !== undefined) return `deleted ${item.deletedAt.slice(0, 10)}`;
  if (item.heads !== undefined) return `edited in ${item.heads} places`;
  return '';
}

const EMPTY_VIEW: Record<ListView, string> = {
  expiring: 'Nothing expires soon.',
  rotation: 'Nothing is due for rotation.',
  conflicts: 'Nothing was edited in two places.',
  deleted: 'Nothing was deleted.',
};

/** `keys ls --expiring` and the other views: the web's rules and order, no values. */
export async function listView(
  ctx: Context,
  view: ListView,
  ids: boolean,
  json: boolean,
  environment?: string,
) {
  const result = await request(ctx, { op: 'view', view });
  if (result.op !== 'view') return;
  const items = environment
    ? result.items.filter((item) => item.environment === environment)
    : result.items;
  if (json) {
    ctx.out(`${JSON.stringify(items, null, 2)}\n`);
    return;
  }
  if (items.length === 0) {
    ctx.say(environment ? `${EMPTY_VIEW[view].slice(0, -1)} in ${environment}.` : EMPTY_VIEW[view]);
    return;
  }
  const lines = items.map((item) => [
    ...(ids ? [item.id] : []),
    item.name,
    item.kind,
    item.tags.join(', '),
    item.environment ?? '',
    reason(item),
  ]);
  ctx.out(`${columns(lines)}\n`);
}

/** A time in the Mac's zone, 12-hour: "7 Dec 2026, 4:05 pm". */
function when(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone,
  }).format(new Date(iso));
}

function historyLine(v: HistoryEntry, timeZone: string): string {
  const marks = [v.current ? 'current' : '', v.otherEdit ? 'other edit' : '']
    .filter(Boolean)
    .join(', ');
  const head = `${v.number}  ${when(v.createdAt, timeZone)}  ${v.title}${marks ? ` (${marks})` : ''}`;
  return [head, ...v.changes.map((c) => `   ${c}`)].join('\n');
}

/** `keys history <name>`: every version, newest first, with what changed. Names only, no values. */
export async function historyCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, { ...REF_OPTIONS, json: { type: 'boolean' } });
  const target = credentialRef(values, positionals);
  if (!target || target.rest.length > 0) {
    throw new CliError('Usage: keys history <name>', EXIT.usage);
  }
  const result = await request(ctx, { op: 'history', ref: target.ref });
  if (result.op !== 'history') return;
  const h = result.history;
  if (values.json) {
    ctx.out(`${JSON.stringify(h, null, 2)}\n`);
    return;
  }
  const notes = [
    ...(h.deleted ? ['It’s deleted. keys revert <name> <version> brings a version back.'] : []),
    ...(h.conflict
      ? [
          'Edited in two places. Keep one with keys revert <name> <version>. The other stays in history.',
        ]
      : []),
  ];
  const count = h.versions.length === 1 ? '1 version' : `${h.versions.length} versions`;
  ctx.out(
    [
      `${h.name}: ${count}`,
      ...notes,
      ...h.versions.map((v) => historyLine(v, ctx.timeZone())),
      '',
    ].join('\n'),
  );
}

async function change(ctx: Context, c: Change) {
  const result = await request(ctx, { op: 'change', change: c });
  if (result.op === 'change') ctx.say(result.message);
}

/** A credential and exactly `count` more words, else the usage line. */
function credentialAnd(
  values: { env?: unknown; id?: unknown },
  positionals: string[],
  count: number,
  usage: string,
): { ref: CredentialRef; rest: string[] } {
  const found = credentialRef(values, positionals);
  if (!found || found.rest.length !== count) throw new CliError(`Usage: ${usage}`, EXIT.usage);
  return found;
}

/** `keys revert <name> <version>`: a version from `keys history` becomes the newest. */
export async function revertCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, REF_OPTIONS);
  const { ref, rest } = credentialAnd(values, positionals, 1, 'keys revert <name> <version>');
  await change(ctx, { type: 'revert', ref, version: rest[0] ?? '' });
}

/** `keys rotate <name> <days>`, or `--off`. */
export async function rotateCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, { ...REF_OPTIONS, off: { type: 'boolean' } });
  const off = values.off === true;
  const { ref, rest } = credentialAnd(
    values,
    positionals,
    off ? 0 : 1,
    'keys rotate <name> <days>, or keys rotate <name> --off',
  );
  if (off) {
    await change(ctx, { type: 'rotate', ref });
    return;
  }
  const n = wholeNumber('days', rest[0]);
  await change(ctx, { type: 'rotate', ref, ...(n === undefined ? {} : { days: n }) });
}

/** `keys provider <name> <provider>`, or `--clear`. */
export async function providerCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, { ...REF_OPTIONS, clear: { type: 'boolean' } });
  const clear = values.clear === true;
  const { ref, rest } = credentialAnd(
    values,
    positionals,
    clear ? 0 : 1,
    'keys provider <name> <provider>, or keys provider <name> --clear',
  );
  await change(ctx, { type: 'provider', ref, ...(clear ? {} : { provider: rest[0] ?? '' }) });
}

const APPEARANCE = { icon: { type: 'string' }, colour: { type: 'string' } } as const;

/** `keys tag-new <name>` and `keys tag-edit <name>`, with `--icon` and `--colour`. */
export async function tagAppearance(ctx: Context, command: 'tag-new' | 'tag-edit', args: string[]) {
  const { values, positionals } = parse(args, APPEARANCE);
  const [name, ...extra] = positionals;
  if (name === undefined) {
    throw new CliError(`Usage: keys ${command} <tag> [--icon i] [--colour c]`, EXIT.usage);
  }
  if (extra.length > 0) throw new ArgsError('word', extra.join(' '));
  const icon = str(values.icon);
  const colour = str(values.colour);
  if (command === 'tag-edit' && icon === undefined && colour === undefined) {
    throw new CliError('Say what to change: --icon, --colour or both.', EXIT.usage);
  }
  await change(ctx, {
    type: command,
    name,
    ...(icon === undefined ? {} : { icon }),
    ...(colour === undefined ? {} : { colour }),
  });
}

/** `keys totp <name>`: the current code. Agents need --copy: a code is a secret. */
export async function totpCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, { ...REF_OPTIONS, copy: { type: 'boolean' } });
  const { ref } = credentialAnd(values, positionals, 0, 'keys totp <name> [--copy]');
  const copy = values.copy === true;
  if (ctx.agentMode && !copy) {
    throw new CliError('Agents can’t print values. Use --copy.', EXIT.usage);
  }
  const result = await request(ctx, { op: 'totp', ref, copy });
  if (result.op !== 'totp') return;
  if (result.code === undefined) {
    ctx.say(
      `Copied ${result.name}’s code. It changes in ${result.secondsLeft} s and clears in ${result.clearAfterSeconds ?? 0} s.`,
    );
    return;
  }
  ctx.out(`${result.code}\n`);
  ctx.say(`Changes in ${result.secondsLeft} s.`);
}

const SLOT_NAMES = { passkey: 'passkey', cli: 'Mac', recovery: 'recovery key' } as const;

/** `keys slots`: what unlocks the vault, with any the vault doesn't list. No keys. Removing one stays in the web's Settings. */
export async function slotsCommand(ctx: Context, args: string[]) {
  const { values } = parse(args, { json: { type: 'boolean' } }, false);
  const result = await request(ctx, { op: 'slots' });
  if (result.op !== 'slots') return;
  if (values.json) {
    ctx.out(`${JSON.stringify(result.slots, null, 2)}\n`);
    return;
  }
  const lines = result.slots.map((s) => [
    SLOT_NAMES[s.type],
    s.label,
    `added ${s.createdAt.slice(0, 10)}`,
  ]);
  ctx.out(lines.length > 0 ? `${columns(lines)}\n` : '');
  if (result.slots.some((s) => s.unknown)) {
    ctx.say(
      'The vault doesn’t list the unknown ones, but they may still unlock it. Remove any that isn’t yours in Settings, in your browser.',
    );
  }
}

/**
 * `keys backup --out <path>`: every stored object, still encrypted, in one tar, the
 * same file as Settings' Export. Needs no unlock; allowed in agent mode.
 */
export async function backupCommand(ctx: Context, args: string[]) {
  const { values } = parse(args, { out: { type: 'string' }, force: { type: 'boolean' } }, false);
  const out = str(values.out);
  if (out === undefined) throw new CliError('Usage: keys backup --out <path>', EXIT.usage);
  const config = await requireConfig(ctx.paths);
  const storage = remoteStorage(config.url, await readAccess(ctx.paths), ctx.fetcher);
  const bytes = await backupTar(storage);
  await writeOut(out, bytes, values.force === true);
  ctx.say(`Wrote the encrypted backup to ${out}.`);
}

/**
 * `.env` entries for one credential (`ref`) or every live one (`env` narrows to an
 * environment), with the export's warnings on stderr.
 */
export async function scopedEnv(
  ctx: Context,
  ref: CredentialRef | undefined,
  env: string | undefined,
  allow: string[],
): Promise<DotenvEntry[]> {
  const result = await request(ctx, {
    op: 'env-scope',
    ...(ref ? { ref } : {}),
    ...(env === undefined ? {} : { env }),
    allow,
  });
  if (result.op !== 'env-scope') throw new CliError('Unexpected answer from the agent.');
  for (const warning of result.warnings) ctx.warn(warning);
  if (result.count === 0) ctx.warn(`Nothing to export${env ? ` in ${env}` : ''}.`);
  return result.entries;
}

/** A whole number from `min` to `max`, or undefined when the flag is absent. */
function inRange(flag: string, value: string | undefined, min: number, max: number) {
  const n = wholeNumber(flag, value);
  if (n !== undefined && (n < min || n > max)) {
    throw new CliError(`--${flag} takes ${min} to ${max}.`, EXIT.usage);
  }
  return n;
}

const GEN_OPTIONS = {
  length: { type: 'string' },
  'no-letters': { type: 'boolean' },
  'no-digits': { type: 'boolean' },
  'no-symbols': { type: 'boolean' },
  'avoid-look-alikes': { type: 'boolean' },
  words: { type: 'string' },
  separator: { type: 'string' },
  capitalize: { type: 'boolean' },
  digit: { type: 'boolean' },
} as const;

const CHARACTER_FLAGS = ['length', 'no-letters', 'no-digits', 'no-symbols', 'avoid-look-alikes'];
const PASSPHRASE_FLAGS = ['separator', 'capitalize', 'digit'];

/**
 * `keys gen`: the web generator's options (`src/core/password.ts`) and defaults.
 * Characters by default; `--words n` makes a passphrase.
 */
export function genCommand(ctx: Context, args: string[]) {
  const { values } = parse(args, GEN_OPTIONS, false);
  const given = (flags: string[]) => flags.filter((f) => f in values).map((f) => `--${f}`);
  const words = inRange('words', str(values.words), PASSPHRASE_WORDS_MIN, PASSPHRASE_WORDS_MAX);
  const wrong = words === undefined ? given(PASSPHRASE_FLAGS) : given(CHARACTER_FLAGS);
  if (wrong.length > 0) {
    throw new CliError(
      words === undefined
        ? `${wrong.join(', ')} need --words: they’re for passphrases.`
        : `${wrong.join(', ')} are for characters, not --words.`,
      EXIT.usage,
    );
  }
  const length = inRange('length', str(values.length), PASSWORD_LENGTH_MIN, PASSWORD_LENGTH_MAX);
  const separator = str(values.separator);
  const options: PasswordOptions = {
    ...DEFAULT_PASSWORD_OPTIONS,
    ...(words === undefined ? {} : { mode: 'passphrase' as const, words }),
    ...(length === undefined ? {} : { length }),
    ...(values['no-letters'] ? { letters: false } : {}),
    ...(values['no-digits'] ? { digits: false } : {}),
    ...(values['no-symbols'] ? { symbols: false } : {}),
    ...(values['avoid-look-alikes'] ? { avoidLookAlikes: true } : {}),
    ...(separator === undefined ? {} : { separator }),
    ...(values.capitalize ? { capitalize: true } : {}),
    ...(values.digit ? { includeDigit: true } : {}),
  };
  if (!options.letters && !options.digits && !options.symbols) {
    throw new CliError('Leave at least one of letters, digits and symbols.', EXIT.usage);
  }
  ctx.out(`${generatePassword(options)}\n`);
}
