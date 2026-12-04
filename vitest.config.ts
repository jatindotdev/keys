import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/** Unit tests: pure logic in node, components in happy-dom (per-file `@vitest-environment`). */
export default defineConfig({
  test: {
    include: [
      'src/**/*.test.{ts,tsx}',
      'worker/**/*.test.ts',
      'shared/**/*.test.ts',
      'scripts/**/*.test.ts',
      'cli/**/*.test.ts',
    ],
    environment: 'node',
    setupFiles: ['fake-indexeddb/auto'],
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
});
