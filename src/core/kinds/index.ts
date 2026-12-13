/**
 * Credential kinds: the built-in shapes (fields, which are secret, files, capabilities) and the
 * person's custom kinds. Ported from Arca (`docs/kinds.md` and `kinds.rs` in the archived `niduslabs-dev/arca` repo).
 *
 * A vault may hold kinds this list doesn't know (older ids, newer builds); readers treat them as
 * generic credentials with every field hidden. Only creating a credential, or changing its kind,
 * should refuse an unknown kind.
 */
import type { CustomKind, ExpiresSource, TagColour } from '../model';

export { ENVIRONMENT_LABELS, parseEnvironment, recognizeEnvironment } from './environment';

/** Marks a credential's kind as a custom kind from `VaultDoc.customKinds` (see `model.ts`). */
export const CUSTOM_PREFIX = 'custom:';

/** The kind a credential gets when nothing else says what it is. */
export const DEFAULT_KIND = 'token';

/** The kind whose fields are whatever keys its `.env` file had. */
export const ENV_BUNDLE = 'env.bundle';

/** The `env` key that names the variable for a file-path export (`kubeconfig`, service accounts). */
export const ENV_FILE_KEY = '@file';

/** What Keys can do with a credential. The UI offers an action only when the kind has it. */
export type Capability = 'expiry' | 'files' | 'totp' | 'env' | 'rotation' | 'ssh-agent' | 'push';

/** Every capability, in display order. */
export const CAPABILITIES: readonly Capability[] = [
  'expiry',
  'files',
  'totp',
  'ssh-agent',
  'env',
  'push',
  'rotation',
];

/** The capabilities a custom kind may pick: the rest need code that understands the format. */
export const CUSTOM_CAPABILITIES: readonly Capability[] = [
  'env',
  'rotation',
  'files',
  'expiry',
  'totp',
];

/** The colour a custom kind's glyph is drawn in unless it picks one. */
export const CUSTOM_KIND_COLOUR: TagColour = 'purple';

/** A broad grouping of kinds (secrets, accounts, certificates, infrastructure, files). */
export type Family = 'secret' | 'account' | 'certificate' | 'infrastructure' | 'file';

/** A date Keys can read from the credential itself (every source except `manual`). */
export type ReadSource = Exclude<ExpiresSource, 'manual'>;

/**
 * Where a kind's expiry date comes from. `manual-or-read`: set by hand unless the credential
 * carries a date (a `token` whose value is a JWT reads `exp`); nothing to read is no error.
 */
export type ExpiryRule =
  | { type: 'manual' }
  | { type: 'read'; source: ReadSource }
  | { type: 'manual-or-read'; source: ReadSource };

export interface KindField {
  key: string;
  label: string;
  secret: boolean;
  /** Shown as a text area: PEM blocks, recovery codes, notes. */
  multiline?: boolean;
}

export interface KindDef {
  id: string;
  label: string;
  family: Family;
  /** The colour its glyph is drawn in, one of the 12 tag colours (`TAG_COLOURS`). */
  colour: TagColour;
  fields: KindField[];
  /** Whether it keeps attached files. */
  files: boolean;
  /** Every capability, `expiry` included when `expiry` is set. */
  capabilities: Capability[];
  /** `.env` bundles keep whatever keys the file had. */
  acceptsAnyField: boolean;
  /** The files it keeps, in words, for help text. Empty when it keeps none. */
  filesHint: string;
  expiry?: ExpiryRule;
  /**
   * The field that holds the secret itself, carried over when the kind changes. Absent for kinds
   * whose secret is a file (`ssh.key`, `tls.certificate`) or has no single field.
   */
  mainSecret?: string;
  /** Other names people type for it. Input only: never stored, never shown as its label. */
  searchTerms: string[];
  /** Field key (or `@file`) to env var name, when neither the credential nor its provider names one. */
  defaultEnv: Record<string, string>;
  /** The provider a vendor-owned kind suggests at add and import time. Only ever a suggestion. */
  impliedProvider?: string;
  /** Set for custom kinds: the id within `VaultDoc.customKinds`. */
  customId?: string;
}

