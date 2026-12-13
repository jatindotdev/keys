import { envPlan, parseDotenv } from '../env';
/**
 * Import recognition: says what dropped files or pasted text are, groups files that belong
 * together, and lists what it still needs to ask. Ported from Arca's `scan.rs`; structural only,
 * nothing is sent anywhere.
 *
 * Recognised, in this order per file: SSH private keys (with their `.pub` and `-cert.pub`
 * attached), TLS certificates, GPG keys, kubeconfig, `.env` files (as `env.bundle`), `.p12`/`.pfx`
 * bundles, Apple `.p8` keys and other PEM private keys (`signing-key`), JKS/JCEKS/PKCS12
 * keystores, Google service account and OAuth client JSON, the Google sign-in plist for iOS, and
 * single-line values (`otpauth://` seeds, database URLs, else tokens with the provider found by
 * prefix, Gitleaks rule or name). Anything else is a plain file. After that, `X_ACCESS_KEY_ID` and
 * `X_SECRET_ACCESS_KEY` token files join into one access key pair; certificate files in one folder
 * that share a certificate, or are named `cert`, `chain` and `fullchain`, join into one; and a PEM
 * private key joins the certificate whose public key it matches (`key-match.ts`). A key that can't
 * be read (encrypted) joins only by name: `site.key` with `site.crt`, `privkey.pem` with
 * `cert.pem`. A key left alone is a plain file, or a `signing-key` when its name says JWT or sign.
 *
 * Questions are what a file can't say about itself. Answer them with `answerQuestion`:
 *
 * | Question | When | Answer |
 * |---|---|---|
 * | `apple-purpose` | an Apple `.p8` key (one format, three uses) | an `ApplePurpose` id |
 * | `keystore` | a keystore (its passwords aren't inside it) | `{ storePassword, keyAlias?, keyPassword? }`, checked against the file |
 * | `password` | a `.p12`/`.pfx` bundle | the password, checked against the file |
 */
import { checkKeystore, keystoreFormat, readExpiry } from '../expiry';
import {
  bytesToHex,
  contains,
  parseJsonObject,
  pemBlocks,
  pemBodyEndingWith,
  stringProp,
  utf8,
} from '../expiry/bytes';
import { openPkcs12 } from '../expiry/keystore';
import { ENV_BUNDLE, kind } from '../kinds';
import { newId, type Environment, type ExpiresSource } from '../model';
import {
  describeSuggestion,
  provider,
  envPair,
  lowerFirst,
  recognizeName,
  recognizeValue,
  type Suggestion,
} from '../providers';
import { certificateDomains, humanize, parseOtpauth, plistString, shortClient } from './formats';
import { certificatePublicIds, privateKeyPublicId } from './key-match';

export interface DroppedFile {
  /** The file's name, or its path relative to a dropped folder (`certs/site.pem`). */
  name: string;
  bytes: Uint8Array;
}

export type ApplePurpose = 'app-store-connect' | 'push-notifications' | 'sign-in-with-apple';

export const APPLE_PURPOSES: readonly { id: ApplePurpose; label: string }[] = [
  { id: 'app-store-connect', label: 'App Store Connect key' },
  { id: 'push-notifications', label: 'Push notifications key' },
  { id: 'sign-in-with-apple', label: 'Sign in with Apple key' },
];

/** Something the file can't say about itself. `field` is the field the answer fills. */
export type Question =
  | { kind: 'apple-purpose'; field: 'purpose'; prompt: string; options: typeof APPLE_PURPOSES }
  | { kind: 'keystore'; field: 'store_password'; prompt: string }
  | { kind: 'password'; field: 'password'; prompt: string };

export type KeystoreAnswer = { storePassword: string; keyAlias?: string; keyPassword?: string };

export interface Candidate {
  /** A random id for the review list; not stored. */
  id: string;
  kind: string;
  name: string;
  provider?: string;
  providerCredential?: string;
  /** Other providers whose format also fits (`sk_live_`: Stripe and Clerk), to offer instead. */
  otherProviders: string[];
  /** The provider credential is safe to ship (a publishable key), so it may not need a vault. */
  public?: boolean;
  environment?: Environment;
  /** The file it came from (the first, when several joined), or "Pasted text". */
  source: string;
  sources: string[];
  /** How it was recognised, in plain words. */
  note: string;
  fields: Record<string, string>;
  files: Record<string, Uint8Array>;
  /** Env names that differ from the defaults, as `CredentialVersion.env`. */
  env: Record<string, string>;
  questions: Question[];
  expiresAt?: string;
  expiresSource?: ExpiresSource;
  /** SHA-256 over the source files' contents (attached files left out), to catch a repeat import. */
  fingerprint: string;
}

export interface Skipped {
  path: string;
  reason: string;
}

