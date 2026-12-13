/**
 * The provider catalog: who issued a credential, its usual env var names, where to rotate it,
 * and how to recognise it. Generated from `src/core/data/providers.toml` by
 * `scripts/build-catalog.ts`; spec in Arca's `docs/kinds.md`, "Providers".
 *
 * Recognition only ever suggests: literal prefixes first, then the Gitleaks rules the catalog
 * references, then a credential's own `regex`, then env var names and words in a file name. The
 * first stage that finds anything wins and returns every match from it, so a shared prefix
 * (`sk_live_`: Stripe and Clerk) offers both.
 */
import data from '../data/providers.json';
import { normalize } from '../kinds';
import { ENVIRONMENTS, type Environment } from '../model';
import { gitleaksMatches } from './gitleaks';

export type Expires = 'never' | 'optional' | 'always';

export interface ProviderCredentialDef {
  /** Permanent within its provider: stored as `providerCredential`. */
  id: string;
  label: string;
  /** The built-in shape a credential of this type is stored as. */
  shape: string;
  /** Env var names. The first is the default; the rest are recognised on import. */
  env: string[];
  rotateUrl?: string;
  /** Safe to ship (a publishable key): the UI says so instead of hiding it. */
  public?: boolean;
  /** Literal, case-sensitive value prefixes. */
  prefixes: string[];
  /** Ids of Gitleaks rules (`src/core/data/gitleaks.json`) that recognise it. */
  gitleaks: string[];
  /** For formats with no prefix and no Gitleaks rule. */
  regex?: string;
  /** Absent when the vendor doesn't say. */
  expires?: Expires;
  /** A prefix that implies the environment it's for (`sk_live_` → production). */
  environmentByPrefix: Partial<Record<string, Environment>>;
  /** The env var name of each field of a pair (client id and secret), by field key. */
  fieldEnv?: Partial<Record<string, string>>;
}

export interface ProviderDef {
  /** Permanent: stored in credentials as `provider`. */
  id: string;
  name: string;
  /** Extra names search accepts. Never stored. */
  aliases: string[];
  console?: string;
  docs?: string;
  credentials: ProviderCredentialDef[];
}

interface RawCredential {
  id: string;
  label: string;
  shape: string;
  env?: string[];
  prefixes?: string[];
  gitleaks?: string[];
  regex?: string;
  expires?: string;
  rotateUrl?: string;
  public?: boolean;
  /** JSON imports type unlisted keys as optional, hence `undefined`. */
  environmentByPrefix?: Record<string, string | undefined>;
  fieldEnv?: Record<string, string | undefined>;
}

interface RawProvider {
  id: string;
  name: string;
  aliases?: string[];
  console?: string;
  docs?: string;
  credentials: RawCredential[];
}

const EXPIRES: readonly string[] = ['never', 'optional', 'always'] satisfies Expires[];

function isExpires(value: string | undefined): value is Expires {
  return value !== undefined && EXPIRES.includes(value);
}

function isEnvironment(value: string): value is Environment {
  return (ENVIRONMENTS as readonly string[]).includes(value);
}

/** Environment ids by prefix. Anything else is dropped; the catalog test catches it. */
function environments(
  raw: Record<string, string | undefined> | undefined,
): Partial<Record<string, Environment>> {
  const out: Partial<Record<string, Environment>> = {};
  for (const [prefix, id] of Object.entries(raw ?? {}))
    if (id !== undefined && isEnvironment(id)) out[prefix] = id;
  return out;
}

function credential(raw: RawCredential): ProviderCredentialDef {
  const out: ProviderCredentialDef = {
    id: raw.id,
    label: raw.label,
    shape: raw.shape,
    env: raw.env ?? [],
    prefixes: raw.prefixes ?? [],
    gitleaks: raw.gitleaks ?? [],
    environmentByPrefix: environments(raw.environmentByPrefix),
  };
  if (raw.regex !== undefined) out.regex = raw.regex;
  if (isExpires(raw.expires)) out.expires = raw.expires;
  if (raw.rotateUrl !== undefined) out.rotateUrl = raw.rotateUrl;
  if (raw.public) out.public = true;
  if (raw.fieldEnv !== undefined) out.fieldEnv = raw.fieldEnv;
  return out;
}

const RAW_PROVIDERS: readonly RawProvider[] = data.providers;

/** Every provider, in catalog order. */
export const PROVIDERS: readonly ProviderDef[] = RAW_PROVIDERS.map((p) => {
  const out: ProviderDef = {
    id: p.id,
    name: p.name,
    aliases: p.aliases ?? [],
    credentials: p.credentials.map((c) => credential(c)),
  };
  if (p.console !== undefined) out.console = p.console;
  if (p.docs !== undefined) out.docs = p.docs;
  return out;
});

const BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));

export function provider(id: string): ProviderDef | undefined {
  return BY_ID.get(id);
}

export function providerCredential(
  providerId: string,
  credentialId: string,
): ProviderCredentialDef | undefined {
  return provider(providerId)?.credentials.find((c) => c.id === credentialId);
}

