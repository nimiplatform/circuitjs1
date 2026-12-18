import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: repoRoot,
  test: {
    environment: 'jsdom',
    include: ['ts/nimi/**/*.test.ts'],
    testTimeout: 30_000,
  },
});