export interface RecognizeReport {
  candidates: Candidate[];
  skipped: Skipped[];
}

/** Larger files are skipped: credentials are small. */
export const MAX_FILE_BYTES = 1024 * 1024;
/** Longer single-line values aren't treated as tokens. */
const MAX_VALUE_LENGTH = 4096;
const PASTED = 'Pasted text';

const QUESTIONS = {
  applePurpose: {
    kind: 'apple-purpose',
    field: 'purpose',
    prompt: 'What is this Apple key for?',
    options: APPLE_PURPOSES,
  },
  keystore: {
    kind: 'keystore',
    field: 'store_password',
    prompt: 'Enter the keystore’s passwords. They aren’t stored in the file.',
  },
  password: {
    kind: 'password',
    field: 'password',
    prompt: 'Enter the bundle’s password. It isn’t stored in the file.',
  },
} as const satisfies Record<string, Question>;

/** Provider and credential ids recognition tags directly. A test checks each is in the catalog. */
export const TAGS = {
  apple: ['apple', 'p8-key'],
  googleServiceAccount: ['google-cloud', 'service-account'],
  firebaseAdmin: ['google-cloud', 'firebase-admin'],
  googleOauth: ['google-cloud', 'oauth-client'],
} as const;

/** DER encoding of the P-256 curve OID (1.2.840.10045.3.1.7), in every Apple `.p8` key. */
const P256_OID = [0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07];
/** Apple key ids, read from `AuthKey_<id>.p8`, are ten characters. */
const APPLE_KEY_ID_LENGTH = 10;
const APPLE_KEY_PREFIX = 'AuthKey_';
/** Let's Encrypt's certificate file stems: in one folder, they hold one certificate. */
const CERT_BUNDLE_STEMS = new Set(['cert', 'chain', 'fullchain']);
/** Let's Encrypt's key file stem, which goes with those. */
const KEY_BUNDLE_STEM = 'privkey';
/** A lone PEM key named like this is kept as a signing key. */
const SIGNING_KEY_NAME = /jwt|sign/i;
const LONE_KEY_NAME = 'Private key';
const DATABASE_SCHEMES = [
  'postgres://',
  'postgresql://',
  'mysql://',
  'mongodb://',
  'mongodb+srv://',
  'redis://',
  'rediss://',
];
const PUBLIC_KEY_SUFFIX = '.pub';
const SSH_CERT_SUFFIX = '-cert.pub';
const ACCESS_KEY_ID_SUFFIX = 'ACCESS_KEY_ID';
const SECRET_ACCESS_KEY_SUFFIX = 'SECRET_ACCESS_KEY';

/** What recognition reads from a path. */
interface PathParts {
  path: string;
  fileName: string;
  stem: string;
  ext: string;
  folder: string;
  parentName: string;
}

function parts(path: string): PathParts {
  const segments = path.split('/');
  const fileName = segments.at(-1) ?? path;
  const dot = fileName.lastIndexOf('.');
  const hasExt = dot > 0;
  return {
    path,
    fileName,
    stem: hasExt ? fileName.slice(0, dot) : fileName,
    ext: hasExt ? fileName.slice(dot + 1).toLowerCase() : '',
    folder: segments.slice(0, -1).join('/'),
    parentName: segments.at(-2) ?? '',
  };
}

function emptyCandidate(p: PathParts, bytes: Uint8Array): Candidate {
  return {
    id: newId(),
    kind: '',
    name: humanize(p.stem),
    otherProviders: [],
    source: p.path,
    sources: [p.path],
    note: '',
    fields: {},
    files: { [p.fileName]: bytes },
    env: {},
    questions: [],
    fingerprint: '',
  };
}

function tag(c: Candidate, providerId: string, credentialId?: string): void {
  c.provider = providerId;
  if (credentialId) c.providerCredential = credentialId;
  else delete c.providerCredential;
}

/** Takes the first suggestion and keeps the other providers as alternatives. */
function suggest(c: Candidate, suggestions: readonly Suggestion[]): void {
  const [first, ...rest] = suggestions;
  if (!first) return;
  tag(c, first.provider.id, first.credential?.id);
  if (first.environment) c.environment = first.environment;
  if (first.credential?.public) c.public = true;
  c.otherProviders = [
    ...new Set(rest.map((s) => s.provider.id).filter((id) => id !== first.provider.id)),
  ];
}

/** Suggests the provider a vendor-owned kind implies (`apple.p8` → Apple), if none is set. */
function implyProvider(c: Candidate): void {
  if (c.provider) return;
  const implied = kind(c.kind)?.impliedProvider;
  if (!implied) return;
  const fits = provider(implied)?.credentials.filter((x) => x.shape === c.kind) ?? [];
  tag(c, implied, fits.length === 1 ? fits[0]?.id : undefined);
}