/**
 * Settings a custom kind may carry beyond `CustomKind` in `model.ts`. Optional, so kinds saved
 * before they existed still read; see the report on `model.ts` for adding them there.
 */
export interface CustomKindExtras {
  capabilities?: Capability[];
  env?: Record<string, string>;
  rotateUrl?: string;
  family?: Family;
  colour?: TagColour;
}

const f = (key: string, label: string, secret: boolean, multiline?: boolean): KindField =>
  multiline ? { key, label, secret, multiline } : { key, label, secret };

interface ShapeSpec {
  id: string;
  label: string;
  fields: KindField[];
  filesHint: string;
  /** Every capability except expiry, which `expiry` describes. */
  capabilities: Capability[];
  expiry?: ExpiryRule;
  family: Family;
  colour: TagColour;
  mainSecret?: string;
  searchTerms: string[];
  defaultEnv?: Record<string, string>;
  impliedProvider?: string;
}

function shape(spec: ShapeSpec): KindDef {
  const own = new Set<Capability>(spec.capabilities);
  if (spec.expiry) own.add('expiry');
  const def: KindDef = {
    id: spec.id,
    label: spec.label,
    family: spec.family,
    colour: spec.colour,
    fields: spec.fields,
    files: own.has('files'),
    capabilities: CAPABILITIES.filter((c) => own.has(c)),
    acceptsAnyField: spec.id === ENV_BUNDLE,
    filesHint: spec.filesHint,
    searchTerms: spec.searchTerms,
    defaultEnv: spec.defaultEnv ?? {},
  };
  if (spec.expiry) def.expiry = spec.expiry;
  if (spec.mainSecret) def.mainSecret = spec.mainSecret;
  if (spec.impliedProvider) def.impliedProvider = spec.impliedProvider;
  return def;
}

const MANUAL: ExpiryRule = { type: 'manual' };
const READ_CERTIFICATE: ExpiryRule = { type: 'read', source: 'certificate' };

