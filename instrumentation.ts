// =============================================================================
// instrumentation.ts — avvio del server Next, una volta per processo.
// Oggi solo il recupero dei media Telegram acquisiti (ADR 017): nel runtime Node,
// con Telegram in produzione, mai durante `next build` (vedi telegram-recovery.ts).
// =============================================================================
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startTelegramRecovery } = await import('./modules/whatsapp/telegram-recovery');
    startTelegramRecovery();
  }
}