/** Reads the expiry date the same way editing does. Leaves it unset when nothing can be read yet. */
async function fillExpiry(c: Candidate): Promise<void> {
  const result = await readExpiry(c.kind, c.fields, c.files);
  if (result.ok) {
    c.expiresAt = result.date.toISOString();
    c.expiresSource = result.source;
  }
}

/** Everything one pass knows: all the files, so siblings (`.pub`) can be found. */
interface Context {
  byPath: Map<string, Uint8Array>;
  /** Files used by another candidate (an attached `.pub`), so they aren't recognised again. */
  consumed: Set<string>;
  /** Attached files per candidate id, kept out of the fingerprint. */
  attached: Map<string, Set<string>>;
  /** Lone PEM private key candidates and their text, for pairing with certificates. */
  pemKeys: Map<Candidate, string>;
}

function attach(ctx: Context, c: Candidate, path: string): void {
  const bytes = ctx.byPath.get(path);
  if (!bytes) return;
  c.files[parts(path).fileName] = bytes;
  c.sources.push(path);
  ctx.consumed.add(path);
  const set = ctx.attached.get(c.id) ?? new Set<string>();
  set.add(path);
  ctx.attached.set(c.id, set);
}

function isSshPrivateKey(p: PathParts, text: string | undefined): boolean {
  if (!text) return false;
  if (text.includes('-----BEGIN OPENSSH PRIVATE KEY-----')) return true;
  return (p.stem.startsWith('id_') || p.parentName === '.ssh') && text.includes('PRIVATE KEY-----');
}

/** Makes `c` the one credential a pair of env lines is (client id and secret), if they are. */
function asPair(c: Candidate, entries: readonly { key: string; value: string }[]): boolean {
  const pair = envPair(entries);
  if (!pair) return false;
  c.kind = pair.kind;
  c.fields = pair.fields;
  c.env = pair.env;
  if (pair.provider) tag(c, pair.provider.id, pair.credential?.id);
  if (pair.environment) c.environment = pair.environment;
  c.name = pair.provider
    ? `${pair.provider.name} ${lowerFirst(pair.credential?.label ?? 'client')}`
    : humanize(entries[0]?.key.replace(/_(CLIENT_)?(ID|SECRET)$/, '') ?? '');
  c.note = 'two variables that make one credential';
  return true;
}

