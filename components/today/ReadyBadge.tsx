'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

type Count = number | null;
const Ready = createContext<Count>(0);
const Report = createContext<(count: Count) => void>(() => {});

/** La barra rimane montata nelle navigazioni interne. Oggi e la coda possono
 * comunicarle una lettura più recente senza interrogare di nuovo il server. */
export function ReadyProvider({ count, children }: { count: Count; children: ReactNode }) {
  const [current, setCurrent] = useState(count);
  const [previous, setPrevious] = useState(count);
  // Un nuovo dato del layout sostituisce la vecchia lettura. Al primo render
  // ha precedenza la lettura puntuale della pagina, se disponibile.
  if (previous !== count) {
    setPrevious(count);
    setCurrent(count);
  }
  return (
    <Report.Provider value={setCurrent}>
      <Ready.Provider value={current}>{children}</Ready.Provider>
    </Report.Provider>
  );
}

export function ReadySnapshot({ count }: { count: Count }) {
  const report = useContext(Report);
  useEffect(() => { report(count); }, [count, report]);
  return null;
}

export function ReadyBadge() {
  const count = useContext(Ready);
  if (count === 0) return null;
  const label = count === null ? 'Proposte da verificare' : count === 1 ? '1 proposta pronta qui' : `${count} proposte pronte qui`;
  return (
    <span className="inline-flex min-h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-xs font-bold tabular-nums text-primary-fg" title={label}>
      <span aria-hidden="true">{count === null ? '?' : count > 99 ? '99+' : count}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
