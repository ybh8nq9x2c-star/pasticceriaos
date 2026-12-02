// Collaudi d'integrazione del canale WhatsApp: girano contro lo stack Supabase
// LOCALE (scripts/e2e/local.sh stack + seed), mai contro il cloud. Si lanciano con
// `bash scripts/e2e/local.sh whatsapp`, che passa solo le variabili di .env.e2e.local.
import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['modules/whatsapp/__integration__/**/*.itest.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
      // `server-only` lancia fuori da un bundle server di Next: qui è Node puro.
      'server-only': path.resolve(__dirname, 'modules/whatsapp/__integration__/server-only.stub.ts'),
    },
  },
});