/** Recognises one file, adding a candidate or a skip. */
async function recognizeOne(
  ctx: Context,
  p: PathParts,
  bytes: Uint8Array,
  report: RecognizeReport,
): Promise<void> {
  const text = utf8(bytes);
  const c = emptyCandidate(p, bytes);
  const push = () => report.candidates.push(c);

  if (isSshPrivateKey(p, text)) {
    c.kind = 'ssh.key';
    c.name = `SSH key ${p.fileName}`;
    const der = text ? pemBodyEndingWith(text, 'OPENSSH PRIVATE KEY') : undefined;
    const bcrypt = [...new TextEncoder().encode('bcrypt')];
    const protectedKey =
      (der !== undefined && contains(der, bcrypt)) || Boolean(text?.includes('ENCRYPTED'));
    c.note = protectedKey
      ? 'SSH private key, protected by a passphrase'
      : 'SSH private key with no passphrase';
    attach(ctx, c, `${p.path}${PUBLIC_KEY_SUFFIX}`);
    attach(ctx, c, `${p.path}${SSH_CERT_SUFFIX}`);
    await fillExpiry(c);
    return void push();
  }
  if (text && /^(ssh-|ecdsa-sha2-|sk-)/.test(text)) {
    report.skipped.push({
      path: p.path,
      reason: 'Public keys aren’t secret, so Keys doesn’t keep them on their own',
    });
    return;
  }

  if (text?.includes('-----BEGIN CERTIFICATE-----')) {
    const domains = certificateDomains(text);
    if (domains) {
      c.kind = 'tls.certificate';
      c.name = `Certificate ${domains[0] ?? p.stem}`;
      c.fields.domains = domains.join(', ');
      c.note = text.includes('PRIVATE KEY-----')
        ? 'certificate and its private key'
        : 'certificate';
      await fillExpiry(c);
      return void push();
    }
  }

  if (text?.includes('-----BEGIN PGP PRIVATE KEY BLOCK-----')) {
    c.kind = 'gpg.key';
    c.name = `GPG key ${p.stem}`;
    c.note = 'OpenPGP secret key';
    await fillExpiry(c);
    return void push();
  }
  if (text?.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')) {
    report.skipped.push({
      path: p.path,
      reason: 'Public keys aren’t secret, so Keys doesn’t keep them on their own',
    });
    return;
  }

  if (text?.includes('kind: Config') && text.includes('clusters:')) {
    c.kind = 'kubeconfig';
    c.name = `kubeconfig ${p.fileName}`;
    c.note = 'Kubernetes config with cluster credentials';
    return void push();
  }

  if (p.fileName.startsWith('.env') || p.ext === 'env') {
    const entries = parseDotenv(text ?? '');
    if (!entries.length) {
      report.skipped.push({ path: p.path, reason: 'an .env file with no KEY=VALUE lines' });
      return;
    }
    if (asPair(c, entries)) return void push();
    c.kind = ENV_BUNDLE;
    c.name = `${p.parentName} ${p.fileName}`.trim();
    c.note = `${entries.length} variables`;
    c.fields = Object.fromEntries(entries.map((e) => [e.key, e.value]));
    c.files = {};
    return void push();
  }

  if (p.ext === 'p12' || p.ext === 'pfx') {
    c.kind = 'pkcs12';
    c.name = `Certificate bundle ${p.stem}`;
    c.note = 'PKCS12 bundle; its password isn’t stored inside it';
    c.questions.push(QUESTIONS.password);
    return void push();
  }

  const keyDer = text ? pemBodyEndingWith(text, 'PRIVATE KEY') : undefined;
  if (keyDer) {
    // P-256 keys are everywhere; only .p8 files and AuthKey_ names are Apple keys.
    if (contains(keyDer, P256_OID) && (p.ext === 'p8' || p.stem.startsWith(APPLE_KEY_PREFIX))) {
      c.kind = 'apple.p8';
      tag(c, ...TAGS.apple);
      const keyId = p.stem.startsWith(APPLE_KEY_PREFIX)
        ? p.stem.slice(APPLE_KEY_PREFIX.length)
        : '';
      if (keyId.length === APPLE_KEY_ID_LENGTH) {
        c.name = `Apple key ${keyId}`;
        c.fields.key_id = keyId;
        c.note = 'P-256 private key; key ID read from the file name';
      } else {
        c.note = 'P-256 private key';
      }
      c.questions.push(QUESTIONS.applePurpose);
    } else {
      loneKey(c, p);
      if (text) ctx.pemKeys.set(c, text);
    }
    return void push();
  }

  if (p.ext === 'jks' || p.ext === 'keystore') {
    const format = keystoreFormat(bytes);
    if (!format) {
      report.skipped.push({ path: p.path, reason: 'named like a keystore but isn’t one' });
      return;
    }
    c.kind = 'android.keystore';
    c.fields.format = format;
    c.note = `${format} keystore; passwords aren’t stored inside it`;
    c.questions.push(QUESTIONS.keystore);
    await fillExpiry(c);
    return void push();
  }

  if (p.ext === 'json' && text) {
    if (recognizeJson(c, text)) return void push();
    if (isFirebaseAppConfig(text)) {
      report.skipped.push({
        path: p.path,
        reason: 'Firebase app config. It ships inside the app, so it isn’t a secret',
      });
      return;
    }
  }

  if (p.ext === 'plist' && text) {
    const clientId = plistString(text, 'CLIENT_ID');
    if (clientId) {
      c.kind = 'oauth-client';
      tag(c, ...TAGS.googleOauth);
      c.name = `Google OAuth client ${shortClient(clientId)}`;
      c.fields.client_id = clientId;
      c.fields.platform = 'iOS';
      const bundle = plistString(text, 'BUNDLE_ID');
      if (bundle) c.fields.bundle_id = bundle;
      c.note = 'Google sign-in config for iOS';
      return void push();
    }
  }

  const value = text?.trim();
  if (value && !/\s/.test(value) && value.length < MAX_VALUE_LENGTH) {
    c.files = {};
    await recognizeSingleValue(c, value, p.stem);
    return void push();
  }

  c.kind = 'generic.file';
  c.note = 'not recognised; can be kept as a plain file';
  push();
}

function isFirebaseAppConfig(text: string): boolean {
  const v = parseJsonObject(text);
  return v !== undefined && 'project_info' in v && 'client' in v;
}

/** Google service account keys and OAuth client files. */
function recognizeJson(c: Candidate, text: string): boolean {
  const v = parseJsonObject(text);
  if (!v) return false;
  if (v.type === 'service_account') {
    const project = stringProp(v, 'project_id') ?? 'unknown project';
    const firebase = (stringProp(v, 'client_email') ?? '').includes('firebase-adminsdk');
    c.kind = 'gcp.service-account';
    const [providerId, credentialId] = firebase ? TAGS.firebaseAdmin : TAGS.googleServiceAccount;
    tag(c, providerId, credentialId);
    c.name = firebase
      ? `Firebase admin account (${project})`
      : `Google service account (${project})`;
    for (const key of ['project_id', 'client_email', 'private_key_id']) {
      const value = stringProp(v, key);
      if (value) c.fields[key] = value;
    }
    c.note = 'Google service account key';
    return true;
  }
  for (const platform of ['installed', 'web'] as const) {
    const client = v[platform];
    const clientId = stringProp(client, 'client_id');
    if (!clientId) continue;
    c.kind = 'oauth-client';
    tag(c, ...TAGS.googleOauth);
    c.name = `Google OAuth client ${shortClient(clientId)}`;
    c.fields.client_id = clientId;
    c.fields.platform = platform === 'web' ? 'web' : 'installed app';
    const secret = stringProp(client, 'client_secret');
    if (secret) c.fields.client_secret = secret;
    c.note = 'Google OAuth client file';
    return true;
  }
  return false;
}

