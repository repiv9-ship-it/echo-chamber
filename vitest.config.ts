import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/web/src/**/*.test.ts', 'apps/server/test/**/*.test.ts', 'tools/dbtest/**/*.test.ts'],
    exclude: ['**/node_modules/**', '_legacy/**', 'echo/**']
  }
});
