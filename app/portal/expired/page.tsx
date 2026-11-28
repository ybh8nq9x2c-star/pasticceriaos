// =============================================================================
// app/portal/expired/page.tsx — compatibilità con i vecchi rimandi. Dal V7 il
// portale mostra l'esito esatto nella pagina del link stesso (scaduto, non più
// attivo, non valido, disservizio): qui si arriva solo da link vecchi.
// =============================================================================

export const metadata = { title: 'Link non valido' };

export default function PortalExpiredPage() {
  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-6">
      <div className="max-w-sm w-full bg-surface-2 rounded-2xl border border-border p-8 text-center" data-testid="portal-access-problem" data-problem="legacy">
        <h1 className="text-xl font-bold text-ink">Link non disponibile</h1>
        <p className="text-sm text-ink-muted mt-2">
          Questo indirizzo non porta più a un ordine. Riapri il link dall&apos;email della pasticceria: se è scaduto,
          la pagina ti dirà chi contattare per riceverne uno nuovo.
        </p>
      </div>
    </div>
  );
}
