import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'build-tools/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/protocol/**/*.ts'],
      // Test-only support files, not production logic — counting them would inflate
      // the denominator with code that exists purely to make other code testable.
      exclude: ['src/protocol/**/*.test.ts', 'src/protocol/testing.ts', 'src/protocol/testMocks.ts'],
      reporter: ['text', 'html'],
      thresholds: {
        lines: 90,
      },
    },
  },
});