/** A one-time code seed, a database URL, or a token with its provider. */
async function recognizeSingleValue(c: Candidate, value: string, nameHint: string): Promise<void> {
  const totp = parseOtpauth(value);
  if (totp) {
    c.kind = 'totp';
    if (totp.issuer) c.name = totp.account ? `${totp.issuer} (${totp.account})` : totp.issuer;
    const { seed, ...rest } = totp;
    c.fields = { seed, ...rest };
    c.note = 'one-time code seed (otpauth link)';
    return;
  }
  if (DATABASE_SCHEMES.some((s) => value.startsWith(s))) {
    c.kind = 'database.url';
    c.fields.url = value;
    c.note = 'database connection URL';
    suggest(
      c,
      recognizeValue(value, nameHint).filter((s) => s.credential?.shape === 'database.url'),
    );
    return;
  }
  c.kind = 'token';
  c.fields.value = value;
  const suggestions = recognizeValue(value, nameHint);
  const how = suggestions[0]?.how;
  c.note =
    how?.type === 'prefix'
      ? 'recognised by its prefix'
      : how?.type === 'gitleaks'
        ? `recognised by Gitleaks rule ${how.rule}`
        : how?.type === 'regex'
          ? 'recognised by its format'
          : how
            ? 'provider guessed from the name'
            : 'single-line secret; provider unknown';
  suggest(c, suggestions);
  await fillExpiry(c);
}

/** The file stem in upper case, for access key pairing. */
const upperStem = (c: Candidate) => parts(c.source).stem.toUpperCase();

/** Joins `X_ACCESS_KEY_ID` and `X_SECRET_ACCESS_KEY` token files into one access key pair. */
function pairAccessKeys(report: RecognizeReport): void {
  const remove = new Set<Candidate>();
  for (const idCandidate of report.candidates) {
    if (idCandidate.kind !== 'token' || !upperStem(idCandidate).endsWith(ACCESS_KEY_ID_SUFFIX))
      continue;
    const prefix = upperStem(idCandidate).slice(0, -ACCESS_KEY_ID_SUFFIX.length);
    const secret = report.candidates.find(
      (x) =>
        x.kind === 'token' &&
        !remove.has(x) &&
        upperStem(x) === `${prefix}${SECRET_ACCESS_KEY_SUFFIX}`,
    );
    if (!secret) continue;
    idCandidate.kind = 'access-key';
    idCandidate.name = `${humanize(prefix.replace(/_+$/, ''))} keys`;
    idCandidate.fields = {
      access_key_id: idCandidate.fields.value ?? '',
      secret_access_key: secret.fields.value ?? '',
    };
    idCandidate.sources.push(...secret.sources);
    idCandidate.note = 'two files joined into one access key pair';
    delete idCandidate.provider;
    delete idCandidate.providerCredential;
    delete idCandidate.environment;
    delete idCandidate.public;
    delete idCandidate.expiresAt;
    delete idCandidate.expiresSource;
    idCandidate.otherProviders = [];
    suggest(idCandidate, recognizeName(prefix, 'access-key'));
    remove.add(secret);
  }
  report.candidates = report.candidates.filter((c) => !remove.has(c));
}

const loneKeyName = (p: PathParts) => `${LONE_KEY_NAME} ${p.fileName}`;

/** A PEM private key with no certificate: a plain file, or a signing key when its name says so. */
function loneKey(c: Candidate, p: PathParts): void {
  c.name = loneKeyName(p);
  if (SIGNING_KEY_NAME.test(p.stem)) {
    c.kind = 'signing-key';
    c.note = 'PEM private key, named like a signing key';
  } else {
    c.kind = 'generic.file';
    c.note = 'PEM private key with no matching certificate';
  }
}

const textAt = (ctx: Context, path: string) => utf8(ctx.byPath.get(path) ?? new Uint8Array()) ?? '';
const stemOf = (path: string) => parts(path).stem.toLowerCase();

interface CertFile {
  c: Candidate;
  folder: string;
  stem: string;
  /** Each certificate in the file, as hex DER, in order. */
  ders: string[];
}