/** Its id, name and aliases, normalised: every string that names it. */
export function providerNames(p: ProviderDef): string[] {
  return [p.id, p.name, ...p.aliases].map(normalize);
}

/** A provider by id, name or alias, compared normalised ("Google Cloud", `gcp`). */
export function findProvider(input: string): ProviderDef | undefined {
  const wanted = normalize(input);
  if (!wanted) return undefined;
  return PROVIDERS.find((p) => providerNames(p).includes(wanted));
}

/** The name to show for a stored provider id; one this build doesn't know shows its id. */
export function providerName(id: string): string {
  return provider(id)?.name ?? id;
}

/** The provider credentials stored as `shape`, for search ("api key" also lists Stripe…). */
export function credentialsWithShape(
  shape: string,
): { provider: ProviderDef; credential: ProviderCredentialDef }[] {
  return PROVIDERS.flatMap((p) =>
    p.credentials.filter((c) => c.shape === shape).map((c) => ({ provider: p, credential: c })),
  );
}

/** The env var names a provider credential uses; the first is the default. */
export function envNamesFor(
  providerId: string | undefined,
  credentialId: string | undefined,
): string[] {
  if (!providerId || !credentialId) return [];
  return providerCredential(providerId, credentialId)?.env ?? [];
}

/** Where to rotate it: the credential's own page, else the provider's console. */
export function rotateUrl(
  providerId: string | undefined,
  credentialId?: string,
): string | undefined {
  if (!providerId) return undefined;
  const fromCredential = credentialId
    ? providerCredential(providerId, credentialId)?.rotateUrl
    : undefined;
  return fromCredential ?? provider(providerId)?.console;
}

export function consoleUrl(providerId: string | undefined): string | undefined {
  return providerId ? provider(providerId)?.console : undefined;
}

/** How a suggestion was found, for the note shown next to it. */
export type Recognition =
  | { type: 'prefix'; prefix: string }
  | { type: 'gitleaks'; rule: string }
  | { type: 'regex' }
  | { type: 'env-name'; name: string }
  /** A word in a file or variable name matched the provider's id, name or an alias. */
  | { type: 'name-word' };

/** "Looks like a Stripe secret key". Only a suggestion: callers ask before storing it. */
export interface Suggestion {
  provider: ProviderDef;
  /** Absent when only the provider is known (a name word, and several credentials could fit). */
  credential?: ProviderCredentialDef;
  how: Recognition;
  /** The environment the value's prefix implies, if any. */
  environment?: Environment;
}

/** Keeps acronyms such as "API key" and "OAuth client" when lowercasing a label's first letter. */
export function lowerFirst(s: string): string {
  if (/^.\p{Ll}/u.test(s)) {
    return s.charAt(0).toLowerCase() + s.slice(1);
  }
  return s;
}

/** "Stripe secret key", or the provider's name alone when the credential isn't known. */
export function describeSuggestion(s: Suggestion): string {
  return s.credential ? `${s.provider.name} ${lowerFirst(s.credential.label)}` : s.provider.name;
}

/** The longest catalog prefix the value starts with, for every credential that has one. */
export function suggestByPrefix(value: string): Suggestion[] {
  const out: (Suggestion & { prefix: string })[] = [];
  for (const p of PROVIDERS) {
    for (const c of p.credentials) {
      const prefix = c.prefixes
        .filter((x) => value.startsWith(x))
        .toSorted((a, b) => b.length - a.length)[0];
      if (prefix === undefined) continue;
      const s: Suggestion & { prefix: string } = {
        provider: p,
        credential: c,
        how: { type: 'prefix', prefix },
        prefix,
      };
      const environment = c.environmentByPrefix[prefix];
      if (environment) s.environment = environment;
      out.push(s);
    }
  }
  // A longer prefix is the stronger claim: `sk-ant-` beats a bare `sk-`.
  const longest = Math.max(0, ...out.map((s) => s.prefix.length));
  return out.filter((s) => s.prefix.length === longest).map(({ prefix: _prefix, ...s }) => s);
}

/** The environment a value's prefix implies (`sk_live_` → production), if any. */
export function environmentByPrefix(value: string): Environment | undefined {
  return suggestByPrefix(value.trim()).find((s) => s.environment)?.environment;
}

function byGitleaks(value: string, nameHint: string): Suggestion[] {
  const stem = nameHint || 'SECRET';
  const out: Suggestion[] = [];
  for (const p of PROVIDERS) {
    for (const c of p.credentials) {
      const rule = c.gitleaks.find((id) => gitleaksMatches(id, value, stem));
      if (rule) out.push({ provider: p, credential: c, how: { type: 'gitleaks', rule } });
    }
  }
  return out;
}

function byRegex(value: string): Suggestion[] {
  const out: Suggestion[] = [];
  for (const p of PROVIDERS) {
    for (const c of p.credentials) {
      if (c.regex && safeTest(c.regex, value))
        out.push({ provider: p, credential: c, how: { type: 'regex' } });
    }
  }
  return out;
}

function safeTest(pattern: string, value: string): boolean {
  try {
    return new RegExp(pattern).test(value);
  } catch {
    return false;
  }
}

