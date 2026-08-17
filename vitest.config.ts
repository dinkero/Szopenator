import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      '@core': resolve(__dirname, 'src/core'),
    },
  },
  test: {
    globals: true,
    // Node by default: the pure core is the bulk of the suite and runs fastest
    // there. UI files opt into jsdom per-file with an environment docblock, so
    // component smoke tests do not slow down the core tests.
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts'],
      exclude: ['src/core/**/*.{test,spec}.ts', 'src/core/**/index.ts'],
      reporter: ['text', 'html'],
    },
  },
});
