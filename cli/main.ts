import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { basename, resolve as resolvePath } from 'node:path';

import { ENV_OFF, isValidEnvName, toDotenv } from '@/core/env';

import { MAX_OBJECT_BYTES } from '../shared/objects';
import { acceptCommand } from './accept';
import { startAgent } from './agent';
import {
  AGENT_REFUSAL,
  isAgentEnv,
  MIN_HASHED_LENGTH,
  sha256Hex,
  tooShortToHash,
} from './agent-mode';
import { checkAppReadsOurFormat } from './app-version';
import {
  AFTER_UPDATE_ARG,
  AGENT_ARG,
  failureLine,
  ask,
  type ClientContext,
  explain,
  lockAgent,
  processLauncher,
  request,
} from './client';
import { macClipboard } from './clipboard';
import {
  ArgsError,
  columns,
  type Context,
  credentialRef,
  parse,
  REF_OPTIONS,
  refName,
  str,
  writeOut,
} from './command-kit';
import {
  excludeAccessFromBackups,
  isAllowedUrl,
  lockSettings,
  readAccess,
  readConfig,
  requireConfig,
  writeConfig,
} from './config';
import { HelperEnclave } from './enclave';
import { CliError, EXIT } from './errors';
import {
  absolutePaths,
  type ImportRequest,
  parseApplePurpose,
  parseImportEnv,
  planText,
} from './import';
import {
  dayEndLabel,
  DEFAULT_LOCK,
  isLockMode,
  LOCK_MODES,
  type LockMode,
  type LockSettings,
  lockTimeLabel,
  parseDayEnd,
  systemTimeZone,
} from './lock';
import { defaultLabel, login, logout } from './login';
import {
  backupCommand,
  chosenView,
  genCommand,
  historyCommand,
  listView,
  providerCommand,
  revertCommand,
  rotateCommand,
  scopedEnv,
  slotsCommand,
  tagAppearance,
  totpCommand,
  VIEW_OPTIONS,
} from './more-commands';
import { paths, removeOldCache } from './paths';
import type { AgentStatus } from './protocol';
import {
  bundleDir,
  checkForUpdate,
  helperPath,
  installedBuild,
  latestBuild,
  runningBuild,
  shortSha,
  update,
  UPDATE_CHECK_TIMEOUT_MS,
} from './release';
import { remoteFetch, remoteStorage } from './remote';
import { SeenFile } from './seen';
import { cliSession, NodeHost } from './session';
import { checkSlot } from './slot-check';
import { terminalPrompter } from './tty';
import type { CredentialRef, Detail, Edit, EnvInfo, Summary, TagInfo } from './vault-ops';

/**
 * `keys`: the Keys vault from the terminal. Every command that needs the vault
 * asks the session agent; the first one unlocks (one Touch ID or password
 * prompt) and starts it. Values print only for `get` with an explicit field and
 * `env`; `run` passes them to its command as environment variables, never a
 * file. `show`, `ls`, `search` and `tags` describe without values, so an agent
 * can audit and tidy the vault without seeing a secret.
 */

export type { Context } from './command-kit';

const USAGE = `Usage: keys <command>

  show <name>            Kind, tags, fields set or empty, files, env names.
                         No values (--json)
  get <name> <field>     Print one value (--copy, --out <path>, --sha256)
  get <name> --file <f>  An attached file to stdout (--out <path>, --sha256)
  get <name> --notes     The notes, a secret (--copy, --out <path>, --sha256)
  verify <name> <field> <path>  MATCH or DIFFERENT against a local file
                         (--file <f> in place of the field)
  ls                     List credentials, no values (--ids, --json)
                         --expiring, --rotation (due), --conflicts
                         (edited in two places) or --deleted: the web's views
                         --env <e>: only that environment
  search <words>         Find by name, kind, tag (tag:x) or env, no values
                         (--env <e>: only that environment)
  env --tag <t>          Print .env lines for a tag (--env to narrow, --out)
                         env <name> for one credential; env alone for all
                         Skips names that change how programs run, such as
                         PATH, and says so; --allow-env <NAME> includes one
  run <name> -- <cmd>    Run a command with that one credential as env vars
                         run --tag <t> -- <cmd> for a tag (--env to narrow)
                         Skips the same names as env (--allow-env <NAME>)
  set <name> <field>     Save a value read from stdin (--kind for a new one)
  import <path>...       Import files, folders and .env files as the web
                         does. Prints the plan (names, never values), then
                         asks; --yes skips the question, --dry-run saves
                         nothing. --tag <t> (repeatable) for every item,
                         --env <e>, --no-folder-tags, --apple-purpose <p>
  new <name> --kind <k>  Add a credential. --from <path> fills its fields
                         from the file and attaches it, as Import does;
                         else the secret comes from stdin (--tag t, --env e).
                         An Apple .p8 needs --apple-purpose <p>; its Key ID
                         comes from an AuthKey_<id>.p8 name
  unset <name> <field>   Clear a field
  notes <name>           Save notes read from stdin (--clear removes them)
  expiry <name> <date>   Set the expiry, YYYY-MM-DD (--clear; --read reads
                         it from the credential's files or value)
  environment <name> <env>  production, staging, development or test
                         (--clear)
  attach <name> <path>   Attach a file, replacing one with the same name
                         (--as <file> to name it). 25 MB at most. An
                         AuthKey_<id>.p8 fills an Apple key's empty Key ID
  detach <name> <file>   Remove an attached file
  file-rename <name> <file> <new>  Rename an attached file
  delete <name>          Move to Recently deleted. Asks first; --yes
                         confirms (agents may, as it can be restored)
  restore <name>         Bring back a deleted credential
  rename <name> <new>    Rename a credential
  kind <name> <kind>     Change the kind, only if no field or file is lost
  env-name <name> <field> <VAR>  Set the env var a field goes in (--off
                         to never export it, --clear for the default;
                         --file <f> in place of the field)
  tag <name> <tag>...    Add tags (makes missing ones)
  untag <name> <tag>...  Remove tags
  tags                   List tags with their counts (--json)
  tag-rename <old> <new> Rename a tag
  tag-delete <tag>       Delete a tag and take it off every credential
  tag-new <tag>          Make a tag (--icon i, --colour c)
  tag-edit <tag>         Change a tag's --icon or --colour
  history <name>         Versions, newest first: when and what changed.
                         Field names only, no values (--json)
  revert <name> <version>  Make a version from keys history the newest.
                         Also keeps one of two edits made in two places
  rotate <name> <days>   Remind to rotate every 30, 60, 90, 180 or 365
                         days (--off)
  provider <name> <p>    Set the provider: stripe, or stripe/secret-key
                         when it has several (--clear)
  totp <name>            The current one-time code (--copy)
  slots                  What unlocks the vault: passkeys, Macs, the
                         recovery key. No keys (--json)
  backup --out <path>    The encrypted backup, as Settings' Export
  gen                    New password (--length n, --no-letters,
                         --no-digits, --no-symbols, --avoid-look-alikes)
                         or passphrase (--words n, --separator s,
                         --capitalize, --digit)
  accept                 Go on when keys says the server went back to an older
                         copy, for example after restoring a backup.
                         Asks first, in a terminal. Agents can't
  lock                   Lock now
  status                 Locked or unlocked, and this Mac's setup
  config                 How long an unlock lasts on this Mac
  config lock <mode>     day: unlocked until the day ends (the default).
                         manual: unlocked until keys lock, keys update
                         or a restart.
                         idle: locks after 10 minutes without use
  config day-end HH:MM   When the day ends, 24-hour (default 00:00,
                         midnight)
  login --url <url>      Set up this Mac for the Keys at <url> (--label)
  logout                 Remove this Mac's key and files. Asks first;
                         --yes confirms without asking (for scripts).
                         Agents can't log out
  update                 Install the newest build
  --version              The installed build's commit

Every command answers --help and -h with its own lines and does nothing
else. An unknown option or an extra word stops it with exit 2.

A <name> matches without case. --env narrows names shared across
environments; --id <id> (from keys ls --ids) picks one exactly, in place
of the name. --out writes a new 0600 file (--force replaces one).

Secrets only come from stdin or files, never from arguments.

Agent mode (CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, any CODEX_* or KEYS_AGENT=1
in the environment): secret values, notes and files never print. get needs
--copy, --out or --sha256; env needs --out; totp needs --copy. Non-secret
fields still print. --sha256 refuses a secret under ${MIN_HASHED_LENGTH} characters: use
verify, which prints only MATCH or DIFFERENT.
`;

