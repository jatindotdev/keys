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
  /** A mark too dark for dark ground with no variant: it sits on a white plate there. */
  plate?: boolean;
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
  'auth-js': { light: svgl('/authjs.svg'), domains: ['authjs.dev'] },
  'better-auth': {
    light: svgl('better-auth_light.svg'),
    dark: svgl('better-auth_dark.svg'),
    domains: ['better-auth.com'],
  },
  workos: { light: svgl('workos.svg'), dark: svgl('workos-light.svg'), domains: ['workos.com'] },
  okta: { light: set('okta-icon'), plate: true, domains: ['okta.com'] },
  'meta-platforms': {
    light: svgl('/facebook-icon.svg'),
    domains: ['facebook.com', 'meta.com', 'instagram.com'],
  },
  linkedin: { light: svgl('/linkedin.svg'), domains: ['linkedin.com'] },
  twitch: { light: svgl('/twitch.svg'), domains: ['twitch.tv'] },
  dropbox: { light: svgl('/dropbox.svg'), domains: ['dropbox.com'] },
  asana: { light: svgl('/asana-logo.svg'), domains: ['asana.com'] },
  bitbucket: { light: set('bitbucket'), domains: ['bitbucket.org'] },
  spotify: { light: svgl('/spotify.svg'), domains: ['spotify.com'] },
  reddit: { light: svgl('/reddit.svg'), domains: ['reddit.com'] },
  zoom: { light: svgl('/zoom.svg'), domains: ['zoom.us', 'zoom.com'] },
  figma: { light: svgl('/figma.svg'), domains: ['figma.com'] },
  hubspot: { light: si('hubspot', 'FF7A59'), domains: ['hubspot.com'] },
  salesforce: { light: svgl('/salesforce.svg'), domains: ['salesforce.com'] },
  zoho: { light: si('zoho', 'E42527'), domains: ['zoho.com', 'zoho.in'] },
  intercom: { light: set('intercom-icon'), plate: true, domains: ['intercom.com'] },
  zendesk: { light: set('zendesk-icon'), plate: true, domains: ['zendesk.com'] },
  airtable: { light: set('airtable'), domains: ['airtable.com'] },
  hetzner: {
    light: si('hetzner', 'D50C2D'),
    dark: si('hetzner', 'FFFFFF'),
    domains: ['hetzner.com', 'hetzner.cloud'],
  },
  linode: { light: set('linode'), domains: ['linode.com'] },
  vultr: { light: set('vultr-icon'), domains: ['vultr.com'] },
  scaleway: {
    light: si('scaleway', '4F0599'),
    dark: si('scaleway', 'FFFFFF'),
    domains: ['scaleway.com'],
  },
  backblaze: {
    light: si('backblaze', 'E21E29'),
    dark: si('backblaze', 'FFFFFF'),
    domains: ['backblaze.com', 'backblazeb2.com'],
  },
  tailscale: { light: set('tailscale'), plate: true, domains: ['tailscale.com'] },
  ngrok: { light: svgl('ngrok-light.svg'), dark: svgl('ngrok-dark.svg'), domains: ['ngrok.com'] },
  fastly: { light: si('fastly', 'FF282D'), domains: ['fastly.com'] },
  bunny: { light: set('bunny-net-icon'), domains: ['bunny.net'] },
  koyeb: { light: si('koyeb', '121212'), dark: si('koyeb', 'FFFFFF'), domains: ['koyeb.com'] },
  razorpay: {
    light: si('razorpay', '0C2451'),
    dark: si('razorpay', 'FFFFFF'),
    domains: ['razorpay.com'],
  },
  phonepe: {
    light: si('phonepe', '5F259F'),
    dark: si('phonepe', 'FFFFFF'),
    domains: ['phonepe.com'],
  },
  paytm: { light: si('paytm', '20336B'), dark: si('paytm', 'FFFFFF'), domains: ['paytm.com'] },
  paypal: { light: svgl('/paypal.svg'), domains: ['paypal.com'] },
  paddle: { light: si('paddle', 'FDDD35'), domains: ['paddle.com'] },
  'lemon-squeezy': { light: svgl('/lemonsqueezy.svg'), domains: ['lemonsqueezy.com'] },
  polar: {
    light: svgl('polar-sh_light.svg'),
    dark: svgl('polar-sh_dark.svg'),
    domains: ['polar.sh'],
  },
  revenuecat: { light: si('revenuecat', 'F2545B'), domains: ['revenuecat.com'] },
  'dodo-payments': { light: svgl('/dodo-payments.svg'), domains: ['dodopayments.com'] },
  square: { light: set('square'), plate: true, domains: ['squareup.com', 'square.com'] },
  coinbase: { light: svgl('/coinbase.svg'), domains: ['coinbase.com'] },
  zerodha: { light: si('zerodha', '387ED1'), domains: ['zerodha.com', 'kite.trade'] },
  openrouter: {
    light: svgl('openrouter_light.svg'),
    dark: svgl('openrouter_dark.svg'),
    domains: ['openrouter.ai'],
  },
  deepseek: { light: svgl('/deepseek.svg'), domains: ['deepseek.com'] },
  xai: { light: svgl('xai_light.svg'), dark: svgl('xai_dark.svg'), domains: ['x.ai'] },
  perplexity: { light: set('perplexity-icon'), domains: ['perplexity.ai'] },
  cohere: { light: svgl('/cohere.svg'), domains: ['cohere.com'] },
  together: {
    light: svgl('togetherai_light.svg'),
    plate: true,
    domains: ['together.ai', 'together.xyz'],
  },
  cerebras: {
    light: svgl('cerebras-dark.svg'),
    dark: svgl('cerebras.svg'),
    domains: ['cerebras.ai'],
  },
  nvidia: {
    light: svgl('nvidia-icon-light.svg'),
    dark: svgl('nvidia-icon-dark.svg'),
    domains: ['nvidia.com'],
  },
  elevenlabs: { light: set('elevenlabs-icon'), plate: true, domains: ['elevenlabs.io'] },
  deepgram: { light: set('deepgram-icon'), domains: ['deepgram.com'] },
  fal: { light: set('fal-icon'), plate: true, domains: ['fal.ai'] },
  tavily: { light: set('tavily'), plate: true, domains: ['tavily.com'] },
  exa: { light: set('exa-icon'), domains: ['exa.ai'] },
  firecrawl: {
    light: svgl('firecrawl.svg'),
    dark: svgl('firecrawl-dark.svg'),
    domains: ['firecrawl.dev'],
  },
  pinecone: { light: set('pinecone-icon'), plate: true, domains: ['pinecone.io'] },
  qdrant: {
    light: svgl('qdrant-icon-light.svg'),
    dark: svgl('qdrant-icon-dark.svg'),
    domains: ['qdrant.tech', 'qdrant.io'],
  },
  weaviate: { light: set('weaviate-icon'), domains: ['weaviate.io'] },
  langfuse: { light: set('langfuse-icon'), domains: ['langfuse.com'] },
  stability: { light: svgl('/stability-ai.svg'), domains: ['stability.ai'] },
  runway: { light: svgl('/runway.svg'), domains: ['runwayml.com'] },
  databricks: { light: set('databricks-icon'), domains: ['databricks.com', 'azuredatabricks.net'] },
  clickhouse: {
    light: set('clickhouse-icon'),
    plate: true,
    domains: ['clickhouse.com', 'clickhouse.cloud'],
  },
  convex: { light: svgl('/convex.svg'), domains: ['convex.dev'] },
  redis: { light: svgl('/redis.svg'), domains: ['redis.io', 'redislabs.com'] },
  cockroachdb: {
    light: svgl('cockroachlabs-light.svg'),
    dark: svgl('cockroachlabs-dark.svg'),
    domains: ['cockroachlabs.com', 'cockroachlabs.cloud'],
  },
  appwrite: { light: svgl('/appwrite.svg'), domains: ['appwrite.io'] },
  firebase: { light: svgl('/firebase.svg'), domains: ['firebase.google.com'] },
  cloudinary: { light: svgl('/cloudinary.svg'), domains: ['cloudinary.com'] },
  contentful: { light: set('contentful'), domains: ['contentful.com'] },
  sanity: {
    light: svgl('sanity-light.svg'),
    dark: svgl('sanity-dark.svg'),
    domains: ['sanity.io'],
  },
  brevo: { light: si('brevo', '0B996E'), domains: ['brevo.com', 'sendinblue.com'] },
  mailchimp: {
    light: set('mailchimp-icon'),
    plate: true,
    domains: ['mailchimp.com', 'mandrillapp.com'],
  },
  mailjet: { light: set('mailjet-icon'), domains: ['mailjet.com'] },
  loops: { light: si('loops', 'FC5200'), domains: ['loops.so'] },
  vonage: { light: si('vonage', '000000'), dark: si('vonage', 'FFFFFF'), domains: ['vonage.com'] },
  pusher: { light: set('pusher-icon'), plate: true, domains: ['pusher.com'] },
  livekit: { light: set('livekit-icon'), plate: true, domains: ['livekit.io'] },
  novu: { light: si('novu', '000000'), dark: si('novu', 'FFFFFF'), domains: ['novu.co'] },
  onesignal: { light: set('onesignal'), domains: ['onesignal.com'] },
  'new-relic': { light: set('new-relic-icon'), domains: ['newrelic.com'] },
  grafana: { light: svgl('/grafana.svg'), domains: ['grafana.com', 'grafana.net'] },
  axiom: { light: svgl('axiom-light.svg'), dark: svgl('axiom-dark.svg'), domains: ['axiom.co'] },
  'better-stack': {
    light: si('betterstack', '000000'),
    dark: si('betterstack', 'FFFFFF'),
    domains: ['betterstack.com'],
  },
  dynatrace: { light: set('dynatrace-icon'), domains: ['dynatrace.com'] },
  sumologic: { light: si('sumologic', '000099'), plate: true, domains: ['sumologic.com'] },
  rollbar: { light: set('rollbar-icon'), domains: ['rollbar.com'] },
  bugsnag: { light: set('bugsnag-icon'), plate: true, domains: ['bugsnag.com', 'smartbear.com'] },
  mixpanel: { light: si('mixpanel', '7856FF'), domains: ['mixpanel.com'] },
  amplitude: { light: set('amplitude-icon'), plate: true, domains: ['amplitude.com'] },
  segment: { light: set('segment-icon'), domains: ['segment.com', 'segment.io'] },
  launchdarkly: { light: set('launchdarkly-icon'), plate: true, domains: ['launchdarkly.com'] },
  circleci: { light: set('circleci'), plate: true, domains: ['circleci.com'] },
  'travis-ci': { light: set('travis-ci'), domains: ['travis-ci.com'] },
  buildkite: { light: set('buildkite-icon'), domains: ['buildkite.com'] },
  codecov: { light: set('codecov-icon'), domains: ['codecov.io'] },
  sonar: { light: set('sonarcloud-icon'), domains: ['sonarcloud.io', 'sonarsource.com'] },
  snyk: { light: set('snyk'), domains: ['snyk.io'] },
  chromatic: { light: set('chromatic-icon'), domains: ['chromatic.com'] },
  turborepo: {
    light: svgl('turborepo-icon-light.svg'),
    dark: svgl('turborepo-icon-dark.svg'),
    domains: ['turborepo.com', 'turbo.build'],
  },
  postman: { light: svgl('/postman.svg'), domains: ['postman.com', 'getpostman.com'] },
  inngest: {
    light: svgl('inngest-light.svg'),
    dark: svgl('inngest-dark.svg'),
    domains: ['inngest.com'],
  },
  readme: { light: si('readme', '018EF5'), domains: ['readme.com'] },
  rubygems: { light: set('rubygems'), domains: ['rubygems.org'] },
  nuget: { light: svgl('/nuget.svg'), domains: ['nuget.org'] },
  jfrog: { light: set('jfrog'), domains: ['jfrog.com', 'jfrog.io'] },
  'open-vsx': {
    light: si('openvsx', '8B1FD6'),
    dark: si('openvsx', 'FFFFFF'),
    domains: ['open-vsx.org'],
  },
  'chrome-web-store': { light: set('chrome-web-store'), domains: ['chromewebstore.google.com'] },
  steam: { light: svgl('/steam.svg'), domains: ['steampowered.com', 'steamcommunity.com'] },
  'homebrew-tap': { light: svgl('/homebrew.svg'), domains: ['brew.sh'] },
  'x-twitter': {
    light: svgl('x.svg'),
    dark: svgl('x_dark.svg'),
    domains: ['x.com', 'twitter.com'],
  },
  'hashicorp-vault': { light: set('vault-icon'), domains: ['vaultproject.io'] },
  'crates-io': { light: set('rust'), plate: true, domains: ['crates.io'] },
  'vs-marketplace': { light: set('visual-studio-code'), domains: ['marketplace.visualstudio.com'] },
  'firefox-addons': { light: set('firefox'), domains: ['addons.mozilla.org'] },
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

const manifest: Record<
  string,
  { dark: boolean; plate?: boolean; domains: string[]; source: string }
> = {};
for (const [id, logo] of Object.entries(LOGOS)) {
  // oxlint-disable-next-line no-await-in-loop -- one request at a time is kind to the sources
  writeFileSync(new URL(`${id}.svg`, OUT), clean(await load(logo.light), logo.light));
  if (logo.dark) {
    // oxlint-disable-next-line no-await-in-loop -- same
    writeFileSync(new URL(`${id}.dark.svg`, OUT), clean(await load(logo.dark), logo.dark));
  }
  manifest[id] = { dark: Boolean(logo.dark), domains: logo.domains, source: logo.light };
  if (logo.plate) manifest[id].plate = true;
}
writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
execFileSync(fileURLToPath(OXFMT), [fileURLToPath(MANIFEST)]);
