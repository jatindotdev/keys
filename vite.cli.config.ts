import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

/** The CLI as one Node file, `cli/dist/keys.mjs`, with every dependency bundled. */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  publicDir: false,
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: 'cli/entry.ts',
    outDir: 'cli/dist',
    emptyOutDir: true,
    target: 'node24',
    minify: false,
    rolldownOptions: {
      output: { entryFileNames: 'keys.mjs', banner: '#!/usr/bin/env node' },
    },
  },
});