/** Whether `--help` or `-h` comes before any `--` (after it, the words are `run`'s command). */
function asksForHelp(args: string[]): boolean {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).some((a) => a === '--help' || a === '-h');
}

/** Other names a command answers to, by the name its `USAGE` lines use. */
const ALIASES: Record<string, string> = { version: '--version', '-v': '--version' };

/** Every command `USAGE` lists, by the first word of its lines. */
export function usageCommands(): string[] {
  const names = USAGE.split('\n')
    .filter((line) => /^ {2}\S/.test(line))
    .map((line) => line.trim().split(/\s+/)[0] ?? '');
  return [...new Set(names)];
}

/** `command`'s lines from `USAGE`, or undefined when it has none. */
export function commandHelp(name: string): string | undefined {
  const command = ALIASES[name] ?? name;
  const lines: string[] = [];
  let taking = false;
  for (const line of USAGE.split('\n')) {
    if (/^ {2}\S/.test(line)) taking = line.trim().split(/\s+/)[0] === command;
    else if (!/^ {3,}\S/.test(line)) taking = false;
    if (taking) lines.push(line);
  }
  return lines.length > 0 ? `Usage:\n${lines.join('\n')}\n` : undefined;
}

function expiry(iso: string | undefined, now: number): string {
  if (!iso) return '';
  const day = iso.slice(0, 10);
  return Date.parse(iso) < now ? `expired ${day}` : `expires ${day}`;
}

/** Aligned columns: name, kind, tags, environment, expiry. */
function table(items: Summary[], withIds: boolean, now = Date.now()): string {
  if (items.length === 0) return '';
  const lines = items.map((s) => [
    ...(withIds ? [s.id] : []),
    s.name,
    s.kind,
    s.tags.join(', '),
    s.environment ?? '',
    expiry(s.expiresAt, now),
  ]);
  return `${columns(lines)}\n`;
}

/** `ls` (no words) and `search <words>`. */
async function list(ctx: Context, args: string[], query?: string) {
  const { values, positionals } = parse(
    args,
    {
      ids: { type: 'boolean' },
      json: { type: 'boolean' },
      env: { type: 'string' },
      ...(query === '' ? VIEW_OPTIONS : {}),
    },
    query === undefined,
  );
  // The web's environment filter: only credentials set to that environment.
  const environment = parseImportEnv(str(values.env));
  const view = chosenView(values);
  if (view !== undefined) {
    await listView(ctx, view, values.ids === true, values.json === true, environment);
    return;
  }
  const q = query ?? positionals.join(' ');
  const result = await request(ctx, { op: 'list', query: q });
  if (result.op !== 'list') return;
  const items = environment
    ? result.items.filter((s) => s.environment === environment)
    : result.items;
  if (values.json) ctx.out(`${JSON.stringify(items, null, 2)}\n`);
  else if (items.length === 0) ctx.say(emptyList(q, environment));
  else ctx.out(table(items, values.ids === true));
}

function emptyList(query: string, environment: string | undefined): string {
  if (query)
    return environment
      ? `Nothing in ${environment} matches ${query}.`
      : `Nothing matches ${query}.`;
  return environment ? `Nothing is set to ${environment}.` : 'The vault is empty.';
}

const KIB = 1024;

function size(bytes: number): string {
  if (bytes < KIB) return `${bytes} B`;
  if (bytes < KIB * KIB) return `${(bytes / KIB).toFixed(1)} KB`;
  return `${(bytes / KIB / KIB).toFixed(1)} MB`;
}

/**
 * An env var as `show` prints it: `NAME (own)`, `NAME (default)`,
 * `NAME (own, not exported)`, or `off (own)` for an export turned off.
 */
function envText(env: EnvInfo | undefined): string {
  if (!env) return '';
  if (env.off) return `off (${env.source})`;
  return `${env.name} (${env.source}${env.exported ? '' : ', not exported'})`;
}

/** `keys show` as text. Never a value: field values aren't in `Detail` at all. */
function detailText(d: Detail, now = Date.now()): string {
  const about = [
    ['id', d.id],
    ['kind', `${d.kind} (${d.kindId})`],
    ['tags', d.tags.join(', ') || 'none'],
    ['environment', d.environment ?? 'none'],
    ['expiry', expiry(d.expiresAt, now) || 'none'],
    ...(d.provider ? [['provider', d.provider]] : []),
    ...(d.providerUrl ? [['rotate at', d.providerUrl]] : []),
    ['notes', d.notesLength > 0 ? `${d.notesLength} characters` : 'none'],
  ];
  const fields = d.fields.map((f) => [
    f.key,
    f.label,
    f.set ? 'set' : 'empty',
    f.secret ? 'secret' : '',
    envText(f.env),
  ]);
  const files = d.files.map((f) => [f.name, size(f.size), f.type ?? '', envText(f.env)]);
  return [
    d.name,
    columns(about, '  '),
    'Fields',
    fields.length > 0 ? columns(fields, '  ') : '  none',
    'Files',
    files.length > 0 ? columns(files, '  ') : '  none',
    ...(d.envWarnings.length > 0 ? ['Env warnings', ...d.envWarnings.map((w) => `  ${w}`)] : []),
    '',
  ].join('\n');
}

async function show(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, { ...REF_OPTIONS, json: { type: 'boolean' } });
  const target = credentialRef(values, positionals);
  if (!target || target.rest.length > 0) throw new CliError('Usage: keys show <name>', EXIT.usage);
  const result = await request(ctx, { op: 'show', ref: target.ref });
  if (result.op !== 'show') return;
  ctx.out(values.json ? `${JSON.stringify(result.detail, null, 2)}\n` : detailText(result.detail));
}

/** Where `get` sends a value: at most one of these, else stdout. */
interface Destination {
  copy: boolean;
  out?: string;
  sha256: boolean;
  force: boolean;
}

