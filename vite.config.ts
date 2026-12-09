import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { cloudflare, type CloudflareConfig } from '@cloudflare/vite-plugin';
import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { bindings } from 'cf/config';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Libraries every page needs, each in its own long-cached chunk beside the entry.
 * Base UI stays out: each screen pulls in only the components it uses.
 */
const VENDOR_CHUNKS = [
  { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
  {
    name: 'tanstack',
    test: /node_modules[\\/](@tanstack[\\/](react-router|router-core|history|react-query|query-core|react-store|store|react-virtual|virtual-core)|seroval|seroval-plugins|tiny-invariant|tiny-warning|cookie-es)[\\/]/,
  },
  { name: 'age', test: /node_modules[\\/](age-encryption|@noble|@scure)[\\/]/ },
];

/**
 * What `deploy.local.json` may hold: `account_id`, `routes` (custom domains
 * only) and `vars`. Any other key stops the build.
 */
interface LocalDeploy {
  accountId?: string;
  domains: string[];
  vars: Record<string, string>;
}

/** The local-only variable that skips the Access check (`worker/access.ts`). */
const DEV_SKIP_ACCESS_VAR = 'DEV_SKIP_ACCESS';

const LOCAL_DEPLOY_CONFIG = fileURLToPath(new URL('./deploy.local.json', import.meta.url));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string');
}

/** Reads `deploy.local.json`; undefined when the file is missing (the generic build). */
function readLocalDeploy(): LocalDeploy | undefined {
  if (!existsSync(LOCAL_DEPLOY_CONFIG)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(LOCAL_DEPLOY_CONFIG, 'utf8'));
  if (!isRecord(parsed)) throw new Error('deploy.local.json must hold one JSON object.');
  const { account_id: accountId, routes = [], vars = {}, ...unknown } = parsed;
  const unknownKeys = Object.keys(unknown);
  if (unknownKeys.length > 0) {
    throw new Error(
      `deploy.local.json has keys the build does not read: ${unknownKeys.join(', ')}.`,
    );
  }
  if (accountId !== undefined && typeof accountId !== 'string') {
    throw new Error('deploy.local.json: account_id must be a string.');
  }
  if (!Array.isArray(routes)) throw new Error('deploy.local.json: routes must be a list.');
  const domains = routes.map((route: unknown) => {
    if (!isRecord(route) || typeof route.pattern !== 'string' || route.custom_domain !== true) {
      throw new Error('deploy.local.json: each route must be { pattern, custom_domain: true }.');
    }
    return route.pattern;
  });
  if (!isStringRecord(vars)) throw new Error('deploy.local.json: vars must map names to strings.');
  return { accountId, domains, vars };
}

/**
 * Adds a deployment's own account, custom domain and Access vars (from the
 * gitignored `deploy.local.json`, docs/deploy.md) to the generic
 * `cloudflare.config.ts`. `vite dev` leaves out the vars: with Access settings
 * set, the Worker ignores `DEV_SKIP_ACCESS` (`worker/access.ts`), and there is
 * no Access on localhost.
 */
function withLocalDeploy(
  command: 'build' | 'serve',
): (config: CloudflareConfig) => CloudflareConfig {
  return (config) => {
    const local = readLocalDeploy();
    const vars = command === 'serve' ? {} : (local?.vars ?? {});
    return {
      ...config,
      ...(local?.accountId === undefined ? {} : { accountId: local.accountId }),
      worker: {
        ...config.worker,
        ...(local === undefined || local.domains.length === 0 ? {} : { domains: local.domains }),
        env: {
          ...config.worker.env,
          ...Object.fromEntries(
            Object.entries(vars).map(([name, value]) => [name, bindings.text(value)]),
          ),
          // Only the dev server reads it, from `.dev.vars`; it is never deployed.
          ...(command === 'serve' ? { [DEV_SKIP_ACCESS_VAR]: bindings.secret() } : {}),
        },
      },
    };
  };
}

/**
 * The commit this build comes from, which the Worker reports at `/api/version`:
 * Workers Builds' `WORKERS_CI_COMMIT_SHA`, else git, else `unknown`.
 */
function buildCommit(): string {
  const fromCi = process.env.WORKERS_CI_COMMIT_SHA;
  if (fromCi) return fromCi;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/**
 * Builds the SPA (file-based routes, each its own chunk, compiled by React Compiler),
 * the service worker that keeps the app shell for offline reading, and runs the
 * Worker in workerd. The Worker's own settings are in `cloudflare.config.ts`.
 */
export default defineConfig(({ command }) => ({
  plugins: [
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Keys',
        short_name: 'Keys',
        description: 'Your developer credentials, understood.',
        display: 'standalone',
        start_url: '/',
        background_color: '#17161c',
        theme_color: '#17161c',
        icons: [
          { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // The app shell only. Vault files are cached by the app itself (IndexedDB),
        // and the API is never cached by the service worker.
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        // Pages come from the network, and the precached shell only when that fails
        // (offline). Serving the shell straight from the cache meant a normal reload
        // never reached the server: an expired Cloudflare Access session was never
        // renewed, so every update check (a fetch of sw.js) was redirected to the
        // Access login and failed, and only a hard reload brought the new version.
        // No timeout: Workbox allows one only with NetworkFirst, which would keep a
        // second copy of the page that can point at files the precache lacks.
        navigateFallback: null,
        // Without this the precache answers `/` with its `index.html` before the
        // route below sees the request.
        directoryIndex: null,
        runtimeCaching: [
          {
            urlPattern: ({ request, url }) =>
              request.mode === 'navigate' && !url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
            options: { precacheFallback: { fallbackURL: 'index.html' } },
          },
        ],
      },
    }),
    cloudflare({ config: withLocalDeploy(command) }),
  ],
  environments: {
    client: {
      build: {
        rolldownOptions: { output: { codeSplitting: { groups: VENDOR_CHUNKS } } },
      },
    },
  },
  define: { KEYS_BUILD_COMMIT: JSON.stringify(buildCommit()) },
  worker: { format: 'es' },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
}));
