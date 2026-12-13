/**
 * Builds the bundled provider logos: one SVG per provider in `public/logos/` (plus
 * `<id>.dark.svg` where the brand has a variant for dark ground) and the manifest
 * `src/core/logos/manifest.json`. Run with `node scripts/build-logos.ts` and commit
 * the output. It downloads from pinned versions of the three sources; the app
 * itself loads the files from its own origin.
 *
 * Sources, best colour first: svgl (official brand colours, MIT repo),
 * gilbarbara/logos (`@iconify-json/logos`, CC0-1.0) and Simple Icons (CC0-1.0,
 * one colour, the brand's own). The marks stay their owners' trademarks and are
 * used only to name the service a credential belongs to.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SVGL_COMMIT = '69f2cee92685f6e933ac7b1d9c9ba81c56568ca2';
const ICONIFY_LOGOS = '1.2.21';
const SIMPLE_ICONS = '16.41.0';

const SVGL = `https://raw.githubusercontent.com/pheralb/svgl/${SVGL_COMMIT}/static/library/`;
const CDN = 'https://cdn.jsdelivr.net/npm/';

const OUT = new URL('../public/logos/', import.meta.url);
const MANIFEST = new URL('../src/core/logos/manifest.json', import.meta.url);
const OXFMT = new URL('../node_modules/.bin/oxfmt', import.meta.url);

/** `svgl:<file>`, `iconify:<name>` or `si:<slug>:<hex>`; `<source>~<hex>` repaints it one colour. */
type Source = string;

interface Logo {
  light: Source;
  /** A variant for dark ground, for marks that would disappear on it. */
  dark?: Source;
  /** The hosts (and their subdomains) that are this provider's own. */
  domains: string[];
}

const svgl = (file: string): Source => `svgl:${file}`;
const set = (name: string): Source => `iconify:${name}`;
const si = (slug: string, hex: string): Source => `si:${slug}:${hex}`;