function destination(values: Record<string, unknown>): Destination {
  const d: Destination = {
    copy: values.copy === true,
    ...(str(values.out) === undefined ? {} : { out: str(values.out) }),
    sha256: values.sha256 === true,
    force: values.force === true,
  };
  if ([d.copy, d.out !== undefined, d.sha256].filter(Boolean).length > 1) {
    throw new CliError('Pick one of --copy, --out and --sha256.', EXIT.usage);
  }
  return d;
}

async function get(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, {
    ...REF_OPTIONS,
    copy: { type: 'boolean' },
    file: { type: 'string' },
    out: { type: 'string' },
    sha256: { type: 'boolean' },
    force: { type: 'boolean' },
    notes: { type: 'boolean' },
  });
  const target = credentialRef(values, positionals);
  const [field, ...extra] = target?.rest ?? [];
  if (!target || extra.length > 0) {
    throw new CliError('Usage: keys get <name> <field>', EXIT.usage);
  }
  const to = destination(values);
  const file = str(values.file);
  if (values.notes === true) {
    if (field !== undefined || file !== undefined) {
      throw new CliError('--notes takes no field and no --file.', EXIT.usage);
    }
    await getValueTo(ctx, { op: 'get', ref: target.ref, notes: true }, to);
    return;
  }
  if (file !== undefined) {
    if (field !== undefined || to.copy) {
      throw new CliError('--file takes no field and no --copy.', EXIT.usage);
    }
    await getFile(ctx, target.ref, file, to);
    return;
  }
  if (field === undefined) {
    // Printing a value always takes an explicit field: say which ones there are instead.
    const shown = await request(ctx, { op: 'show', ref: target.ref });
    if (shown.op === 'show') ctx.warn(detailText(shown.detail).trimEnd());
    throw new CliError(`Say which field: keys get ${refName(target.ref)} <field>.`, EXIT.usage);
  }
  await getValueTo(ctx, { op: 'get', ref: target.ref, field }, to);
}

/** Agent mode's answer to `--sha256` on a value under `MIN_HASHED_LENGTH`. */
const SHORT_HASH_REFUSAL =
  'Agents can’t print the hash of a short value, since it could be guessed.';

/** A credential as typed after `keys verify`. */
function verifyRef(ref: CredentialRef): string {
  const env = ref.env === undefined ? '' : ` --env ${ref.env}`;
  return `${ref.id === undefined ? `"${ref.name ?? ''}"` : `--id ${ref.id}`}${env}`;
}

/** One value (a field or the notes) to the clipboard, a hash, a file or stdout. */
async function getValueTo(
  ctx: Context,
  wanted: { op: 'get'; ref: CredentialRef; field?: string; notes?: true },
  to: Destination,
) {
  if (to.copy) {
    const result = await request(ctx, { ...wanted, op: 'copy' });
    if (result.op === 'copy') {
      ctx.say(`Copied ${result.field}. Clears in ${result.clearAfterSeconds} s.`);
    }
    return;
  }
  const result = await request(ctx, wanted);
  if (result.op !== 'get') return;
  if (to.sha256) {
    if (ctx.agentMode && result.secret && tooShortToHash(result.value)) {
      throw new CliError(
        wanted.notes
          ? `${SHORT_HASH_REFUSAL} Compare a copy made with --out <path>.`
          : `${SHORT_HASH_REFUSAL} Compare it with a file: keys verify ${verifyRef(wanted.ref)} ${result.field} <path>.`,
        EXIT.usage,
      );
    }
    ctx.out(`${sha256Hex(result.value)}\n`);
  } else if (to.out !== undefined) {
    await writeOut(to.out, result.value, to.force);
    ctx.say(`Wrote ${result.field} to ${to.out}.`);
  } else if (ctx.agentMode && result.secret) throw new CliError(AGENT_REFUSAL, EXIT.usage);
  else ctx.out(`${result.value}\n`);
}

/**
 * An attached file: its raw bytes to stdout, its hash, or a 0600 file at
 * `to.out`. Stdout is refused in agent mode, and on a terminal unless `force`,
 * before anything is decrypted.
 */
async function getFile(ctx: Context, ref: CredentialRef, file: string, to: Destination) {
  if (!to.sha256 && to.out === undefined) {
    if (ctx.agentMode) throw new CliError(AGENT_REFUSAL, EXIT.usage);
    if (ctx.stdoutIsTTY() && !to.force) {
      throw new CliError(
        'Not writing a file to the terminal. Pipe it, use --out <path>, or add --force.',
        EXIT.usage,
      );
    }
  }
  const result = await request(ctx, { op: 'file', ref, file });
  if (result.op !== 'file') return;
  const bytes = new Uint8Array(Buffer.from(result.base64, 'base64'));
  if (to.sha256) {
    if (ctx.agentMode && tooShortToHash(bytes)) {
      throw new CliError(
        `${SHORT_HASH_REFUSAL} Compare it with a file: keys verify ${verifyRef(ref)} --file "${result.name}" <path>.`,
        EXIT.usage,
      );
    }
    ctx.out(`${sha256Hex(bytes)}\n`);
  } else if (to.out === undefined) ctx.outBytes(bytes);
  else {
    await writeOut(to.out, bytes, to.force);
    ctx.say(`Wrote ${result.name} to ${to.out}.`);
  }
}

/**
 * Compares a stored value or file with a local file by SHA-256 and prints only
 * MATCH or DIFFERENT. Text is compared trimmed (`sha256Hex`). Exit 1 when different.
 */
async function verify(ctx: Context, args: string[]): Promise<number> {
  const { values, positionals } = parse(args, { ...REF_OPTIONS, file: { type: 'string' } });
  const target = credentialRef(values, positionals);
  const file = str(values.file);
  const rest = target?.rest ?? [];
  const [fieldOrPath, maybePath, ...extra] = rest;
  const field = file === undefined ? fieldOrPath : undefined;
  const path = file === undefined ? maybePath : fieldOrPath;
  if (!target || !path || extra.length > 0 || (file !== undefined && maybePath !== undefined)) {
    throw new CliError(
      'Usage: keys verify <name> <field> <path>, or keys verify <name> --file <f> <path>',
      EXIT.usage,
    );
  }
  let local: Uint8Array;
  try {
    local = new Uint8Array(await readFile(path));
  } catch {
    throw new CliError(`Can’t read ${path}.`, EXIT.notFound);
  }
  let same: boolean;
  if (file === undefined) {
    const result = await request(ctx, { op: 'get', ref: target.ref, field });
    if (result.op !== 'get') return EXIT.failed;
    same = sha256Hex(result.value) === sha256Hex(new TextDecoder().decode(local));
  } else {
    const result = await request(ctx, { op: 'file', ref: target.ref, file });
    if (result.op !== 'file') return EXIT.failed;
    same = sha256Hex(Buffer.from(result.base64, 'base64')) === sha256Hex(local);
  }
  ctx.out(same ? 'MATCH\n' : 'DIFFERENT\n');
  return same ? EXIT.ok : EXIT.failed;
}

