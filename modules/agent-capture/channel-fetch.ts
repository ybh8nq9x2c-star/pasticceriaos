// Solo per i protocolli che impongono token o riferimenti al file nel percorso.
// Il wrapper Next include l'URL integrale nel nome dello span e in http.url.
// Manteniamo il trasporto originario e la diagnostica per esito, senza cambiare
// il fetch globale, la verifica TLS o la diagnostica delle altre richieste.
type NextTransport = typeof fetch & { __nextPatched?: boolean; _nextOriginalFetch?: typeof fetch };

export const channelFetch: typeof fetch = async (input, init) => {
  const current = globalThis.fetch as NextTransport;
  const transport = current.__nextPatched ? current._nextOriginalFetch : current;
  if (!transport) throw new Error('Trasporto del canale non disponibile');
  const start = performance.now();
  try {
    const response = await transport(input, { ...init, redirect: 'error', cache: 'no-store' });
    if (!response.ok) console.warn('[canale] errore HTTP', {
      status: response.status, ms: Math.round(performance.now() - start),
    });
    return response;
  } catch (error) {
    const timeout = init?.signal?.aborted || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name));
    console.warn('[canale] trasporto interrotto', { timeout: !!timeout, ms: Math.round(performance.now() - start) });
    const failure = new Error('Richiesta al canale non riuscita');
    if (timeout) failure.name = 'TimeoutError';
    throw failure;
  }
};
