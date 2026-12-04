import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { cloudflare } from '@cloudflare/vite-plugin';
import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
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
 * A deployment's own Worker settings (account, custom domain, Access vars),
 * merged over the generic `wrangler.jsonc` when the gitignored
 * `deploy.local.json` exists. The build writes the result to
 * `dist/keys/wrangler.json`, which `wrangler deploy` uses (docs/deploy.md).
 * `vite dev` leaves out its `vars`: with Access settings set, the Worker ignores
 * `DEV_SKIP_ACCESS` (`worker/access.ts`), and there is no Access on localhost.
 */
const LOCAL_DEPLOY_CONFIG = fileURLToPath(new URL('./deploy.local.json', import.meta.url));
function readLocalDeployConfig(command: 'build' | 'serve'): Record<string, unknown> | undefined {
  if (!existsSync(LOCAL_DEPLOY_CONFIG)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(LOCAL_DEPLOY_CONFIG, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('deploy.local.json must hold one JSON object.');
  }
  const config = Object.fromEntries(Object.entries(parsed));
  if (command === 'serve') delete config.vars;
  return config;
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
 * Worker in workerd.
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
    cloudflare({ config: readLocalDeployConfig(command) }),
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