async function tags(ctx: Context, args: string[]) {
  const { values } = parse(args, { json: { type: 'boolean' } }, false);
  const result = await request(ctx, { op: 'tags' });
  if (result.op !== 'tags') return;
  if (values.json) ctx.out(`${JSON.stringify(result.tags, null, 2)}\n`);
  else if (result.tags.length === 0) ctx.say('No tags yet.');
  else ctx.out(`${columns(result.tags.map(tagLine))}\n`);
}

function tagLine(t: TagInfo): string[] {
  return [t.name, t.icon, t.colour, t.count === 1 ? '1 credential' : `${t.count} credentials`];
}

async function edit(ctx: Context, change: Edit) {
  const result = await request(ctx, { op: 'edit', edit: change });
  if (result.op === 'edit') ctx.say(result.message);
}

/** `tag`, `untag`, `rename` and `kind`: a credential, then words. */
async function editCredential(ctx: Context, command: string, args: string[]) {
  const { values, positionals } = parse(args, REF_OPTIONS);
  const target = credentialRef(values, positionals);
  const rest = target?.rest ?? [];
  const usage = {
    tag: 'keys tag <name> <tag>...',
    untag: 'keys untag <name> <tag>...',
    rename: 'keys rename <name> <new name>',
    kind: 'keys kind <name> <kind>',
  }[command];
  const one = command === 'rename' || command === 'kind';
  if (!target || rest.length === 0 || (one && rest.length > 1)) {
    throw new CliError(`Usage: ${usage ?? command}`, EXIT.usage);
  }
  const { ref } = target;
  const first = rest[0] ?? '';
  if (command === 'tag') await edit(ctx, { type: 'tag', ref, tags: rest });
  else if (command === 'untag') await edit(ctx, { type: 'untag', ref, tags: rest });
  else if (command === 'rename') await edit(ctx, { type: 'rename', ref, to: first });
  else await edit(ctx, { type: 'kind', ref, kind: first });
}

/**
 * `keys env-name <name> <field> <VAR>`, `--off` or `--clear` in place of the
 * var, and `--file <f>` in place of the field.
 */
async function envName(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, {
    ...REF_OPTIONS,
    clear: { type: 'boolean' },
    off: { type: 'boolean' },
    file: { type: 'string' },
  });
  const target = credentialRef(values, positionals);
  const file = str(values.file);
  const rest = target?.rest ?? [];
  const noVar = Boolean(values.clear) || Boolean(values.off);
  const words = (file === undefined ? 1 : 0) + (noVar ? 0 : 1);
  const typed = noVar ? undefined : rest.at(-1);
  if (!target || rest.length !== words || (values.clear && values.off) || typed === '') {
    throw new CliError(
      'Usage: keys env-name <name> <field> <VAR>, --off or --clear in place of <VAR>, --file <f> in place of <field>',
      EXIT.usage,
    );
  }
  const [first = ''] = rest;
  const name = values.off ? ENV_OFF : typed;
  await edit(ctx, {
    type: 'env-name',
    ref: target.ref,
    target: file === undefined ? { field: first } : { file },
    ...(name === undefined ? {} : { name }),
  });
}

async function editTag(ctx: Context, command: 'tag-rename' | 'tag-delete', args: string[]) {
  const { positionals } = parse(args, {});
  const [tag, to, ...extra] = positionals;
  if (command === 'tag-rename') {
    if (!tag || to === undefined || extra.length > 0) {
      throw new CliError('Usage: keys tag-rename <tag> <new name>', EXIT.usage);
    }
    await edit(ctx, { type: 'tag-rename', tag, to });
    return;
  }
  if (!tag || to !== undefined) throw new CliError('Usage: keys tag-delete <tag>', EXIT.usage);
  await edit(ctx, { type: 'tag-delete', tag });
}

async function envFor(ctx: Context, values: Record<string, unknown>, allow: string[]) {
  const tag = str(values.tag);
  if (!tag) throw new CliError('Say which tag: --tag <name>.', EXIT.usage);
  const result = await request(ctx, { op: 'env', tag, env: str(values.env), allow });
  if (result.op !== 'env') throw new CliError('Unexpected answer from the agent.');
  for (const warning of result.warnings) ctx.warn(warning);
  if (result.count === 0)
    ctx.warn(`Nothing is tagged ${tag}${values.env ? ` in ${str(values.env)}` : ''}.`);
  return result.entries;
}

/** Risky names `env` and `run` include only when asked (`src/core/risky-env.ts`). */
const ALLOW_ENV = { 'allow-env': { type: 'string', multiple: true } } as const;

function allowedEnv(names: string[] | undefined): string[] {
  for (const name of names ?? []) {
    if (!isValidEnvName(name)) {
      throw new CliError(
        `--allow-env takes one variable name; repeat it for more. ${name || 'An empty one'} isn’t a name.`,
        EXIT.usage,
      );
    }
  }
  return names ?? [];
}

/** `keys env --tag t`, `keys env <name>` for one credential, or `keys env` for every one. */
async function envCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, {
    ...REF_OPTIONS,
    ...ALLOW_ENV,
    tag: { type: 'string' },
    out: { type: 'string' },
    force: { type: 'boolean' },
  });
  const allow = allowedEnv(values['allow-env']);
  const named = credentialRef(values, positionals);
  if ((named?.rest.length ?? 0) > 0) throw new ArgsError('word', named?.rest.join(' ') ?? '');
  if (named && values.tag !== undefined) {
    throw new CliError('Use a name or --tag, not both.', EXIT.usage);
  }
  const out = str(values.out);
  if (out === undefined && ctx.agentMode) {
    throw new CliError('Agents can’t print values. Use --out <path>.', EXIT.usage);
  }
  const entries =
    values.tag === undefined
      ? await scopedEnv(ctx, named?.ref, named ? undefined : str(values.env), allow)
      : await envFor(ctx, values, allow);
  const text = toDotenv(entries);
  if (out === undefined) {
    ctx.out(text);
    return;
  }
  await writeOut(out, text, values.force === true);
  ctx.say(`Wrote ${out}.`);
}

async function run(ctx: Context, args: string[]): Promise<number> {
  // Everything after `--` is the command's own, never parsed here.
  const split = args.indexOf('--');
  const { values, positionals } = parse(split < 0 ? args : args.slice(0, split), {
    ...REF_OPTIONS,
    ...ALLOW_ENV,
    tag: { type: 'string' },
  });
  const allow = allowedEnv(values['allow-env']);
  if (split < 0 || split === args.length - 1) {
    throw new CliError(
      'Usage: keys run <name> [--env e] -- <command>, or keys run --tag <t> [--env e] -- <command>',
      EXIT.usage,
    );
  }
  const named = credentialRef(values, positionals);
  if (values.tag !== undefined && positionals.length > 0 && values.id === undefined) {
    throw new ArgsError('word', positionals.join(' '));
  }
  if (named && values.tag !== undefined) {
    throw new CliError('Use a name or --tag, not both.', EXIT.usage);
  }
  if (named && named.rest.length > 0) throw new ArgsError('word', named.rest.join(' '));
  const entries = named
    ? await scopedEnv(ctx, named.ref, undefined, allow)
    : await envFor(ctx, values, allow);
  return ctx.exec(args.slice(split + 1), Object.fromEntries(entries.map((e) => [e.key, e.value])));
}

