/**
 * Environment variables: which name each credential field goes in, reading `.env` files, and
 * writing them. Ported from Arca's `run_env.rs` (naming) and `scan.rs` (parsing).
 *
 * **Naming rules**, per field, first match wins:
 * 1. the credential's own `env` entry;
 * 2. its custom kind's `env` entry;
 * 3. for the main export only: the provider credential's first `env` name, unless the kind's
 *    defaults use that name for another field (AWS lists the shape's own names);
 * 4. the kind's default (`access-key` gives `AWS_ACCESS_KEY_ID`, …);
 * 5. for the main export only: the credential's name in upper snake case.
 *
 * The main export is the kind's main secret field, or its file for file-only kinds
 * (`gcp.service-account`, `kubeconfig`). Other fields get a name only from rule 1, 2 or 4, so a
 * token's `login` and `host` never land in the environment by accident. `env.bundle` exports its
 * own keys. A kind without the env capability exports only what its `env` names explicitly.
 *
 * Files are keyed `@file:<file name>` (see `CredentialVersion.env`). A browser can't hand a
 * program a file path, so `.env` export leaves them out and says so.
 *
 * Warnings name credentials, fields and variables, never values.
 */
import { ENV_FILE_KEY, hasCapability, kind } from './kinds';
import { currentVersion } from './merge';
import type { CredentialVersion, CustomKind, Environment, VaultDoc } from './model';
import { providerCredential } from './providers';
import { isRiskyEnvName } from './risky-env';

/** The prefix of an `env` key that names a file rather than a field. */
export const FILE_ENV_PREFIX = `${ENV_FILE_KEY}:`;

const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A credential's own `env` entry that turns a field's or file's export off, even its default. */
export const ENV_OFF = '';

export function isValidEnvName(name: string): boolean {
  return VALID_NAME.test(name);
}

/**
 * A credential's name as an env var: upper snake case, with each run of anything that isn't a
 * letter or digit turned into one underscore ("Stripe live" → `STRIPE_LIVE`). A leading digit
 * gets an underscore first. Undefined when nothing usable is left.
 */
export function upperSnake(name: string): string | undefined {
  let out = '';
  for (const ch of name) {
    if (/[A-Za-z0-9]/.test(ch)) out += ch.toUpperCase();
    else if (out && !out.endsWith('_')) out += '_';
  }
  out = out.replace(/_+$/, '');
  if (!out) return undefined;
  return /^\d/.test(out) ? `_${out}` : out;
}

export interface EnvName {
  /** A field key, or `@file:<file name>`. */
  field: string;
  name: string;
}

export interface EnvPlan {
  names: EnvName[];
  warnings: string[];
}

type NamingInput = Pick<CredentialVersion, 'kind' | 'name' | 'fields' | 'files' | 'env'> &
  Partial<Pick<CredentialVersion, 'provider' | 'providerCredential' | 'deleted'>>;

/** Turns a kind default's `@file` into the credential's one file, when it has exactly one. */
function fileKey(version: NamingInput): string | undefined {
  const names = Object.keys(version.files);
  return names.length === 1 ? `${FILE_ENV_PREFIX}${names[0]}` : undefined;
}

/** Whether the credential has a value for a field key or a file. */
function present(version: NamingInput, key: string): boolean {
  if (key.startsWith(FILE_ENV_PREFIX)) return key.slice(FILE_ENV_PREFIX.length) in version.files;
  return Boolean(version.fields[key]);
}

/** Every env name a credential sets, with warnings for entries skipped. See the module docs. */
/**
 * The fallback env name from the credential's name. A kind whose secret is its one
 * `value` (a token) is named after the credential (`SENTRY_AUTH_TOKEN`); any other
 * field gets its own suffix, so a login's password reads `GITHUB_PASSWORD`, not
 * `GITHUB`.
 */
function nameFromCredential(credentialName: string, fieldKey: string): string | undefined {
  const base = upperSnake(credentialName);
  if (fieldKey === 'value' || fieldKey === ENV_FILE_KEY || !base) return base;
  const suffix = upperSnake(fieldKey);
  return base.endsWith(`_${suffix}`) || base === suffix ? base : `${base}_${suffix}`;
}

