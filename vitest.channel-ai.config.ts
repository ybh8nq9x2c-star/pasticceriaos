// Banco di misura del canale con Claude (scripts/channel-ai): motore vero sullo stack Supabase LOCALE.
// Si lancia solo con `bash scripts/channel-ai/run.sh`; non fa parte di `npm test` né dei collaudi del canale.
import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['scripts/channel-ai/bench.itest.ts'],
    fileParallelism: false,
    testTimeout: 3_600_000,
    hookTimeout: 600_000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
      'server-only': path.resolve(__dirname, 'modules/whatsapp/__integration__/server-only.stub.ts'),
    },
  },
});