async function set(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, {
    kind: { type: 'string' },
    env: { type: 'string' },
  });
  const [name, field, ...extra] = positionals;
  if (!name || !field || extra.length > 0) {
    throw new CliError('Usage: echo -n value | keys set <name> <field>', EXIT.usage);
  }
  const value =
    (await ctx.readStdin()) ?? (await ctx.prompter.ask(`${name} ${field}: `, { hidden: true }));
  const result = await request(ctx, {
    op: 'set',
    name,
    field,
    value,
    kind: str(values.kind),
    env: str(values.env),
  });
  if (result.op === 'set') {
    ctx.say(
      result.created ? `Added ${name} with ${result.field}.` : `Saved ${name} ${result.field}.`,
    );
  }
}

/**
 * `keys import <path>...`: prints the plan, then asks in a terminal. Without one, or in
 * agent mode, it needs `--yes` (or `--dry-run`), checked before anything is read.
 */
async function importCommand(ctx: Context, args: string[]): Promise<number> {
  const { values, positionals } = parse(args, {
    tag: { type: 'string', multiple: true },
    env: { type: 'string' },
    'no-folder-tags': { type: 'boolean' },
    'apple-purpose': { type: 'string' },
    'dry-run': { type: 'boolean' },
    yes: { type: 'boolean' },
  });
  if (positionals.length === 0) {
    throw new CliError('Usage: keys import <path>... [--tag t] [--dry-run] [--yes]', EXIT.usage);
  }
  const dryRun = values['dry-run'] === true;
  const yes = values.yes === true;
  if (dryRun && yes) throw new CliError('Pick one of --dry-run and --yes.', EXIT.usage);
  const env = str(values.env);
  const applePurpose = str(values['apple-purpose']);
  parseImportEnv(env);
  parseApplePurpose(applePurpose);
  const tagNames = (values.tag ?? []).map((t) => t.trim());
  if (tagNames.some((t) => t === '')) throw new CliError('--tag takes a tag name.', EXIT.usage);
  const asks = !dryRun && !yes;
  if (asks && (ctx.agentMode || !ctx.interactive())) {
    throw new CliError(
      'keys import saves to your vault. Add --yes to import, or --dry-run to see the plan.',
      EXIT.usage,
    );
  }
  const base: ImportRequest = {
    paths: await absolutePaths(positionals),
    tags: tagNames,
    ...(env === undefined ? {} : { env }),
    folderTags: values['no-folder-tags'] !== true,
    ...(applePurpose === undefined ? {} : { applePurpose }),
    dryRun: dryRun || asks,
  };
  const plan = await request(ctx, { op: 'import', ...base });
  if (plan.op !== 'import') throw new CliError('Unexpected answer from the agent.');
  ctx.out(planText(plan));
  const count = plan.items.filter((i) => i.status === 'import').length;
  if (dryRun) return EXIT.ok;
  if (count === 0) {
    ctx.say('Nothing to import.');
    return EXIT.ok;
  }
  let result = plan;
  if (asks) {
    const credentials = count === 1 ? '1 credential' : `${count} credentials`;
    const answer = await ctx.prompter.ask(`Import ${credentials}? [y/N] `);
    if (!['y', 'yes'].includes(answer.trim().toLowerCase())) {
      ctx.say('Imported nothing.');
      return EXIT.locked;
    }
    const saved = await request(ctx, { op: 'import', ...base, dryRun: false });
    if (saved.op !== 'import') throw new CliError('Unexpected answer from the agent.');
    result = saved;
  }
  const made = result.newTags.length;
  ctx.say(
    `Imported ${result.imported === 1 ? '1 credential' : `${result.imported} credentials`}.${
      made > 0 ? ` ${made === 1 ? '1 new tag' : `${made} new tags`}.` : ''
    }`,
  );
  return EXIT.ok;
}

/** A credential and exactly `count` words after it, else a usage error. */
function refAnd(
  values: { env?: unknown; id?: unknown },
  positionals: string[],
  count: number,
  usage: string,
): { ref: CredentialRef; words: string[] } {
  const target = credentialRef(values, positionals);
  if (!target || target.rest.length !== count || target.rest.some((w) => w === '')) {
    throw new CliError(`Usage: ${usage}`, EXIT.usage);
  }
  return { ref: target.ref, words: target.rest };
}

/** `YYYY-MM-DD` as the web's date input saves it: midnight UTC that day. */
function parseDay(typed: string): string {
  const iso = `${typed}T00:00:00.000Z`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(typed) || Number.isNaN(Date.parse(iso))) {
    throw new CliError(`${typed} isn’t a date. Example: keys expiry <name> 2027-11-18`, EXIT.usage);
  }
  const date = new Date(iso).toISOString();
  if (date.slice(0, 10) !== typed) {
    throw new CliError(`${typed} isn’t a date. Example: keys expiry <name> 2027-11-18`, EXIT.usage);
  }
  return date;
}

async function expiryCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, {
    ...REF_OPTIONS,
    clear: { type: 'boolean' },
    read: { type: 'boolean' },
  });
  const flags = [values.clear, values.read].filter(Boolean).length;
  const usage = 'keys expiry <name> <YYYY-MM-DD>, or --clear or --read in place of the date';
  if (flags > 1) throw new CliError(`Usage: ${usage}`, EXIT.usage);
  const { ref, words } = refAnd(values, positionals, flags === 1 ? 0 : 1, usage);
  if (values.read) {
    const result = await request(ctx, { op: 'expiry-read', ref });
    if (result.op === 'edit') ctx.say(result.message);
    return;
  }
  const [typed] = words;
  await edit(
    ctx,
    typed === undefined
      ? { type: 'expiry', ref, source: 'manual' }
      : { type: 'expiry', ref, date: parseDay(typed), source: 'manual' },
  );
}

/** An absolute path to a readable local file within Keys' size limit, checked before unlocking. */
async function localFile(path: string): Promise<string> {
  const full = resolvePath(path);
  let bytes: number;
  try {
    const info = await stat(full);
    if (!info.isFile()) throw new Error('not a file');
    bytes = info.size;
  } catch {
    throw new CliError(`Can’t read ${path}.`, EXIT.notFound);
  }
  if (bytes > MAX_OBJECT_BYTES) {
    throw new CliError(`Keys keeps files up to ${MAX_OBJECT_BYTES / KIB / KIB} MB.`, EXIT.usage);
  }
  return full;
}

async function say(ctx: Context, wanted: Parameters<typeof request>[1]) {
  const result = await request(ctx, wanted);
  if (result.op === 'edit') ctx.say(result.message);
}

async function attach(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, { ...REF_OPTIONS, as: { type: 'string' } });
  const { ref, words } = refAnd(values, positionals, 1, 'keys attach <name> <path> [--as <file>]');
  const path = await localFile(words[0] ?? '');
  await say(ctx, { op: 'attach', ref, path, name: str(values.as) ?? basename(path) });
}