/** The file to name a joined certificate after: not one whose first certificate is another's chain. */
function primaryOf(group: CertFile[]): CertFile {
  const rank = (f: CertFile) =>
    Number(group.some((o) => o !== f && o.ders.indexOf(f.ders[0] ?? '') > 0)) +
    Number(f.stem === 'chain');
  return group.reduce((best, f) => (rank(f) < rank(best) ? f : best));
}

/**
 * Joins certificate files in one folder that hold one certificate: they share a certificate
 * (`cert.pem` is the start of `fullchain.pem`), or they're Let's Encrypt's `cert`, `chain` and
 * `fullchain`. The date is read again across all of them.
 */
async function joinCertificateFiles(report: RecognizeReport, ctx: Context): Promise<void> {
  let groups: CertFile[][] = [];
  for (const c of report.candidates) {
    if (c.kind !== 'tls.certificate') continue;
    const p = parts(c.source);
    const f: CertFile = {
      c,
      folder: p.folder,
      stem: p.stem.toLowerCase(),
      ders: pemBlocks(textAt(ctx, c.source), 'CERTIFICATE').map(bytesToHex),
    };
    const belongs = (o: CertFile) =>
      o.folder === f.folder &&
      ((CERT_BUNDLE_STEMS.has(o.stem) && CERT_BUNDLE_STEMS.has(f.stem)) ||
        o.ders.some((d) => f.ders.includes(d)));
    const joined = groups.filter((g) => g.some(belongs));
    groups = [...groups.filter((g) => !joined.includes(g)), [...joined.flat(), f]];
  }
  const remove = new Set<Candidate>();
  await Promise.all(
    groups
      .filter((g) => g.length > 1)
      .map(async (group) => {
        const { c } = primaryOf(group);
        for (const { c: other } of group) {
          if (other === c) continue;
          Object.assign(c.files, other.files);
          c.sources.push(...other.sources);
          remove.add(other);
        }
        c.note = group.some((f) => f.c.note.includes('private key'))
          ? 'certificate, chain and private key'
          : `certificate and chain, from ${group.length} files`;
        await fillExpiry(c);
      }),
  );
  report.candidates = report.candidates.filter((c) => !remove.has(c));
}

/** The key's name says it goes with the certificate: `site.key` and `site.crt`, `privkey.pem` and `cert.pem`. */
function namedForCertificate(cert: Candidate, keyPath: string): boolean {
  const key = parts(keyPath);
  const stem = key.stem.toLowerCase();
  return cert.sources.some(
    (s) =>
      parts(s).folder === key.folder &&
      (stemOf(s) === stem || (stem === KEY_BUNDLE_STEM && CERT_BUNDLE_STEMS.has(stemOf(s)))),
  );
}

/**
 * Joins each lone PEM private key into the certificate whose public key it matches, preferring
 * one in the same folder and with a matching name. A key that can't be read joins only by name;
 * a key that reads but matches nothing is never joined.
 */
async function pairCertificatesWithKeys(report: RecognizeReport, ctx: Context): Promise<void> {
  const certs = report.candidates.filter(
    (c) => c.kind === 'tls.certificate' && !c.note.includes('private key'),
  );
  if (!certs.length || !ctx.pemKeys.size) return;
  const certIds = new Map(
    await Promise.all(
      certs.map(
        async (c) =>
          [
            c,
            new Set(
              (
                await Promise.all(c.sources.map((s) => certificatePublicIds(textAt(ctx, s))))
              ).flat(),
            ),
          ] as const,
      ),
    ),
  );
  const keys = await Promise.all(
    [...ctx.pemKeys].map(async ([key, text]) => ({ key, id: await privateKeyPublicId(text) })),
  );
  const taken = new Set<Candidate>();
  const remove = new Set<Candidate>();
  for (const { key, id } of keys) {
    const keyPath = key.source;
    const fileName = parts(keyPath).fileName;
    const score = (c: Candidate) =>
      Number(c.sources.some((s) => parts(s).folder === parts(keyPath).folder)) +
      Number(namedForCertificate(c, keyPath));
    const cert = certs
      .filter(
        (c) =>
          !taken.has(c) &&
          !(fileName in c.files) &&
          (id ? certIds.get(c)?.has(id) : namedForCertificate(c, keyPath)),
      )
      .toSorted((a, b) => score(b) - score(a))[0];
    if (!cert) continue;
    const chain = cert.sources.length > 1;
    Object.assign(cert.files, key.files);
    cert.sources.push(...key.sources);
    cert.note = !id
      ? 'certificate and its private key, joined by name; the key couldn’t be checked'
      : chain
        ? 'certificate, chain and private key, checked to match'
        : 'certificate and its private key, checked to match';
    taken.add(cert);
    remove.add(key);
  }
  report.candidates = report.candidates.filter((c) => !remove.has(c));
}

