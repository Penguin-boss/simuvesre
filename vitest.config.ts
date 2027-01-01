import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Some integration tests start local HTTP servers or parse full simulation suites.
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