async function detach(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, REF_OPTIONS);
  const { ref, words } = refAnd(values, positionals, 1, 'keys detach <name> <file>');
  await say(ctx, { op: 'detach', ref, file: words[0] ?? '' });
}

async function fileRenameCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, REF_OPTIONS);
  const { ref, words } = refAnd(
    values,
    positionals,
    2,
    'keys file-rename <name> <file> <new name>',
  );
  const [file = '', to = ''] = words;
  await edit(ctx, { type: 'file-rename', ref, file, to });
}

async function unset(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, REF_OPTIONS);
  const { ref, words } = refAnd(values, positionals, 1, 'keys unset <name> <field>');
  await edit(ctx, { type: 'unset', ref, field: words[0] ?? '' });
}

async function notesCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, { ...REF_OPTIONS, clear: { type: 'boolean' } });
  const { ref } = refAnd(values, positionals, 0, 'echo notes | keys notes <name>, or --clear');
  if (values.clear) {
    await edit(ctx, { type: 'notes', ref, notes: '' });
    return;
  }
  const typed = await ctx.readStdin();
  if (typed === undefined) throw new CliError('Pipe the notes in on stdin.', EXIT.usage);
  const notes = typed.replace(/\r?\n$/, '');
  if (!notes.trim()) {
    throw new CliError('The notes are empty. Use --clear to remove them.', EXIT.usage);
  }
  await edit(ctx, { type: 'notes', ref, notes });
}

async function environmentCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, {
    id: { type: 'string' },
    clear: { type: 'boolean' },
  });
  const usage = 'keys environment <name> <env>, or --clear in place of <env>';
  const { ref, words } = refAnd(values, positionals, values.clear ? 0 : 1, usage);
  const [environment] = words;
  await edit(ctx, { type: 'environment', ref, ...(environment ? { environment } : {}) });
}

async function newCommand(ctx: Context, args: string[]) {
  const { values, positionals } = parse(
    args,
    {
      kind: { type: 'string' },
      from: { type: 'string' },
      tag: { type: 'string', multiple: true },
      env: { type: 'string' },
      'apple-purpose': { type: 'string' },
    },
    true,
  );
  const [name, ...extra] = positionals;
  if (extra.length > 0) throw new ArgsError('word', extra.join(' '));
  const kind = str(values.kind);
  if (!name?.trim() || kind === undefined) {
    throw new CliError(
      'Usage: keys new <name> --kind <kind> [--from <path> [--apple-purpose p]] [--tag t]... [--env e]',
      EXIT.usage,
    );
  }
  const fromPath = str(values.from);
  const applePurpose = str(values['apple-purpose']);
  parseApplePurpose(applePurpose);
  if (applePurpose !== undefined && fromPath === undefined) {
    throw new CliError('--apple-purpose goes with --from <path>.', EXIT.usage);
  }
  const from = fromPath === undefined ? undefined : await localFile(fromPath);
  const value = from === undefined ? await ctx.readStdin() : undefined;
  await say(ctx, {
    op: 'new',
    name,
    kind,
    tags: values.tag ?? [],
    ...(from === undefined ? {} : { from }),
    ...(value === undefined ? {} : { value }),
    ...(str(values.env) === undefined ? {} : { env: str(values.env) }),
    ...(applePurpose === undefined ? {} : { applePurpose }),
  });
}

/**
 * Moves a credential to Recently deleted. Asks in a terminal; otherwise needs
 * `--yes`. Agents may delete with `--yes`, since a deletion can be restored.
 */
async function deleteCommand(ctx: Context, args: string[]): Promise<number> {
  const { values, positionals } = parse(args, { ...REF_OPTIONS, yes: { type: 'boolean' } });
  const { ref } = refAnd(values, positionals, 0, 'keys delete <name> [--yes]');
  if (values.yes !== true) {
    if (ctx.agentMode || !ctx.interactive()) {
      throw new CliError(
        `keys delete moves ${refName(ref)} to Recently deleted. Add --yes to confirm.`,
        EXIT.usage,
      );
    }
    const answer = await ctx.prompter.ask(
      `Delete ${refName(ref)}? It moves to Recently deleted. [y/N] `,
    );
    if (!['y', 'yes'].includes(answer.trim().toLowerCase())) {
      ctx.say('Kept it.');
      return EXIT.locked;
    }
  }
  await edit(ctx, { type: 'delete', ref });
  return EXIT.ok;
}

async function restore(ctx: Context, args: string[]) {
  const { values, positionals } = parse(args, REF_OPTIONS);
  const { ref } = refAnd(values, positionals, 0, 'keys restore <name>');
  await edit(ctx, { type: 'restore', ref });
}

async function status(ctx: Context, args: string[]) {
  parse(args, {}, false);
  const config = await readConfig(ctx.paths);
  if (!config) {
    ctx.say('Not set up on this Mac. Run keys login.');
    return EXIT.setup;
  }
  const where = `This Mac is ${config.label}, on ${config.url}.`;
  const response = await ask(ctx.paths.socket, { op: 'status' });
  if (!response?.ok || response.result.op !== 'status') {
    ctx.say(`Locked. ${where}`);
    return EXIT.ok;
  }
  const s = response.result.status;
  const until = describeUnlock(ctx, s);
  const saved = s.savedAt ? `, saved ${s.savedAt.slice(0, 10)}` : '';
  ctx.say(`${until} Vault version ${s.version ?? '?'}${saved}. ${where}`);
  if (s.syncError) ctx.warn(s.syncError);
  return EXIT.ok;
}

const MINUTE_MS = 60_000;
const CONFIG_USAGE = `Use keys config lock ${LOCK_MODES.join('|')}, or keys config day-end ${DEFAULT_LOCK.dayEnd}.`;

/** How long the running agent stays unlocked, for `keys status`. */
function describeUnlock(ctx: Context, s: AgentStatus): string {
  if (s.locksAt !== undefined) {
    return `Unlocked until ${lockTimeLabel(s.locksAt, ctx.now(), ctx.timeZone())}.`;
  }
  if (s.locksInMs !== undefined) {
    return `Unlocked. Locks in ${Math.max(1, Math.ceil(s.locksInMs / MINUTE_MS))} min.`;
  }
  return 'Unlocked until you run keys lock.';
}

/** What a lock mode does, as one sentence. */
const MODE_TEXT: Record<LockMode, (dayEnd: string) => string> = {
  day: (dayEnd) => `Stays unlocked until the day ends at ${dayEndLabel(dayEnd)}.`,
  manual: () => 'Stays unlocked until you run keys lock, update Keys or restart this Mac.',
  idle: () => 'Locks after 10 minutes without use.',
};

function describeMode({ mode, dayEnd }: LockSettings): string {
  return MODE_TEXT[mode](dayEnd);
}

function describeLock(settings: LockSettings): string {
  const unused =
    settings.mode === 'day'
      ? ''
      : `Day ends at ${dayEndLabel(settings.dayEnd)} (used in day mode).\n`;
  return `Lock: ${settings.mode}. ${describeMode(settings)}\n${unused}`;
}