/** Two candidates with one name get " 2", " 3"… */
function dedupeNames(candidates: Candidate[]): void {
  const seen = new Map<string, number>();
  for (const c of candidates) {
    const key = c.name.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    if (n > 1) c.name = `${c.name} ${n}`;
  }
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()));
}

async function fingerprint(c: Candidate, ctx: Context): Promise<string> {
  const attached = ctx.attached.get(c.id) ?? new Set<string>();
  const hashes: string[] = [];
  for (const path of c.sources) {
    const bytes = ctx.byPath.get(path);
    if (bytes && !attached.has(path)) hashes.push(bytesToHex(await sha256(bytes)));
  }
  hashes.sort();
  return bytesToHex(await sha256(new TextEncoder().encode(hashes.join(''))));
}

const isKeyEntry = ([path, bytes]: [string, Uint8Array]) =>
  isSshPrivateKey(parts(path), utf8(bytes));

/** Recognises dropped files and folders (already flattened to relative paths), with skips. */
export async function recognizeFilesReport(
  files: readonly DroppedFile[],
): Promise<RecognizeReport> {
  const report: RecognizeReport = { candidates: [], skipped: [] };
  const ctx: Context = {
    byPath: new Map(),
    consumed: new Set(),
    attached: new Map(),
    pemKeys: new Map(),
  };
  for (const file of files) {
    if (ctx.byPath.has(file.name)) continue;
    if (file.bytes.length > MAX_FILE_BYTES) {
      report.skipped.push({
        path: file.name,
        reason: 'larger than 1 MB, so probably not a credential',
      });
      continue;
    }
    ctx.byPath.set(file.name, file.bytes);
  }
  // Private keys first, so their `.pub` and `-cert.pub` attach instead of being skipped.
  const entries = [...ctx.byPath];
  // Files are read one at a time: an SSH key consumes its `.pub` before that file's turn comes.
  for (const [path, bytes] of [
    ...entries.filter(isKeyEntry),
    ...entries.filter((e) => !isKeyEntry(e)),
  ]) {
    if (ctx.consumed.has(path)) continue;
    // oxlint-disable-next-line no-await-in-loop
    await recognizeOne(ctx, parts(path), bytes, report);
  }
  pairAccessKeys(report);
  await joinCertificateFiles(report, ctx);
  await pairCertificatesWithKeys(report, ctx);
  report.candidates.forEach(implyProvider);
  dedupeNames(report.candidates);
  await Promise.all(
    report.candidates.map(async (c) => {
      c.fingerprint = await fingerprint(c, ctx);
    }),
  );
  report.skipped = report.skipped.filter((s) => !ctx.consumed.has(s.path));
  return report;
}

/** Recognises dropped files and folders (already flattened to relative paths). */
export async function recognizeFiles(files: readonly DroppedFile[]): Promise<Candidate[]> {
  return (await recognizeFilesReport(files)).candidates;
}

const ENV_LINE = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=/;

/** The file name pasted text is kept under, for kinds that keep a file. */
function pastedFileName(text: string): string {
  if (text.includes('-----BEGIN CERTIFICATE-----')) return 'certificate.pem';
  if (text.includes('-----BEGIN PGP')) return 'key.asc';
  if (text.includes('-----BEGIN OPENSSH PRIVATE KEY-----')) return 'id_ssh';
  if (text.includes('PRIVATE KEY-----')) return 'private-key.pem';
  if (text.includes('kind: Config')) return 'kubeconfig';
  if (text.trimStart().startsWith('<?xml') || text.includes('<plist'))
    return 'GoogleService-Info.plist';
  if (parseJsonObject(text)) return 'credentials.json';
  return 'pasted.txt';
}

/**
 * Recognises pasted text. `.env` lines become an `env.bundle` (or, for a single `KEY=value`, that
 * value named after its key); anything else is recognised as a file would be.
 */
export async function recognizeText(text: string): Promise<Candidate[]> {
  const firstLine = text.split('\n').find((l) => l.trim() && !l.trim().startsWith('#')) ?? '';
  const pem = text.includes('-----BEGIN');
  if (!pem && ENV_LINE.test(firstLine)) {
    const entries = parseDotenv(text);
    const [only] = entries;
    if (entries.length === 1 && only) return [await singleEnvLine(only.key, only.value)];
    if (entries.length > 1) {
      const c = emptyCandidate(parts(PASTED), new Uint8Array());
      if (asPair(c, entries)) {
        c.fingerprint = await fingerprintText(text);
        return [c];
      }
      c.kind = ENV_BUNDLE;
      c.name = '.env';
      c.note = `${entries.length} variables`;
      c.fields = Object.fromEntries(entries.map((e) => [e.key, e.value]));
      c.files = {};
      c.fingerprint = await fingerprintText(text);
      return [c];
    }
  }
  const value = text.trim();
  if (!value) return [];
  const bytes = new TextEncoder().encode(value.includes('\n') ? `${value}\n` : value);
  const name = pastedFileName(value);
  const report = await recognizeFilesReport([{ name, bytes }]);
  for (const c of report.candidates) {
    c.source = PASTED;
    c.sources = [PASTED];
    if (c.name === loneKeyName(parts(name))) c.name = LONE_KEY_NAME;
    if (
      c.kind === 'token' ||
      c.kind === 'database.url' ||
      c.kind === 'totp' ||
      c.kind === 'generic.file'
    ) {
      if (c.name === humanize(parts(name).stem)) c.name = defaultName(c);
    }
  }
  return report.candidates;
}

