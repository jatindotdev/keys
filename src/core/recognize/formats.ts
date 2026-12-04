/**
 * Small format readers recognition needs: otpauth links, plist strings, certificate names and
 * name tidying. Pure and synchronous.
 */
import * as pkijs from 'pkijs';

import { pemBlocks, toArrayBuffer } from '../expiry/bytes';

const OID_SUBJECT_ALT_NAME = '2.5.29.17';
const OID_COMMON_NAME = '2.5.4.3';
/** GeneralName's tag for a DNS name (RFC 5280). */
const GENERAL_NAME_DNS = 2;

/** Words `humanize` keeps in their own casing. */
const SPECIAL_WORDS: Readonly<Record<string, string>> = {
  API: 'API',
  R2: 'R2',
  AWS: 'AWS',
  GCP: 'GCP',
  EAS: 'EAS',
  URL: 'URL',
  ID: 'ID',
  CI: 'CI',
  SSH: 'SSH',
  TLS: 'TLS',
  OAUTH: 'OAuth',
  GITHUB: 'GitHub',
  IOS: 'iOS',
};

/** `SENTRY_AUTH_TOKEN` → `Sentry auth token`, keeping acronyms and brand casing. */
export function humanize(stem: string): string {
  const words = stem
    .split(/[_\-. ]/)
    .filter(Boolean)
    .map((w, i) => {
      const special = SPECIAL_WORDS[w.toUpperCase()];
      if (special) return special;
      const lower = w.toLowerCase();
      return i === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    });
  return words.length ? words.join(' ') : stem;
}

/** Characters of a Google OAuth client id shown in its name. */
const SHORT_CLIENT_CHARS = 4;
const SHORT_CLIENT_FALLBACK_CHARS = 8;

/** `131598660843-4u6hhbvs….apps.googleusercontent.com` → `4u6h`. */
export function shortClient(id: string): string {
  const second = id.split('-')[1];
  return second === undefined
    ? id.slice(0, SHORT_CLIENT_FALLBACK_CHARS)
    : second.slice(0, SHORT_CLIENT_CHARS);
}

export interface OtpAuth {
  seed: string;
  issuer?: string;
  account?: string;
  digits?: string;
  period?: string;
  algorithm?: string;
}

/** `otpauth://totp/Issuer:account?secret=…&issuer=…` (or `hotp`). */
export function parseOtpauth(value: string): OtpAuth | undefined {
  const match = /^otpauth:\/\/(?:totp|hotp)\/([^?]*)\?(.*)$/i.exec(value);
  if (!match) return undefined;
  const params = new URLSearchParams(match[2]);
  const seed = params.get('secret');
  if (!seed) return undefined;
  let label: string;
  try {
    label = decodeURIComponent(match[1] ?? '');
  } catch {
    label = match[1] ?? '';
  }
  const colon = label.indexOf(':');
  const labelIssuer = colon >= 0 ? label.slice(0, colon).trim() : undefined;
  const account = colon >= 0 ? label.slice(colon + 1).trim() : label.trim() || undefined;
  const out: OtpAuth = { seed };
  const issuer = params.get('issuer') ?? labelIssuer;
  if (issuer) out.issuer = issuer;
  if (account) out.account = account;
  for (const key of ['digits', 'period', 'algorithm'] as const) {
    const v = params.get(key);
    if (v) out[key] = v;
  }
  return out;
}

/** The string after `<key>KEY</key>` in an XML plist. */
export function plistString(text: string, key: string): string | undefined {
  const at = text.indexOf(`<key>${key}</key>`);
  if (at < 0) return undefined;
  const match = /^\s*<string>([\s\S]*?)<\/string>/.exec(
    text.slice(at + `<key>${key}</key>`.length),
  );
  return match?.[1]?.trim();
}

/** The first certificate's DNS names, or its common name when it has none. Undefined when unreadable. */
export function certificateDomains(text: string): string[] | undefined {
  const der = pemBlocks(text, 'CERTIFICATE')[0];
  if (!der) return undefined;
  try {
    const cert = pkijs.Certificate.fromBER(toArrayBuffer(der));
    const san = cert.extensions?.find((e) => e.extnID === OID_SUBJECT_ALT_NAME)
      ?.parsedValue as unknown;
    const dns =
      san instanceof pkijs.AltName
        ? san.altNames.filter((n) => n.type === GENERAL_NAME_DNS).map((n) => String(n.value))
        : [];
    if (dns.length) return dns;
    const cn = cert.subject.typesAndValues.find((t) => t.type === OID_COMMON_NAME)?.value.valueBlock
      .value as unknown;
    return typeof cn === 'string' ? [cn] : [];
  } catch {
    return undefined;
  }
}