/** `keys config`: shows or changes this Mac's lock settings. A change locks a running agent. */
async function configCommand(ctx: Context, args: string[]) {
  const [setting, value, ...extra] = parse(args, {}).positionals;
  const config = await requireConfig(ctx.paths);
  if (setting === undefined) {
    ctx.out(describeLock(lockSettings(config)));
    return;
  }
  if (extra.length > 0) throw new ArgsError('word', extra.join(' '));
  let next: LockSettings;
  if (setting === 'lock') {
    if (!isLockMode(value)) {
      throw new CliError(
        'keys config lock takes day, manual or idle. Example: keys config lock manual',
        EXIT.usage,
      );
    }
    next = { ...lockSettings(config), mode: value };
  } else if (setting === 'day-end') {
    const dayEnd = value === undefined ? undefined : parseDayEnd(value);
    if (!dayEnd) {
      throw new CliError(
        `keys config day-end takes a 24-hour time. Example: keys config day-end ${DEFAULT_LOCK.dayEnd}`,
        EXIT.usage,
      );
    }
    next = { ...lockSettings(config), dayEnd };
  } else {
    throw new CliError(`Unknown setting ${setting}. ${CONFIG_USAGE}`, EXIT.usage);
  }
  const current = lockSettings(config);
  if (next.mode !== current.mode || next.dayEnd !== current.dayEnd) {
    // Only the setting that was given is saved, so the other keeps following its default.
    await writeConfig(ctx.paths, {
      ...config,
      ...(setting === 'lock' ? { lock: next.mode } : { dayEnd: next.dayEnd }),
    });
    if (await lockAgent(ctx.paths.socket)) ctx.say('Locked so the new setting applies.');
  }
  ctx.out(describeLock(next));
}

async function lock(ctx: Context, args: string[]) {
  parse(args, {}, false);
  const response = await ask(ctx.paths.socket, { op: 'lock' });
  ctx.say(response ? 'Locked.' : 'Already locked.');
}

/** Run by `install.sh` after it replaced the build: an agent still running is the old one. */
async function afterUpdate(ctx: Context, args: string[]) {
  parse(args, {}, false);
  if (await lockAgent(ctx.paths.socket)) ctx.say('Locked, so the new build unlocks next time.');
  await removeOldCache(ctx.paths);
  await excludeAccessFromBackups(ctx.paths);
}

/** A Keys URL for usage examples. */
const EXAMPLE_URL = 'https://keys.example.com';

async function loginCommand(ctx: Context, args: string[]) {
  const { values } = parse(args, { url: { type: 'string' }, label: { type: 'string' } }, false);
  const url = str(values.url);
  if (url === undefined) {
    throw new CliError(
      `keys login needs your Keys URL. Example: keys login --url ${EXAMPLE_URL}`,
      EXIT.usage,
    );
  }
  if (!URL.canParse(url)) throw new CliError(`${url} isn’t a URL.`, EXIT.usage);
  if (!isAllowedUrl(url)) {
    throw new CliError(
      `keys login needs an https:// URL (http:// only for localhost). Example: keys login --url ${EXAMPLE_URL}`,
      EXIT.usage,
    );
  }
  const label = str(values.label)?.trim() || defaultLabel();
  await login(ctx, url, label);
  const settings = lockSettings(await requireConfig(ctx.paths));
  ctx.say(`Set up. This Mac shows as ${label} in Settings. ${describeMode(settings)}`);
}

/**
 * Asks before removing this Mac's setup; without a terminal it needs `--yes`
 * instead. Agent mode always refuses: only a person logs out.
 */
async function logoutCommand(ctx: Context, args: string[]): Promise<number> {
  const { values } = parse(args, { yes: { type: 'boolean' } }, false);
  if (ctx.agentMode) {
    throw new CliError('Agents can’t log out. Run keys logout yourself in a terminal.', EXIT.usage);
  }
  if (values.yes !== true) {
    if (!ctx.interactive()) {
      throw new CliError('keys logout removes this Mac’s setup. Add --yes to confirm.', EXIT.usage);
    }
    const answer = await ctx.prompter.ask('Remove this Mac’s Keys setup? [y/N] ');
    if (!['y', 'yes'].includes(answer.trim().toLowerCase())) {
      ctx.say('Kept this Mac’s setup.');
      return EXIT.locked;
    }
  }
  const label = await logout(ctx);
  if (label === undefined) {
    ctx.say('Removed this Mac’s Keys files.');
    return EXIT.ok;
  }
  ctx.say(
    `Removed this Mac’s key and files. Also remove ${label} in Keys Settings, under Unlocking.`,
  );
  return EXIT.ok;
}

async function version(ctx: Context, args: string[]) {
  parse(args, {}, false);
  const build = await installedBuild(ctx.bundleDir);
  ctx.out(
    build
      ? `keys ${shortSha(build.commit)} (built ${build.builtAt.slice(0, 10)})\n`
      : 'keys (repo build)\n',
  );
}

/** Runs one command; returns the exit code. Errors print their message only. */
export async function main(argv: string[], ctx: Context): Promise<number> {
  const [command, ...args] = argv;
  // Help never runs the command: `keys logout --help` must not log out.
  const help = command !== undefined && asksForHelp(args) ? commandHelp(command) : undefined;
  if (help !== undefined) {
    ctx.out(help);
    return EXIT.ok;
  }
  try {
    switch (command) {
      case 'show':
        await show(ctx, args);
        return EXIT.ok;
      case 'get':
        await get(ctx, args);
        return EXIT.ok;
      case 'verify':
        return await verify(ctx, args);
      case 'tags':
        await tags(ctx, args);
        return EXIT.ok;
      case 'tag':
      case 'untag':
      case 'rename':
      case 'kind':
        await editCredential(ctx, command, args);
        return EXIT.ok;
      case 'env-name':
        await envName(ctx, args);
        return EXIT.ok;
      case 'tag-rename':
      case 'tag-delete':
        await editTag(ctx, command, args);
        return EXIT.ok;
      case 'ls':
        await list(ctx, args, '');
        return EXIT.ok;
      case 'search':
        await list(ctx, args);
        return EXIT.ok;
      case 'env':
        await envCommand(ctx, args);
        return EXIT.ok;
      case 'run':
        return await run(ctx, args);
      case 'set':
        await set(ctx, args);
        return EXIT.ok;
      case 'import':
        return await importCommand(ctx, args);
      case 'new':
        await newCommand(ctx, args);
        return EXIT.ok;
      case 'unset':
        await unset(ctx, args);
        return EXIT.ok;
      case 'notes':
        await notesCommand(ctx, args);
        return EXIT.ok;
      case 'expiry':
        await expiryCommand(ctx, args);
        return EXIT.ok;
      case 'environment':
        await environmentCommand(ctx, args);
        return EXIT.ok;
      case 'attach':
        await attach(ctx, args);
        return EXIT.ok;
      case 'detach':
        await detach(ctx, args);
        return EXIT.ok;
      case 'file-rename':
        await fileRenameCommand(ctx, args);
        return EXIT.ok;
      case 'delete':
        return await deleteCommand(ctx, args);
      case 'restore':
        await restore(ctx, args);
        return EXIT.ok;
      case 'gen':
        genCommand(ctx, args);
        return EXIT.ok;
      case 'tag-new':
      case 'tag-edit':
        await tagAppearance(ctx, command, args);
        return EXIT.ok;
      case 'history':
        await historyCommand(ctx, args);
        return EXIT.ok;
      case 'revert':
        await revertCommand(ctx, args);
        return EXIT.ok;
      case 'rotate':
        await rotateCommand(ctx, args);
        return EXIT.ok;
      case 'provider':
        await providerCommand(ctx, args);
        return EXIT.ok;
      case 'totp':
        await totpCommand(ctx, args);
        return EXIT.ok;
      case 'slots':
        await slotsCommand(ctx, args);
        return EXIT.ok;
      case 'backup':
        await backupCommand(ctx, args);
        return EXIT.ok;
      case 'accept':
        return await acceptCommand(ctx, args);
      case 'lock':
        await lock(ctx, args);
        return EXIT.ok;
      case 'status':
        return await status(ctx, args);
      case 'config':
        await configCommand(ctx, args);
        return EXIT.ok;
      case 'login':
        await loginCommand(ctx, args);
        return EXIT.ok;
      case 'logout':
        return await logoutCommand(ctx, args);
      case AFTER_UPDATE_ARG:
        await afterUpdate(ctx, args);
        return EXIT.ok;
      case 'update':
        parse(args, {}, false);
        return await update(ctx.bundleDir, await installedBuild(ctx.bundleDir));
      case 'version':
      case '--version':
      case '-v':
        await version(ctx, args);
        return EXIT.ok;
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        ctx.out(USAGE);
        return command === undefined ? EXIT.usage : EXIT.ok;
      default:
        ctx.warn(`Unknown command ${command}.`);
        ctx.out(USAGE);
        return EXIT.usage;
    }
  } catch (caught) {
    const error = explain(caught);
    if (error instanceof ArgsError) {
      ctx.warn(error.for(command ?? ''));
      return error.code;
    }
    if (error instanceof CliError) {
      ctx.warn(error.message);
      return error.code;
    }
    ctx.warn(error instanceof Error ? error.message : 'Something went wrong.');
    return EXIT.failed;
  }
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  let text = '';
  for await (const chunk of stream) text += String(chunk);
  return text;
}