/** A name for a pasted value with no file name: the provider credential, else the kind. */
function defaultName(c: Candidate): string {
  if (c.provider) {
    const p = provider(c.provider);
    const credential = p?.credentials.find((x) => x.id === c.providerCredential);
    if (p)
      return describeSuggestion(
        credential
          ? { provider: p, credential, how: { type: 'name-word' } }
          : { provider: p, how: { type: 'name-word' } },
      );
  }
  return kind(c.kind)?.label ?? c.kind;
}

async function fingerprintText(text: string): Promise<string> {
  return bytesToHex(await sha256(new TextEncoder().encode(text)));
}

/** `STRIPE_KEY=sk_live_…` pasted alone: the value, named after its key, keeping the key as its env name. */
async function singleEnvLine(key: string, value: string): Promise<Candidate> {
  const c = emptyCandidate(parts(PASTED), new Uint8Array());
  c.files = {};
  c.name = humanize(key);
  await recognizeSingleValue(c, value, key);
  if (c.kind === 'token' && !c.provider) suggest(c, recognizeName(key, 'token'));
  const main = kind(c.kind)?.mainSecret;
  if (main) {
    const computed = envPlan({
      kind: c.kind,
      name: c.name,
      fields: c.fields,
      files: {},
      env: {},
      ...providerOf(c),
    }).names.find((n) => n.field === main);
    if (computed?.name !== key) c.env = { [main]: key };
  }
  c.fingerprint = await fingerprintText(`${key}=${value}`);
  return c;
}

function providerOf(c: Candidate): { provider?: string; providerCredential?: string } {
  const out: { provider?: string; providerCredential?: string } = {};
  if (c.provider) out.provider = c.provider;
  if (c.providerCredential) out.providerCredential = c.providerCredential;
  return out;
}

/** Why an answer wasn't accepted. `message` is the sentence to show; it never holds a value. */
export class AnswerError extends Error {
  override name = 'AnswerError';
}

const WRONG_PASSWORD = 'That password doesn’t open this file.';
const WRONG_KEY_PASSWORD = 'The key password doesn’t open the key.';

/**
 * Answers one of a candidate's questions and returns the updated candidate (a copy). Passwords
 * are checked against the file first: a wrong one rejects with an `AnswerError`. Answering a
 * keystore or bundle password reads the expiry date.
 */
export async function answerQuestion(
  candidate: Candidate,
  question: Question,
  answer: string | KeystoreAnswer,
): Promise<Candidate> {
  const c: Candidate = {
    ...candidate,
    fields: { ...candidate.fields },
    files: { ...candidate.files },
    questions: candidate.questions.filter((q) => q.kind !== question.kind),
  };
  const file = Object.values(c.files)[0];
  switch (question.kind) {
    case 'apple-purpose': {
      const purpose = APPLE_PURPOSES.find((x) => x.id === answer);
      if (!purpose) throw new AnswerError('Pick what the key is for.');
      c.fields.purpose = purpose.id;
      if (c.fields.key_id) c.name = `${purpose.label} ${c.fields.key_id}`;
      break;
    }
    case 'password': {
      if (typeof answer !== 'string') throw new AnswerError('Enter the password.');
      if (file) {
        const opened = await openPkcs12(file, answer);
        if (opened.result === 'wrong-password') throw new AnswerError(WRONG_PASSWORD);
      }
      c.fields.password = answer;
      await fillExpiry(c);
      break;
    }
    case 'keystore': {
      if (typeof answer === 'string') throw new AnswerError('Enter the store password.');
      let alias = answer.keyAlias;
      if (file) {
        const check = await checkKeystore(file, answer.storePassword, answer.keyPassword);
        if (check.result === 'wrong-password') throw new AnswerError(WRONG_PASSWORD);
        if (check.result === 'wrong-key-password') throw new AnswerError(WRONG_KEY_PASSWORD);
        if (check.result === 'opens' && !alias && check.aliases.length === 1)
          alias = check.aliases[0];
      }
      c.fields.store_password = answer.storePassword;
      if (alias) c.fields.key_alias = alias;
      if (answer.keyPassword) c.fields.key_password = answer.keyPassword;
      await fillExpiry(c);
      break;
    }
  }
  return c;
}