/** The 24 built-in shapes, in the order a picker shows them. Ids are permanent. */
export const KINDS: readonly KindDef[] = [
  shape({
    id: 'token',
    label: 'API key or token',
    fields: [f('value', 'Token', true), f('login', 'Login', false), f('host', 'Host', false)],
    filesHint: '',
    capabilities: ['env', 'push', 'rotation'],
    expiry: { type: 'manual-or-read', source: 'jwt' },
    family: 'secret',
    colour: 'indigo',
    mainSecret: 'value',
    searchTerms: [
      'api key',
      'access token',
      'bearer',
      'bearer token',
      'personal access token',
      'pat',
      'secret key',
      'auth token',
    ],
  }),
  shape({
    id: 'login',
    label: 'Login',
    fields: [
      f('login', 'Username', false),
      f('password', 'Password', true),
      f('url', 'URL', false),
      f('totp', 'One-time code seed', true),
    ],
    filesHint: '',
    capabilities: ['totp', 'env', 'rotation'],
    expiry: MANUAL,
    family: 'account',
    colour: 'blue',
    mainSecret: 'password',
    searchTerms: ['username', 'account', 'credentials', 'sign in', 'website login'],
  }),
  shape({
    id: 'password',
    label: 'Password',
    fields: [
      f('password', 'Password', true),
      f('username', 'Username', false),
      f('notes', 'Notes', false, true),
    ],
    filesHint: '',
    capabilities: ['env', 'rotation'],
    family: 'account',
    colour: 'sky',
    mainSecret: 'password',
    searchTerms: ['passphrase', 'pin', 'secret phrase'],
  }),
  shape({
    id: 'access-key',
    label: 'Access key pair',
    fields: [
      f('access_key_id', 'Access key ID', false),
      f('secret_access_key', 'Secret access key', true),
      f('session_token', 'Session token', true),
      f('region', 'Region', false),
      f('endpoint', 'Endpoint', false),
    ],
    filesHint: '',
    capabilities: ['env', 'push', 'rotation'],
    expiry: MANUAL,
    family: 'secret',
    colour: 'violet',
    mainSecret: 'secret_access_key',
    searchTerms: ['access key id', 'iam key', 'aws key', 'r2 key', 'hmac key', 's3 key'],
    defaultEnv: {
      access_key_id: 'AWS_ACCESS_KEY_ID',
      secret_access_key: 'AWS_SECRET_ACCESS_KEY',
      session_token: 'AWS_SESSION_TOKEN',
      region: 'AWS_REGION',
      endpoint: 'AWS_ENDPOINT_URL',
    },
  }),
  shape({
    id: 'oauth-client',
    label: 'OAuth client',
    fields: [
      f('client_id', 'Client ID', false),
      f('client_secret', 'Client secret', true),
      f('redirect_uri', 'Redirect URI', false),
      f('issuer', 'Issuer', false),
      f('platform', 'Platform', false),
      f('bundle_id', 'Bundle ID', false),
    ],
    filesHint: 'client JSON or plist',
    capabilities: ['env', 'push', 'rotation'],
    family: 'account',
    colour: 'cyan',
    mainSecret: 'client_secret',
    searchTerms: ['client id', 'client secret', 'oauth app', 'app credentials'],
  }),
  shape({
    id: 'license-key',
    label: 'License key',
    fields: [
      f('license_key', 'License key', true, true),
      f('licensed_to', 'Licensed to', false),
      f('email', 'Email', false),
      f('url', 'Product URL', false),
    ],
    filesHint: 'license file',
    capabilities: ['env', 'push', 'files'],
    expiry: MANUAL,
    family: 'account',
    colour: 'lime',
    mainSecret: 'license_key',
    searchTerms: [
      'license',
      'licence',
      'licence key',
      'software license',
      'serial key',
      'serial number',
      'product key',
      'activation key',
    ],
    defaultEnv: { license_key: 'LICENSE_KEY' },
  }),
  shape({
    id: 'webhook-secret',
    label: 'Webhook signing secret',
    fields: [f('value', 'Secret', true), f('endpoint', 'Endpoint', false)],
    filesHint: '',
    capabilities: ['env', 'push', 'rotation'],
    family: 'secret',
    colour: 'magenta',
    mainSecret: 'value',
    searchTerms: ['webhook', 'signing secret', 'endpoint secret'],
  }),
  shape({
    id: 'signing-key',
    label: 'Signing key (JWT, HMAC, EdDSA)',
    fields: [
      f('value', 'Secret or private key', true),
      f('public_key', 'Public key', false),
      f('algorithm', 'Algorithm', false),
      f('key_id', 'Key ID', false),
    ],
    filesHint: 'private and public key PEMs',
    capabilities: ['env', 'push', 'rotation', 'files'],
    expiry: MANUAL,
    family: 'secret',
    colour: 'purple',
    mainSecret: 'value',
    searchTerms: [
      'jwt secret',
      'hmac secret',
      'private key',
      'public key',
      'keypair',
      'eddsa',
      'jwk',
    ],
  }),
  shape({
    id: 'apple.p8',
    label: 'Apple key',
    fields: [
      f('key_id', 'Key ID', false),
      f('issuer_id', 'Issuer ID', false),
      f('team_id', 'Team ID', false),
      f('purpose', 'Purpose', false),
    ],
    filesHint: 'AuthKey_<id>.p8',
    capabilities: ['files', 'env', 'push'],
    family: 'secret',
    colour: 'slate',
    searchTerms: ['p8', 'app store connect key', 'apns key'],
    impliedProvider: 'apple',
  }),
  shape({
    id: 'ssh.key',
    label: 'SSH key',
    fields: [
      f('passphrase', 'Passphrase', true),
      f('fingerprint', 'Fingerprint', false),
      f('comment', 'Comment', false),
    ],
    filesHint: 'private key, .pub, optional -cert.pub',
    capabilities: ['files', 'ssh-agent'],
    expiry: { type: 'read', source: 'ssh-cert' },
    family: 'secret',
    colour: 'cyan',
    searchTerms: ['id_rsa', 'id_ed25519', 'deploy key', 'ssh'],
  }),
  shape({
    id: 'gpg.key',
    label: 'GPG key',
    fields: [
      f('fingerprint', 'Fingerprint', false),
      f('uid', 'User ID', false),
      f('passphrase', 'Passphrase', true),
    ],
    filesHint: 'armoured secret key',
    capabilities: ['files'],
    expiry: { type: 'read', source: 'gpg' },
    family: 'secret',
    colour: 'violet',
    searchTerms: ['pgp key', 'openpgp'],
  }),
  shape({
    id: 'totp',
    label: 'One-time code seed',
    fields: [
      f('seed', 'Seed', true),
      f('issuer', 'Issuer', false),
      f('account', 'Account', false),
      f('digits', 'Digits', false),
      f('period', 'Period', false),
      f('algorithm', 'Algorithm', false),
    ],
    filesHint: '',
    capabilities: ['totp'],
    family: 'secret',
    colour: 'lime',
    mainSecret: 'seed',
    searchTerms: ['2fa', 'otp', 'authenticator', 'mfa seed'],
  }),
  shape({
    id: 'recovery-codes',
    label: 'Recovery codes',
    fields: [
      f('codes', 'Codes', true, true),
      f('service', 'Service', false),
      f('account', 'Account', false),
    ],
    filesHint: '',
    capabilities: [],
    family: 'secret',
    colour: 'magenta',
    mainSecret: 'codes',
    searchTerms: ['backup codes'],
  }),
  shape({
    id: 'tls.certificate',
    label: 'TLS certificate',
    fields: [f('domains', 'Domains', false)],
    filesHint: 'certificate, private key, chain',
    capabilities: ['files'],
    expiry: READ_CERTIFICATE,
    family: 'certificate',
    colour: 'emerald',
    searchTerms: ['ssl', 'certificate', 'cert'],
  }),
  shape({
    id: 'pkcs12',
    label: 'Certificate bundle (.p12)',
    fields: [f('password', 'Password', true)],
    filesHint: '.p12 or .pfx',
    capabilities: ['files'],
    expiry: READ_CERTIFICATE,
    family: 'certificate',
    colour: 'lime',
    mainSecret: 'password',
    searchTerms: ['p12', 'pfx'],
  }),
  shape({
    id: 'android.keystore',
    label: 'Android keystore',
    fields: [
      f('store_password', 'Store password', true),
      f('key_alias', 'Key alias', false),
      f('key_password', 'Key password', true),
      f('format', 'Format', false),
    ],
    filesHint: '.jks or .keystore',
    capabilities: ['files', 'push'],
    expiry: READ_CERTIFICATE,
    family: 'certificate',
    colour: 'green',
    mainSecret: 'store_password',
    searchTerms: ['jks', 'keystore', 'upload key'],
    impliedProvider: 'google-cloud',
  }),
  shape({
    id: 'gcp.service-account',
    label: 'Google service account',
    fields: [
      f('project_id', 'Project', false),
      f('client_email', 'Client email', false),
      f('private_key_id', 'Key ID', false),
    ],
    filesHint: 'the key JSON',
    capabilities: ['files', 'env', 'push', 'rotation'],
    family: 'account',
    colour: 'teal',
    searchTerms: ['service account', 'service account key'],
    defaultEnv: { [ENV_FILE_KEY]: 'GOOGLE_APPLICATION_CREDENTIALS' },
    impliedProvider: 'google-cloud',
  }),
  shape({
    id: 'docker.registry',
    label: 'Container registry login',
    fields: [
      f('host', 'Registry', false),
      f('login', 'Username', false),
      f('value', 'Password or token', true),
    ],
    filesHint: '',
    capabilities: ['env', 'push', 'rotation'],
    family: 'infrastructure',
    colour: 'sky',
    mainSecret: 'value',
    searchTerms: ['docker login', 'registry'],
  }),
  shape({
    id: 'database.url',
    label: 'Connection string',
    fields: [f('url', 'URL', true)],
    filesHint: '',
    capabilities: ['env', 'push', 'rotation'],
    family: 'infrastructure',
    colour: 'green',
    mainSecret: 'url',
    searchTerms: ['connection string', 'dsn', 'postgres', 'mysql', 'mongodb', 'redis url'],
    defaultEnv: { url: 'DATABASE_URL' },
  }),
  shape({
    id: 'smtp',
    label: 'SMTP server',
    fields: [
      f('host', 'Host', false),
      f('port', 'Port', false),
      f('login', 'Username', false),
      f('password', 'Password', true),
      f('security', 'Security', false),
      f('from', 'From', false),
    ],
    filesHint: '',
    capabilities: ['env', 'push', 'rotation'],
    family: 'infrastructure',
    colour: 'blue',
    mainSecret: 'password',
    searchTerms: ['mail server', 'email server'],
    defaultEnv: {
      host: 'SMTP_HOST',
      port: 'SMTP_PORT',
      login: 'SMTP_USER',
      password: 'SMTP_PASSWORD',
    },
  }),
  shape({
    id: 'kubeconfig',
    label: 'kubeconfig',
    fields: [],
    filesHint: 'the config',
    capabilities: ['files', 'env'],
    family: 'infrastructure',
    colour: 'indigo',
    searchTerms: ['kubernetes', 'k8s'],
    defaultEnv: { [ENV_FILE_KEY]: 'KUBECONFIG' },
  }),
  shape({
    id: ENV_BUNDLE,
    label: '.env file',
    fields: [],
    filesHint: '',
    capabilities: ['env'],
    family: 'file',
    colour: 'emerald',
    searchTerms: ['dotenv', 'env file', 'environment file'],
  }),
  shape({
    id: 'note',
    label: 'Secure note',
    fields: [f('text', 'Text', true, true)],
    filesHint: '',
    capabilities: [],
    family: 'file',
    colour: 'slate',
    mainSecret: 'text',
    searchTerms: ['secure note', 'text', 'memo'],
  }),
  shape({
    id: 'generic.file',
    label: 'File',
    fields: [],
    filesHint: 'any',
    capabilities: ['files'],
    family: 'file',
    colour: 'slate',
    searchTerms: ['attachment'],
  }),
];