/** Tells the launching CLI how the start went (`processLauncher`). */
function respond(line: string) {
  process.stdout.write(`${line}\n`);
}

/** The background agent: reads the identity from the pipe, unlocks, listens. */
async function agentProcess(): Promise<void> {
  const p = paths();
  try {
    const input: unknown = JSON.parse(await readAll(process.stdin));
    const identity =
      typeof input === 'object' &&
      input !== null &&
      'identity' in input &&
      typeof input.identity === 'string'
        ? input.identity
        : undefined;
    if (!identity) throw new Error('No identity.');
    const config = await requireConfig(p);
    const access = await readAccess(p);
    const host = new NodeHost();
    const settings = lockSettings(config);
    const session = cliSession(remoteStorage(config.url, access), host, {
      idleLock: settings.mode === 'idle',
      seen: new SeenFile(p, config.url),
    });
    await session.unlockWithSlot(() => Promise.resolve(identity));
    await startAgent({
      socketPath: p.socket,
      build: await runningBuild(bundleDir(import.meta.url)),
      session,
      host,
      clipboard: macClipboard,
      lock: settings,
      checkSlot: () => checkSlot(config, access),
      beforeSave: () => checkAppReadsOurFormat(remoteFetch(config.url, access)),
      onExit: () => process.exit(EXIT.ok),
    });
    respond('ready');
    process.stdout.end();
  } catch (error) {
    const known = explain(error);
    respond(
      failureLine(
        known instanceof CliError
          ? known
          : new CliError(error instanceof Error ? error.message : 'The agent failed.'),
      ),
    );
    process.exit(EXIT.failed);
  }
}

function execCommand(command: string[], vars: Record<string, string>): Promise<number> {
  const [file, ...args] = command;
  if (!file) return Promise.resolve(EXIT.usage);
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: 'inherit', env: { ...process.env, ...vars } });
    const forward = (signal: NodeJS.Signals) => child.kill(signal);
    process.on('SIGINT', forward).on('SIGTERM', forward).on('SIGHUP', forward);
    child.on('error', () => {
      process.stderr.write(`Can’t run ${file}.\n`);
      resolve(127);
    });
    child.on('exit', (code, signal) => {
      if (signal) {
        process.removeAllListeners(signal);
        process.kill(process.pid, signal);
      }
      resolve(code ?? EXIT.failed);
    });
  });
}

/** The real context: this terminal, the Swift helper next to the bundle, the agent as a child. */
export function nodeContext(script: string, build: string): Context {
  const base: ClientContext = {
    paths: paths(),
    build,
    enclave: new HelperEnclave(helperPath(process.env, import.meta.url)),
    launch: processLauncher(script),
    warn: (message) => process.stderr.write(`${message}\n`),
  };
  return {
    ...base,
    prompter: terminalPrompter,
    readStdin: async () => (process.stdin.isTTY ? undefined : readAll(process.stdin)),
    say: (message) => process.stderr.write(`${message}\n`),
    agentMode: isAgentEnv(process.env),
    out: (text) => process.stdout.write(text),
    outBytes: (bytes) => process.stdout.write(bytes),
    stdoutIsTTY: () => process.stdout.isTTY,
    interactive: () => process.stdin.isTTY && process.stderr.isTTY,
    bundleDir: bundleDir(import.meta.url),
    exec: execCommand,
    now: () => Date.now(),
    timeZone: () => systemTimeZone(),
  };
}

/** Commands the daily update check skips: they're about the install itself. */
const NO_UPDATE_CHECK = new Set(['update', AFTER_UPDATE_ARG, 'version', '--version', '-v']);

/**
 * Starts the daily update check beside the command, for an installed copy
 * only (a repo build has no `version.json`). Resolves with the line to print,
 * or undefined. `KEYS_NO_UPDATE_CHECK=1` turns it off.
 */
async function startUpdateCheck(command: string | undefined, ctx: Context) {
  if (process.env.KEYS_NO_UPDATE_CHECK || NO_UPDATE_CHECK.has(command ?? '')) return undefined;
  const build = await installedBuild(ctx.bundleDir);
  if (!build) return undefined;
  return checkForUpdate({
    home: ctx.paths.home,
    installed: build.commit,
    now: Date.now(),
    fetchLatest: () => latestBuild(),
  });
}

/** Waits for the check at most `UPDATE_CHECK_TIMEOUT_MS`; a slow one just says nothing. */
function settleWithin<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
        return undefined;
      },
      () => resolve(undefined),
    );
  });
}

/** The bundle's entry (`cli/dist/keys.mjs`). */
export async function cli(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv[0] === AGENT_ARG) {
    await agentProcess();
    return;
  }
  const script = process.argv[1] ?? '';
  const ctx = nodeContext(script, await runningBuild(bundleDir(import.meta.url)));
  const notice = startUpdateCheck(argv[0], ctx);
  process.exitCode = await main(argv, ctx);
  const line = await settleWithin(notice, UPDATE_CHECK_TIMEOUT_MS);
  if (line) ctx.warn(line);
}