const LOGOS: Record<string, Logo> = {
  stripe: { light: svgl('stripe.svg'), domains: ['stripe.com'] },
  github: {
    light: svgl('github_light.svg'),
    dark: svgl('github_dark.svg'),
    domains: ['github.com'],
  },
  gitlab: { light: svgl('gitlab.svg'), domains: ['gitlab.com'] },
  openai: {
    light: svgl('openai.svg'),
    dark: svgl('openai_dark.svg'),
    domains: ['openai.com', 'chatgpt.com'],
  },
  anthropic: {
    light: svgl('anthropic_black.svg'),
    dark: svgl('anthropic_white.svg'),
    domains: ['anthropic.com', 'claude.com', 'claude.ai'],
  },
  cloudflare: { light: svgl('cloudflare.svg'), domains: ['cloudflare.com'] },
  aws: {
    light: svgl('aws_light.svg'),
    dark: svgl('aws_dark.svg'),
    domains: ['aws.amazon.com', 'awsapps.com'],
  },
  'google-cloud': {
    light: svgl('google-cloud.svg'),
    domains: ['cloud.google.com', 'console.firebase.google.com'],
  },
  azure: { light: svgl('azure.svg'), domains: ['azure.com', 'entra.microsoft.com'] },
  apple: { light: svgl('apple.svg'), dark: svgl('apple_dark.svg'), domains: ['apple.com'] },
  expo: { light: svgl('expo.svg'), dark: si('expo', 'FFFFFF'), domains: ['expo.dev'] },
  supabase: { light: svgl('supabase.svg'), domains: ['supabase.com', 'supabase.co'] },
  vercel: { light: svgl('vercel.svg'), dark: svgl('vercel_dark.svg'), domains: ['vercel.com'] },
  netlify: {
    light: svgl('netlify_light.svg'),
    dark: svgl('netlify_dark.svg'),
    domains: ['netlify.com'],
  },
  flyio: { light: svgl('fly.svg'), domains: ['fly.io'] },
  railway: {
    light: svgl('railway.svg'),
    dark: svgl('railway_dark.svg'),
    domains: ['railway.com', 'railway.app'],
  },
  render: {
    light: svgl('render_black.svg'),
    dark: svgl('render_white.svg'),
    domains: ['render.com'],
  },
  heroku: {
    light: svgl('heroku.svg'),
    dark: `${set('heroku-icon')}~B4A0E5`,
    domains: ['heroku.com'],
  },
  digitalocean: { light: svgl('digitalocean.svg'), domains: ['digitalocean.com'] },
  neon: { light: svgl('neon.svg'), domains: ['neon.tech', 'neon.com'] },
  planetscale: {
    light: svgl('planetscale.svg'),
    dark: svgl('planetscale_dark.svg'),
    domains: ['planetscale.com'],
  },
  upstash: { light: svgl('upstash.svg'), domains: ['upstash.com'] },
  'mongodb-atlas': {
    light: svgl('mongodb-icon-light.svg'),
    dark: svgl('mongodb-icon-dark.svg'),
    domains: ['mongodb.com'],
  },
  turso: { light: svgl('turso-light.svg'), dark: svgl('turso-dark.svg'), domains: ['turso.tech'] },
  sentry: {
    light: svgl('sentry.svg'),
    dark: `${svgl('sentry.svg')}~FFFFFF`,
    domains: ['sentry.io'],
  },
  datadog: {
    light: svgl('datadog.svg'),
    dark: si('datadog', 'A87BDB'),
    domains: ['datadoghq.com', 'datadoghq.eu'],
  },
  posthog: { light: svgl('posthog.svg'), dark: si('posthog', 'FFFFFF'), domains: ['posthog.com'] },
  twilio: { light: svgl('twilio.svg'), domains: ['twilio.com'] },
  sendgrid: { light: set('sendgrid-icon'), domains: ['sendgrid.com'] },
  resend: {
    light: svgl('resend-icon-black.svg'),
    dark: svgl('resend-icon-white.svg'),
    domains: ['resend.com'],
  },
  mailgun: { light: set('mailgun-icon'), domains: ['mailgun.com'] },
  slack: { light: svgl('slack.svg'), domains: ['slack.com'] },
  discord: { light: svgl('discord.svg'), domains: ['discord.com'] },
  telegram: { light: svgl('telegram.svg'), domains: ['telegram.org', 't.me'] },
  linear: { light: svgl('linear.svg'), domains: ['linear.app'] },
  notion: { light: svgl('notion.svg'), domains: ['notion.so', 'notion.com'] },
  atlassian: { light: svgl('atlassian.svg'), domains: ['atlassian.com', 'atlassian.net'] },
  npm: { light: svgl('npm.svg'), domains: ['npmjs.com'] },
  pypi: { light: set('pypi'), domains: ['pypi.org'] },
  'docker-hub': { light: svgl('docker.svg'), domains: ['docker.com'] },
  huggingface: { light: svgl('hugging_face.svg'), domains: ['huggingface.co'] },
  replicate: {
    light: svgl('replicate_light.svg'),
    dark: svgl('replicate_dark.svg'),
    domains: ['replicate.com'],
  },
  groq: { light: svgl('groq.svg'), domains: ['groq.com'] },
  mistral: { light: svgl('mistral-ai_logo.svg'), domains: ['mistral.ai'] },
  algolia: {
    light: si('algolia', '003DFF'),
    dark: si('algolia', 'FFFFFF'),
    domains: ['algolia.com'],
  },
  clerk: {
    light: svgl('clerk-icon-light.svg'),
    dark: svgl('clerk-icon-dark.svg'),
    domains: ['clerk.com'],
  },
  auth0: { light: svgl('auth0.svg'), domains: ['auth0.com'] },
  shopify: { light: svgl('shopify.svg'), domains: ['shopify.com'] },
  '1password': {
    light: svgl('1password-light.svg'),
    dark: svgl('1password-dark.svg'),
    domains: ['1password.com'],
  },
  'terraform-cloud': { light: svgl('terraform.svg'), domains: ['terraform.io', 'hashicorp.com'] },
  pulumi: { light: svgl('pulumi.svg'), domains: ['pulumi.com'] },
  mapbox: { light: set('mapbox-icon'), dark: si('mapbox', 'FFFFFF'), domains: ['mapbox.com'] },
};