const BY_ID = new Map(KINDS.map((k) => [k.id, k]));

/** The custom kind id inside a `custom:<id>` kind, or undefined for any other kind. */
export function customId(kindId: string): string | undefined {
  return kindId.startsWith(CUSTOM_PREFIX) ? kindId.slice(CUSTOM_PREFIX.length) : undefined;
}

/** The field key a custom kind's `seed` field must have for the totp capability. */
const TOTP_FIELD = 'seed';

/**
 * A custom kind as a `KindDef`. Without stored capabilities it gets env, rotation, files and
 * manual expiry, plus totp when it has a `seed` field, matching what Arca let custom kinds pick.
 */
export function customKindDef(custom: CustomKind & CustomKindExtras): KindDef {
  const hasSeed = custom.fields.some((x) => x.key === TOTP_FIELD);
  const picked = new Set<Capability>(
    (custom.capabilities ?? ['env', 'rotation', 'files', 'expiry', 'totp']).filter(
      (c) => CUSTOM_CAPABILITIES.includes(c) && (c !== 'totp' || hasSeed),
    ),
  );
  const def: KindDef = {
    id: `${CUSTOM_PREFIX}${custom.id}`,
    label: custom.name,
    family: custom.family ?? 'secret',
    colour: custom.colour ?? CUSTOM_KIND_COLOUR,
    fields: custom.fields.map((x) => ({ ...x })),
    files: picked.has('files'),
    capabilities: CAPABILITIES.filter((c) => picked.has(c)),
    acceptsAnyField: false,
    filesHint: '',
    searchTerms: [],
    defaultEnv: { ...custom.env },
    customId: custom.id,
  };
  if (picked.has('expiry')) def.expiry = MANUAL;
  if (custom.fields.length === 1 && custom.fields[0]) def.mainSecret = custom.fields[0].key;
  return def;
}