export function envPlan(version: NamingInput, custom?: readonly CustomKind[]): EnvPlan {
  const warnings: string[] = [];
  if (version.deleted) return { names: [], warnings };
  const def = kind(version.kind, custom);
  if (def?.acceptsAnyField) {
    const names: EnvName[] = [];
    for (const key of Object.keys(version.fields)) {
      if (isValidEnvName(key)) names.push({ field: key, name: key });
      else
        warnings.push(
          `${version.name}: ${key} isn’t a valid environment variable name, so it was skipped.`,
        );
    }
    return { names, warnings };
  }

  const fieldKeys = def ? new Set(def.fields.map((x) => x.key)) : undefined;
  const chosen = new Map<string, string>();
  /** Keys turned off: no rule may name them. */
  const off = new Set<string>();
  for (const [key, name] of Object.entries(version.env)) {
    if (name === ENV_OFF) {
      off.add(key);
    } else if (!isValidEnvName(name)) {
      warnings.push(
        `${version.name}: the env name for ${describeKey(key)} isn’t valid, so it was skipped.`,
      );
    } else if (fieldKeys && !key.startsWith(FILE_ENV_PREFIX) && !fieldKeys.has(key)) {
      warnings.push(
        `${version.name}: ${key} isn’t a field of its kind, so its env name was skipped.`,
      );
    } else {
      chosen.set(key, name);
    }
  }

  if (def && hasCapability(def, 'env')) {
    // A provider's pair names both its fields, over the kind's own defaults.
    const pair =
      version.provider && version.providerCredential
        ? providerCredential(version.provider, version.providerCredential)?.fieldEnv
        : undefined;
    for (const [key, name] of Object.entries(pair ?? {})) {
      if (name && fieldKeys?.has(key) && !chosen.has(key)) chosen.set(key, name);
    }
    for (const [key, name] of Object.entries(def.customId ? def.defaultEnv : {})) {
      if (isValidEnvName(name) && !chosen.has(key)) chosen.set(key, name);
    }
    const defaults = def.customId ? {} : def.defaultEnv;
    const resolveKey = (key: string) => (key === ENV_FILE_KEY ? fileKey(version) : key);
    const mainKey = def.mainSecret ?? (ENV_FILE_KEY in defaults ? ENV_FILE_KEY : undefined);
    const main = mainKey === undefined ? undefined : resolveKey(mainKey);
    if (mainKey !== undefined && main !== undefined && !chosen.has(main)) {
      const providerName =
        version.provider && version.providerCredential
          ? providerCredential(version.provider, version.providerCredential)?.env[0]
          : undefined;
      const namesOtherField =
        providerName !== undefined &&
        Object.entries(defaults).some(([k, n]) => n === providerName && k !== mainKey);
      const name =
        (namesOtherField ? undefined : providerName) ??
        defaults[mainKey] ??
        nameFromCredential(version.name, mainKey);
      if (name) chosen.set(main, name);
    }
    for (const [key, name] of Object.entries(defaults)) {
      const resolved = resolveKey(key);
      if (resolved !== undefined && !chosen.has(resolved)) chosen.set(resolved, name);
    }
  }

  const names: EnvName[] = [];
  const seen = new Map<string, string>();
  for (const [field, name] of chosen) {
    if (off.has(field) || !present(version, field)) continue;
    const other = seen.get(name);
    if (other !== undefined) {
      warnings.push(
        `${version.name}: ${describeKey(other)} and ${describeKey(field)} both set ${name}, so the second was skipped.`,
      );
      continue;
    }
    seen.set(name, field);
    names.push({ field, name });
  }
  return { names, warnings };
}

/** The env names a credential sets, by the rules in the module docs. */
export function envNames(version: CredentialVersion, custom?: readonly CustomKind[]): EnvName[] {
  return envPlan(version, custom).names;
}

/** A key as messages name it: a file reads as "the file <name>". */
function describeKey(key: string): string {
  return key.startsWith(FILE_ENV_PREFIX) ? `the file ${key.slice(FILE_ENV_PREFIX.length)}` : key;
}

export interface DotenvEntry {
  key: string;
  value: string;
}

const DOUBLE_QUOTE_ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  r: '\r',
  t: '\t',
  '"': '"',
  '\\': '\\',
  $: '$',
};
const KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const EXPORT_PREFIX = /^export\s+/;

/**
 * Reads a `.env` file: `KEY=value` lines, ignoring blank lines, comments and a leading `export`.
 * Values may be bare (a ` #` starts a comment; surrounding space is trimmed), single-quoted
 * (literal), double-quoted (`\n`, `\r`, `\t`, `\"`, `\\` and `\$` unescaped) or backtick-quoted
 * (literal); quoted values may span lines. A key given twice keeps its last value, in the first
 * one's place. Lines that aren't `KEY=value` are skipped.
 */