/**
 * Suggests who issued a single-line value. `nameHint` is the file stem or env var name it came
 * from (`STRIPE_SECRET_KEY`), or empty.
 */
export function recognizeValue(value: string, nameHint = ''): Suggestion[] {
  const trimmed = value.trim();
  for (const stage of [
    () => suggestByPrefix(trimmed),
    () => byGitleaks(trimmed, nameHint),
    () => byRegex(trimmed),
  ]) {
    const found = stage();
    if (found.length) return found;
  }
  return recognizeName(nameHint);
}

/**
 * Suggests a provider from an env var or file name alone: an exact env var name first, then a
 * word naming a provider (`BACKUP_R2_ACCESS_KEY_ID` → Cloudflare). With `shape`, only
 * credentials of that shape count, and a lone one of that shape is picked as the credential.
 */
export function recognizeName(name: string, shape?: string): Suggestion[] {
  const fits = (c: ProviderCredentialDef) => shape === undefined || c.shape === shape;
  const upper = name.trim().toUpperCase();
  const out: Suggestion[] = [];
  if (upper) {
    for (const p of PROVIDERS) {
      for (const c of p.credentials.filter(fits)) {
        const env = c.env.find((e) => e.toUpperCase() === upper);
        if (env) out.push({ provider: p, credential: c, how: { type: 'env-name', name: env } });
      }
    }
  }
  if (out.length) return out;
  const words = name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  for (const p of PROVIDERS) {
    const names = providerNames(p);
    let named = false;
    for (let i = 0; i < words.length && !named; i++) {
      for (let j = i + 1; j <= words.length && !named; j++)
        named = names.includes(words.slice(i, j).join(''));
    }
    if (!named) continue;
    const candidates = p.credentials.filter(fits);
    if (shape !== undefined && !candidates.length) continue;
    const s: Suggestion = { provider: p, how: { type: 'name-word' } };
    const [only] = candidates;
    if (candidates.length === 1 && only) s.credential = only;
    out.push(s);
  }
  return out;
}

/** The two halves of a pair, by the end of their env var names, and the kind they make. */
const PAIR_NAMES = [
  { id: /^(.+)_CLIENT_ID$/, secret: '_CLIENT_SECRET' },
  { id: /^(AUTH_.+)_ID$/, secret: '_SECRET' },
] as const;

/** One credential made of two env vars. */
export interface EnvPair {
  kind: 'oauth-client' | 'access-key';
  /** Field key to value. */
  fields: Record<string, string>;
  /** Field key to the env var name it came from, so export writes the same names. */
  env: Record<string, string>;
  provider?: ProviderDef;
  credential?: ProviderCredentialDef;
  /** The environment a value's prefix implies. */
  environment?: Environment;
}

type EnvLine = { key: string; value: string };

/** A catalog pair whose two env var names are exactly these two lines'. */
function catalogPair(lines: readonly EnvLine[]): EnvPair | undefined {
  for (const p of PROVIDERS) {
    for (const c of p.credentials) {
      const names = Object.entries(c.fieldEnv ?? {});
      if (names.length !== lines.length) continue;
      if (c.shape !== 'oauth-client' && c.shape !== 'access-key') continue;
      const fields: Record<string, string> = {};
      const env: Record<string, string> = {};
      for (const [field, name] of names) {
        const line = lines.find((l) => l.key === name);
        if (!line || name === undefined) break;
        fields[field] = line.value;
        env[field] = line.key;
      }
      if (Object.keys(fields).length === lines.length)
        return { kind: c.shape, fields, env, provider: p, credential: c };
    }
  }
  return undefined;
}

/** `<NAME>_CLIENT_ID` with `<NAME>_CLIENT_SECRET` (or Auth.js's `AUTH_<NAME>_ID` and `_SECRET`). */
function clientPair(lines: readonly EnvLine[]): EnvPair | undefined {
  for (const { id, secret } of PAIR_NAMES) {
    for (const line of lines) {
      const stem = id.exec(line.key)?.[1];
      const other =
        stem === undefined ? undefined : lines.find((l) => l.key === `${stem}${secret}`);
      if (stem === undefined || !other) continue;
      const found: EnvPair = {
        kind: 'oauth-client',
        fields: { client_id: line.value, client_secret: other.value },
        env: { client_id: line.key, client_secret: other.key },
      };
      const [suggestion] = recognizeName(stem.replace(/^(AUTH|NEXT_PUBLIC)_/, ''), 'oauth-client');
      if (suggestion) {
        found.provider = suggestion.provider;
        if (suggestion.credential) found.credential = suggestion.credential;
      }
      return found;
    }
  }
  return undefined;
}

/**
 * The single credential two env lines make (an OAuth client, a key and its secret), or
 * undefined when they're anything else and belong in a `.env` bundle.
 */
export function envPair(lines: readonly EnvLine[]): EnvPair | undefined {
  if (lines.length !== 2 || lines.some((l) => !l.value)) return undefined;
  const found = catalogPair(lines) ?? clientPair(lines);
  if (!found) return undefined;
  const environment = lines.map((l) => environmentByPrefix(l.value)).find(Boolean);
  if (environment) found.environment = environment;
  return found;
}