/** Certificates take longer to replace, so they warn at least this many days ahead. */
export const CERTIFICATE_WARNING_DAYS = 60;

/** How many days ahead a credential of this kind counts as expiring. */
export function warningDaysFor(
  kindId: string,
  days: number,
  customKinds?: readonly CustomKind[],
): number {
  return kind(kindId, customKinds)?.family === 'certificate'
    ? Math.max(days, CERTIFICATE_WARNING_DAYS)
    : days;
}

/** A built-in shape, or a custom kind (`custom:<id>`) found in `custom`. */
export function kind(id: string, custom?: readonly CustomKind[]): KindDef | undefined {
  const builtIn = BY_ID.get(id);
  if (builtIn) return builtIn;
  const cid = customId(id);
  if (cid === undefined) return undefined;
  const found = custom?.find((c) => c.id === cid);
  return found ? customKindDef(found) : undefined;
}

/** The label to show. A kind this build doesn't know shows its stored id. */
export function kindLabel(id: string, custom?: readonly CustomKind[]): string {
  return kind(id, custom)?.label ?? id;
}

/** Whether a field should be hidden. Unknown kinds and unknown fields count as secret. */
export function isSecretField(
  kindId: string,
  key: string,
  custom?: readonly CustomKind[],
): boolean {
  return kind(kindId, custom)?.fields.find((x) => x.key === key)?.secret ?? true;
}

