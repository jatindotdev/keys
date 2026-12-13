/**
 * Which logo stands for a credential. Pure, shared by the web and the CLI. The bundled
 * files are `public/logos/`, built by `scripts/build-logos.ts`, which also writes the
 * manifest; a provider without one (Postmark, Doppler) keeps the kind's glyph.
 */
import { isSecretField } from '../kinds';
import type { CredentialVersion, CustomKind } from '../model';
import { consoleUrl } from '../providers';
import manifest from './manifest.json';

export interface BundledLogo {
  /** The provider id the logo belongs to. */
  id: string;
  /** Path on this origin. */
  src: string;
  /** A variant for the dark look, where the mark needs one. */
  darkSrc?: string;
  /** Needs a white plate under it in the dark look. */
  plate?: boolean;
}

interface Entry {
  dark: boolean;
  plate?: boolean;
  domains: string[];
}

const LOGOS = new Map<string, Entry>(Object.entries(manifest));

/** The fields a credential's website can be in, best first. */
const WEBSITE_FIELDS = ['url', 'website', 'product_url', 'host'] as const;

/** Kinds whose `host` is a mail or other server, not a website. */
const SERVER_HOST_KINDS = new Set(['smtp']);

export type Website = Pick<CredentialVersion, 'kind' | 'fields'>;

/** The host name in a URL or bare host, or undefined for anything else (and IP addresses). */
export function hostOf(value: string): string | undefined {
  const text = value.trim();
  if (!text || /\s/.test(text)) return undefined;
  try {
    const url = new URL(text.includes('://') ? text : `https://${text}`);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    return /\.[a-z][a-z0-9-]*$/.test(host) ? host : undefined;
  } catch {
    return undefined;
  }
}

/** The credential's website host, from a field that isn't secret. */
export function websiteHost(v: Website, customKinds?: readonly CustomKind[]): string | undefined {
  for (const key of WEBSITE_FIELDS) {
    if (key === 'host' && SERVER_HOST_KINDS.has(v.kind)) continue;
    const value = v.fields[key];
    if (!value || isSecretField(v.kind, key, customKinds)) continue;
    const host = hostOf(value);
    if (host) return host;
  }
  return undefined;
}

function logo(id: string): BundledLogo | undefined {
  const entry = LOGOS.get(id);
  if (!entry) return undefined;
  const found: BundledLogo = { id, src: `/logos/${id}.svg` };
  if (entry.dark) found.darkSrc = `/logos/${id}.dark.svg`;
  if (entry.plate) found.plate = true;
  return found;
}

/** The provider whose own domain `host` is, or is under. */
function providerAt(host: string): string | undefined {
  for (const [id, entry] of LOGOS) {
    if (entry.domains.some((d) => host === d || host.endsWith(`.${d}`))) return id;
  }
  return undefined;
}

/** The bundled logo for a credential: its provider's, else the one its website belongs to. */
export function bundledLogo(
  v: Website & Pick<CredentialVersion, 'provider'>,
  customKinds?: readonly CustomKind[],
): BundledLogo | undefined {
  const own = v.provider ? logo(v.provider) : undefined;
  if (own) return own;
  const host = websiteHost(v, customKinds);
  const id = host ? providerAt(host) : undefined;
  return id ? logo(id) : undefined;
}

/**
 * The host to ask for an icon when there's no bundled logo: the credential's website,
 * else its provider's console.
 */
export function iconHost(
  v: Website & Pick<CredentialVersion, 'provider'>,
  customKinds?: readonly CustomKind[],
): string | undefined {
  return websiteHost(v, customKinds) ?? hostOf(consoleUrl(v.provider) ?? '');
}