/** Anything that could run or reach outside the file. A logo with one is refused. */
const UNSAFE =
  /<script|<foreignObject|<!ENTITY|\son[a-z]+\s*=|(?:href|src)\s*=\s*["'](?!#|data:image\/(?:png|jpeg))|url\(\s*["']?(?!#|data:)|@import|javascript:/i;

async function text(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
}

interface IconifySet {
  width?: number;
  height?: number;
  icons: Record<
    string,
    { body: string; width?: number; height?: number; left?: number; top?: number }
  >;
}

function isIconifySet(value: unknown): value is IconifySet {
  return typeof value === 'object' && value !== null && 'icons' in value;
}

let iconifySet: Promise<IconifySet> | undefined;

/** Every paint in the mark becomes `hex`, so a dark mark shows on dark ground. */
function repaint(svg: string, hex: string): string {
  return svg
    .replace(/fill\s*=\s*"(?!none)[^"]*"/g, `fill="#${hex}"`)
    .replace(/fill\s*:\s*(?!none)[^;"}]+/g, `fill:#${hex}`)
    .replace(/<svg(?![^>]*\sfill=)/, `<svg fill="#${hex}"`);
}

async function load(source: Source): Promise<string> {
  const [base = '', paint] = source.split('~');
  if (paint) return repaint(await load(base), paint);
  const [kind, name = '', hex] = source.split(':');
  if (kind === 'svgl') return text(`${SVGL}${name}`);
  if (kind === 'iconify') {
    iconifySet ??= text(`${CDN}@iconify-json/logos@${ICONIFY_LOGOS}/icons.json`).then((body) => {
      const parsed: unknown = JSON.parse(body);
      if (!isIconifySet(parsed)) throw new Error('Not an iconify set.');
      return parsed;
    });
    const all = await iconifySet;
    const icon = all.icons[name];
    if (!icon) throw new Error(`No iconify logo ${name}`);
    const box = `${icon.left ?? 0} ${icon.top ?? 0} ${icon.width ?? all.width ?? 256} ${icon.height ?? all.height ?? 256}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${icon.body}</svg>`;
  }
  const svg = await text(`${CDN}simple-icons@${SIMPLE_ICONS}/icons/${name}.svg`);
  return svg.replace('<svg', `<svg fill="#${hex}"`);
}

/** Drops the XML prolog, doctype and comments, and fails on anything active or external. */
function clean(svg: string, source: Source): string {
  const out = svg
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
  if (!out.startsWith('<svg') || UNSAFE.test(out))
    throw new Error(`Unsafe or not an SVG: ${source}`);
  return `${out}\n`;
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(new URL('.', MANIFEST), { recursive: true });

const manifest: Record<string, { dark: boolean; domains: string[]; source: string }> = {};
for (const [id, logo] of Object.entries(LOGOS)) {
  // oxlint-disable-next-line no-await-in-loop -- one request at a time is kind to the sources
  writeFileSync(new URL(`${id}.svg`, OUT), clean(await load(logo.light), logo.light));
  if (logo.dark) {
    // oxlint-disable-next-line no-await-in-loop -- same
    writeFileSync(new URL(`${id}.dark.svg`, OUT), clean(await load(logo.dark), logo.dark));
  }
  manifest[id] = { dark: Boolean(logo.dark), domains: logo.domains, source: logo.light };
}
writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
execFileSync(fileURLToPath(OXFMT), [fileURLToPath(MANIFEST)]);