export function hasCapability(def: KindDef | undefined, capability: Capability): boolean {
  return def?.capabilities.includes(capability) ?? false;
}

/** The source a kind's expiry date can be read from, if any. */
export function readSource(def: KindDef | undefined): ReadSource | undefined {
  const rule = def?.expiry;
  return rule && rule.type !== 'manual' ? rule.source : undefined;
}

/**
 * The form every id, label, term and typed input is compared in: lowercase, with spaces,
 * hyphens, underscores and dots removed, so `api-key`, `API_Key` and `api key` are one string.
 */
export function normalize(s: string): string {
  return s.replaceAll(/[ ._-]/g, '').toLowerCase();
}

/** Every normalised string that names a kind: its id, label and search terms. */
export function kindNames(def: KindDef): string[] {
  return [def.id, def.label, ...def.searchTerms].map(normalize);
}

export type ResolveResult =
  | { ok: true; kind: KindDef }
  | { ok: false; reason: 'ambiguous'; matches: KindDef[]; message: string }
  | { ok: false; reason: 'unknown'; suggestions: string[]; message: string };

/** How far (in edits) a typed kind may be from a real one and still be suggested. */
const MAX_SUGGESTION_DISTANCE = 2;
/** How many "did you mean" suggestions an unknown kind offers at most. */
const MAX_SUGGESTIONS = 3;

/** `a`, `a or b`, `a, b or c`. */
function orList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;
}