export function parseDotenv(text: string): DotenvEntry[] {
  const src = text.replaceAll('\r\n', '\n');
  const out = new Map<string, string>();
  let i = 0;
  while (i < src.length) {
    let lineEnd = src.indexOf('\n', i);
    if (lineEnd < 0) lineEnd = src.length;
    const line = src.slice(i, lineEnd).trim();
    if (!line || line.startsWith('#')) {
      i = lineEnd + 1;
      continue;
    }
    const eq = src.indexOf('=', i);
    if (eq < 0 || eq > lineEnd) {
      i = lineEnd + 1;
      continue;
    }
    const key = src.slice(i, eq).trim().replace(EXPORT_PREFIX, '');
    let j = eq + 1;
    while (src[j] === ' ' || src[j] === '\t') j++;
    const quote = src[j];
    let value: string;
    if (quote === '"' || quote === "'" || quote === '`') {
      let k = j + 1;
      let raw = '';
      while (k < src.length && src[k] !== quote) {
        const next = src[k + 1];
        if (quote === '"' && src[k] === '\\' && next !== undefined) {
          raw += DOUBLE_QUOTE_ESCAPES[next] ?? `\\${next}`;
          k += 2;
          continue;
        }
        raw += src[k];
        k++;
      }
      if (k >= src.length) {
        // An unclosed quote: read the rest of the line as a bare value instead.
        value = src.slice(j, lineEnd).trim();
        i = lineEnd + 1;
      } else {
        value = raw;
        const after = src.indexOf('\n', k);
        i = after < 0 ? src.length : after + 1;
      }
    } else {
      value = src
        .slice(j, lineEnd)
        .replace(/\s+#.*$/, '')
        .trim();
      i = lineEnd + 1;
    }
    if (KEY.test(key)) {
      out.delete(key);
      out.set(key, value);
    }
  }
  return [...out].map(([key, value]) => ({ key, value }));
}

/** Values that need no quotes in any common `.env` reader. */
const BARE_VALUE = /^[A-Za-z0-9_./:@%+,=-]+$/;

/** One value as `.env` text, quoted only when it has to be. `parseDotenv` reads it back exactly. */
export function quoteDotenvValue(value: string): string {
  if (BARE_VALUE.test(value)) return value;
  if (!/['\n\r]/.test(value)) return `'${value}'`;
  const escaped = value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('$', '\\$')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t');
  return `"${escaped}"`;
}

/** Writes entries as `.env` text, one `KEY=value` line each, with a trailing newline. */
export function toDotenv(entries: readonly DotenvEntry[]): string {
  return entries.map((e) => `${e.key}=${quoteDotenvValue(e.value)}\n`).join('');
}

/** Leaves risky names (`isRiskyEnvName`) out of an export, with a warning each, except `allow`. */
export interface EnvGuard {
  allow: readonly string[];
}

/**
 * The `.env` file for a set of credentials (each its current version). A name two credentials
 * both set keeps the first and warns; files are left out with a warning. `guard` is the CLI's:
 * the web's export is text a person reads, so it has none.
 */
export function exportDotenv(
  versions: readonly CredentialVersion[],
  custom?: readonly CustomKind[],
  guard?: EnvGuard,
): { text: string; entries: DotenvEntry[]; warnings: string[] } {
  const entries: DotenvEntry[] = [];
  const warnings: string[] = [];
  const owner = new Map<string, string>();
  for (const version of versions) {
    const plan = envPlan(version, custom);
    warnings.push(...plan.warnings);
    for (const { field, name } of plan.names) {
      if (field.startsWith(FILE_ENV_PREFIX)) {
        warnings.push(`${version.name}: ${name} points at a file, so it isn’t in the .env export.`);
        continue;
      }
      if (guard && isRiskyEnvName(name) && !guard.allow.includes(name)) {
        warnings.push(
          `Skipped ${name} from ${version.name}: it can change how programs run. Add --allow-env ${name} to include it.`,
        );
        continue;
      }
      const first = owner.get(name);
      if (first !== undefined) {
        warnings.push(`${first} and ${version.name} both set ${name}. Kept ${first}.`);
        continue;
      }
      owner.set(name, version.name);
      entries.push({ key: name, value: version.fields[field] ?? '' });
    }
  }
  return { text: toDotenv(entries), entries, warnings };
}

/**
 * The `.env` file for every live credential carrying all of `tags` and, when given, in
 * `environment`: the export behind a tag (and environment) filter. Credentials are taken
 * by name, so which one wins a clashing name doesn't depend on storage order.
 */
export function exportDotenvFor(
  vault: Pick<VaultDoc, 'credentials' | 'customKinds'>,
  scope: { tags: readonly string[]; environment?: Environment; guard?: EnvGuard },
): { text: string; entries: DotenvEntry[]; warnings: string[]; count: number } {
  const versions = Object.values(vault.credentials)
    .map(currentVersion)
    .filter(
      (v) =>
        !v.deleted &&
        scope.tags.every((id) => v.tags.includes(id)) &&
        (scope.environment === undefined || v.environment === scope.environment),
    )
    .toSorted((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { ...exportDotenv(versions, vault.customKinds, scope.guard), count: versions.length };
}
