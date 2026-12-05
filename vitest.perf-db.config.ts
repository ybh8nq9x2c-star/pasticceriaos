// Collaudi repository → DB delle letture di B4 (PERFORMANCE_REVIEW.md): girano contro lo stack
// Supabase LOCALE della sessione prestazioni (bakeryos-perf), mai contro il cloud. Si lanciano con
// `e2e/perf/run.sh itest`, che passa solo le variabili di .env.perf.local e il container del DB.
import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['modules/reporting/__integration__/**/*.itest.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
      // `server-only` lancia fuori da un bundle server di Next: qui è Node puro.
      'server-only': path.resolve(__dirname, 'modules/whatsapp/__integration__/server-only.stub.ts'),
    },
  },
});