/** Levenshtein distance over UTF-16 code units (ids and labels are ASCII). */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) {
      next.push(
        Math.min(
          (row[j + 1] ?? 0) + 1,
          (next[j] ?? 0) + 1,
          (row[j] ?? 0) + (a[i] === b[j] ? 0 : 1),
        ),
      );
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/**
 * Resolves what someone typed to one kind: an exact normalised match on an id, label or search
 * term, or a custom kind's label. Close spellings only become suggestions, never matches.
 */
export function resolveKind(input: string, custom: readonly CustomKind[] = []): ResolveResult {
  const wanted = normalize(input);
  const all = [...KINDS, ...custom.map((c) => customKindDef(c))];
  const matches = wanted ? all.filter((k) => kindNames(k).includes(wanted)) : [];
  const [only] = matches;
  if (matches.length === 1 && only) return { ok: true, kind: only };
  if (matches.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous',
      matches,
      message: `${input} could mean ${orList(matches.map((m) => m.label))}. Pick one.`,
    };
  }
  const scored: { d: number; order: number; shown: string }[] = [];
  all.forEach((k, order) => {
    const names = k.customId ? [k.label] : [k.id, k.label];
    const d = Math.min(...names.map((n) => distance(wanted, normalize(n))));
    const shown = k.customId ? k.label : k.id;
    if (d <= MAX_SUGGESTION_DISTANCE && !scored.some((s) => s.shown === shown))
      scored.push({ d, order, shown });
  });
  scored.sort((a, b) => a.d - b.d || a.order - b.order);
  const suggestions = scored.slice(0, MAX_SUGGESTIONS).map((s) => s.shown);
  return {
    ok: false,
    reason: 'unknown',
    suggestions,
    message: suggestions.length
      ? `Unknown kind "${input}". Did you mean ${orList(suggestions)}?`
      : `Unknown kind "${input}".`,
  };
}

/** What a kind change does to a credential's fields, so callers can warn before saving. */
export interface KindChange {
  fields: Record<string, string>;
  /** The old main secret field and the new one it moved to, when their keys differ. */
  moved?: { from: string; to: string };
  /** Field keys the new kind doesn't have, dropped on save. Values are never included. */
  dropped: string[];
}

/**
 * Maps fields from one kind to another: fields carry by key, the main secret moves to the new
 * kind's main secret field (unless that's already filled), and fields the new kind lacks drop.
 * Unknown kinds and `.env` bundles accept any key.
 */
export function changeKindFields(
  fields: Readonly<Record<string, string>>,
  from: KindDef | undefined,
  to: KindDef | undefined,
): KindChange {
  const out = { ...fields };
  let moved: KindChange['moved'];
  const oldKey = from?.mainSecret;
  const newKey = to?.mainSecret;
  const value = oldKey === undefined ? undefined : out[oldKey];
  if (oldKey && newKey && oldKey !== newKey && !(newKey in out) && value !== undefined) {
    out[newKey] = value;
    delete out[oldKey];
    moved = { from: oldKey, to: newKey };
  }
  const dropped: string[] = [];
  if (to && !to.acceptsAnyField) {
    const keys = new Set(to.fields.map((x) => x.key));
    for (const key of Object.keys(out)) {
      if (!keys.has(key)) {
        dropped.push(key);
        delete out[key];
      }
    }
  }
  return moved ? { fields: out, moved, dropped } : { fields: out, dropped };
}

/**
 * The secret fields that open a kind's attached file: a keystore's passwords, a `.p12`'s
 * password, an SSH or GPG key's passphrase. The detail view shows them with the file, as
 * one group, so the file is never without what unlocks it.
 */
export const FILE_PASSWORD_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'android.keystore': ['store_password', 'key_alias', 'key_password', 'format'],
  pkcs12: ['password'],
  'ssh.key': ['passphrase'],
  'gpg.key': ['passphrase'],
};

/** The fields that belong with this kind's files (see `FILE_PASSWORD_FIELDS`). */
export function filePasswordFields(kindId: string): readonly string[] {
  return FILE_PASSWORD_FIELDS[kindId] ?? [];
}
