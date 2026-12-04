import { fileURLToPath } from 'node:url';

import { cloudflare } from '@cloudflare/vite-plugin';
import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/** Libraries every page needs, each in its own long-cached chunk beside the entry. */
const VENDOR_CHUNKS = [
  { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
  {
    name: 'tanstack',
    test: /node_modules[\\/](@tanstack[\\/](react-router|router-core|history|react-query|query-core|react-store|store|react-virtual|virtual-core)|seroval|seroval-plugins|tiny-invariant|tiny-warning|cookie-es)[\\/]/,
  },
  {
    name: 'base-ui',
    test: /node_modules[\\/](@base-ui|@floating-ui|tabbable|reselect|use-sync-external-store)[\\/]/,
  },
  { name: 'age', test: /node_modules[\\/](age-encryption|@noble|@scure)[\\/]/ },
];

/**
 * Builds the SPA (file-based routes, each its own chunk, compiled by React Compiler),
 * the service worker that keeps the app shell for offline reading, and runs the
 * Worker in workerd.
 */
export default defineConfig({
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
          { src: '/icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The app shell only. Vault files are cached by the app itself (IndexedDB),
        // and the API is never cached by the service worker.
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
    cloudflare(),
  ],
  environments: {
    client: {
      build: {
        rolldownOptions: { output: { codeSplitting: { groups: VENDOR_CHUNKS } } },
      },
    },
  },
  worker: { format: 'es' },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
});
