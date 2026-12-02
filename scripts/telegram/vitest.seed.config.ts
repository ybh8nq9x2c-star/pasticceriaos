// Preparazione della pasticceria di prova del banco Telegram (scripts/telegram/bench.sh).
// Gira con vitest solo per riusare i servizi di dominio veri e gli alias dell'app:
// non è un collaudo. Rifiuta di partire se Supabase non è locale (world.ts).
import path from 'node:path';
import { defineConfig } from 'vitest/config';

const root = path.resolve(__dirname, '../..');

export default defineConfig({
  root,
  test: { environment: 'node', include: ['scripts/telegram/seed.bench.ts'], fileParallelism: false, testTimeout: 180_000, hookTimeout: 180_000 },
  resolve: { alias: { '@': root, 'server-only': path.resolve(root, 'modules/whatsapp/__integration__/server-only.stub.ts') } },
});
