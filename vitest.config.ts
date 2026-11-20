import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/**/test/**/*.test.ts', 'apps/desktop/test/**/*.test.ts'],
    testTimeout: 20000,
    // Timing guards (anchor-performance) must not be measured while 198
    // workers saturate the machine; a small pool keeps their p95 meaningful.
    maxWorkers: 4,
    minWorkers: 1,
  },
});
