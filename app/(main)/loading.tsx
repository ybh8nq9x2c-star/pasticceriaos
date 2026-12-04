// =============================================================================
// app/(main)/loading.tsx
// Skeleton route-level: appare istantaneamente mentre i Server Components
// streammano i dati (Next App Router Suspense boundary automatico).
// =============================================================================

export default function MainLoading() {
  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-6 animate-pulse" role="status" aria-busy="true">
      {/* Lo scheletro è solo forma: a chi usa un lettore di schermo si dice che la pagina sta arrivando. */}
      <span className="sr-only">Caricamento della pagina…</span>
      <div className="space-y-2">
        <div className="h-8 w-64 rounded-xl bg-surface-offset" />
        <div className="h-4 w-40 rounded-lg bg-surface-offset" />
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-24 rounded-xl bg-surface-offset" />
        ))}
      </div>
      <div className="space-y-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-14 rounded-xl bg-surface-offset" />
        ))}
      </div>
    </div>
  );
}
