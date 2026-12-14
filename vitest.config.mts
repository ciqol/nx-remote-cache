import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.spec.ts', 'test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,cts}'],
      // The CommonJS export assignment is verified by pack:check after TypeScript emits it.
      exclude: ['src/**/*.spec.ts', 'src/index.cts'],
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 85 },
      reporter: ['text', 'html', 'cobertura', 'json-summary'],
      reportOnFailure: true,
    },
    testTimeout: 30_000,
  },
});
