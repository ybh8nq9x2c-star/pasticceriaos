// =============================================================================
// instrumentation.ts — avvio del server Next, una volta per processo.
// Oggi solo il recupero dei media Telegram acquisiti (ADR 017): nel runtime Node,
// con Telegram in produzione, mai durante `next build` (vedi telegram-recovery.ts).
// Un errore qui non deve fermare il sito: `register` che lancia impedisce a Next di
// partire. Il recupero resta comunque attivo dopo ogni richiesta del webhook.
// ⚠️ L'import va DENTRO `if (process.env.NEXT_RUNTIME === 'nodejs') { … }`: solo così
// webpack lo toglie dal bundle edge. Con un ritorno anticipato (`!== 'nodejs'`) la
// build fallisce (pdf-parse, `http`/`fs`, finisce nel bundle edge).
// =============================================================================
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const { startTelegramRecovery } = await import('./modules/whatsapp/telegram-recovery');
      startTelegramRecovery();
    } catch (error) {
      console.error('[telegram] recupero all\'avvio non attivo', { error: error instanceof Error ? error.name : 'unknown' });
    }
  }
}
