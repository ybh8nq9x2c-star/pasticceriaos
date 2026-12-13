'use client';

// =============================================================================
// «Cosa riesco a produrre?» — la pagina sul telefono.
// In alto la frase che decide (quanto manca, o che basta), sotto le quantità con lo stepper: ogni tocco
// ricalcola qui, con la stessa funzione della chat, senza cambiare pagina né perdere il punto. Il calcolo,
// la merce in arrivo (mai sommata) e i limiti stanno subito sotto. Il salvataggio è un gesto a parte, in fondo:
// rilegge i dati sul server e scrive una volta sola.
// =============================================================================

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { QuantityStepper } from '@/components/ui/QuantityStepper';
import { StickyActionBar } from '@/components/ui/StickyActionBar';
import { cn } from '@/lib/utils';
import { formatQuantityFull } from '@/lib/units';
import {
  REGISTERED_NOTE, amountText, answerOf, committedBeforeText, doseOutputText, fitText, incomingText, limitsText, pieceName, resolveLines, saveLabel, shortText,
  simulate, yieldQuestion, type ExistingMode, type SimLine, type SimRequest, type SimWorld,
} from '@/modules/production/simulation';
import { simulationPickupLines, simulationPickups } from '@/modules/production/pickup-coverage';
import type { CheckPayload } from '@/modules/whatsapp/handlers/simulation';
import type { LinkedSimulation } from '@/modules/whatsapp/site-simulation';
import { reviseSimulationAction, saveSimulationAction, startSimulationAction } from '@/modules/whatsapp/site-simulation-actions';

export interface SimLineState {
  recipeId: string;
  recipeName: string;
  /** Pezzi chiesti (con resa nota o di simulazione); null = la riga è in dosi. */
  pieces: number | null;
  batches: number | null;
  yieldOverride: number | null;
}

interface Props {
  world: SimWorld;
  fingerprint: string;
  initial: { planDate: string; lines: SimLineState[]; existing: ExistingMode | null };
  linked: LinkedSimulation | null;
  source: 'chat' | 'bozza' | 'piano' | 'oggi' | 'pagina';
  back: { href: string; label: string };
  assumedTomorrow: boolean;
  canSave: boolean;
  /** Chat di QUESTA persona collegata: la bozza si riprende lì con «riprendi». `href` = la chat, se pubblica. */
  chat: { active: boolean; href: string | null };
  labels: Record<string, string>;
  past: boolean;
}

const SOURCE: Record<Props['source'], string> = {
  chat: 'dalla chat', bozza: 'bozza dell’app', piano: 'dal piano', oggi: 'dalla domanda in Oggi', pagina: 'simulazione',
};
const doses = (n: number) => `${formatQuantityFull(n)} ${n === 1 ? 'dose' : 'dosi'}`;
const requestsOf = (lines: SimLineState[]): SimRequest[] =>
  lines.map((l) => ({ recipeId: l.recipeId, pieces: l.pieces, batches: l.batches, yieldOverride: l.yieldOverride }));

function perBatchOf(world: SimWorld, l: SimLineState): number | null {
  return l.yieldOverride ?? world.recipes.find((r) => r.id === l.recipeId)?.piecesPerBatch ?? null;
}

/** Le righe come la chat le manda al servizio: dosi dichiarate o calcolate, pezzi e rese dette. */
function payloadOf(world: SimWorld, planDate: string, lines: SimLineState[], existing: ExistingMode | null): CheckPayload {
  return {
    planDate,
    existing,
    items: lines.map((l) => {
      const perBatch = perBatchOf(world, l);
      const batchCount = l.pieces !== null && perBatch ? Math.max(1, Math.ceil(l.pieces / perBatch - 1e-9)) : (l.batches ?? 1);
      return {
        recipeId: l.recipeId, recipeName: l.recipeName, batchCount,
        line: l.pieces !== null ? `${l.recipeName} · ${l.pieces} pezzi` : `${l.recipeName} · ${doses(batchCount)}`,
        requestedPieces: l.pieces, piecesPerBatch: perBatch, yieldOverride: l.yieldOverride,
      };
    }),
  };
}

/** Le righe finali (già sommate o sostituite) diventano la richiesta: da qui in poi le dosi sono assolute. */
function materialize(lines: readonly SimLine[]): SimLineState[] {
  return lines.map((l) => ({
    recipeId: l.recipeId, recipeName: l.recipeName,
    pieces: l.piecesPerBatch !== null && Number.isInteger(l.batches) ? l.batches * l.piecesPerBatch : null,
    batches: l.piecesPerBatch !== null && Number.isInteger(l.batches) ? null : l.batches,
    yieldOverride: l.yieldSource === 'simulation' ? l.piecesPerBatch : null,
  }));
}

function urlOf(planDate: string, lines: SimLineState[], existing: ExistingMode | null): string {
  const r = lines.map((l) => (l.pieces !== null ? `${l.recipeId}.${l.pieces}p` : `${l.recipeId}.${l.batches ?? 1}b`)).join(',');
  const y = lines.filter((l) => l.yieldOverride).map((l) => `${l.recipeId}.${l.yieldOverride}`).join(',');
  const params = new URLSearchParams({ data: planDate, r });
  if (y) params.set('y', y);
  if (existing) params.set('m', existing);
  return `/production/simula?${params.toString()}`;
}

export function SimulationClient(props: Props) {
  const { world, fingerprint, initial, linked, source, back, assumedTomorrow, canSave, chat, labels, past } = props;
  const router = useRouter();
  const [lines, setLines] = useState<SimLineState[]>(initial.lines);
  const [existing, setExisting] = useState<ExistingMode | null>(initial.existing);
  const [live, setLive] = useState(linked?.status === 'live');
  const [where, setWhere] = useState<'chat' | 'app' | null>(linked?.status === 'live' ? linked.where : null);
  const [notice, setNotice] = useState<string | null>(linked?.note ?? null);
  const [saving, setSaving] = useState(false);
  const [handoff, setHandoff] = useState(false);
  const [receipt, setReceipt] = useState<{ lines: string[]; planId: string | null; short: boolean } | null>(
    linked?.status === 'applied' ? { lines: linked.receipt ?? [], planId: null, short: false } : null,
  );
  const [yieldDraft, setYieldDraft] = useState('');
  // La bozza sul server (riga di whatsapp_proposals, 098) su cui lavora la pagina: id, revisione, se è viva.
  const draftId = useRef<string | null>(linked?.status === 'live' ? linked.proposalId : null);
  const liveRef = useRef(linked?.status === 'live');
  const revision = useRef<number | null>(linked?.revision ?? null);
  const startStopped = useRef(false);
  const pendingRevise = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queued = useRef<(() => Promise<void>) | null>(null);
  const requestKey = useRef<string>('');
  if (!requestKey.current) requestKey.current = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}`;

  const goLive = (id: string, rev: number, at: 'chat' | 'app') => {
    draftId.current = id; revision.current = rev; liveRef.current = true;
    setLive(true); setWhere(at);
  };
  const goLocal = () => { liveRef.current = false; setLive(false); };

  // Dati riletti dal server (dopo un «è cambiato qualcosa»): si adotta la versione di adesso, se non è già salvata.
  const serverKey = `${linked?.proposalId ?? ''}:${linked?.revision ?? ''}:${linked?.status ?? ''}:${JSON.stringify(initial)}`;
  const firstKey = useRef(serverKey);
  useEffect(() => {
    if (serverKey === firstKey.current || receipt) return;
    firstKey.current = serverKey;
    setLines(initial.lines);
    setExisting(initial.existing);
    if (linked?.status === 'live' && linked.revision !== null) goLive(linked.proposalId, linked.revision, linked.where);
    else { revision.current = null; goLocal(); }
    if (linked?.note) setNotice(linked.note);
    if (linked?.status === 'applied') setReceipt({ lines: linked.receipt ?? [], planId: null, short: false });
  }, [serverKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const resolution = useMemo(() => resolveLines(world, requestsOf(lines), existing), [world, lines, existing]);
  const result = useMemo(() => (resolution.kind === 'lines' ? simulate(world, resolution.lines) : null), [world, resolution]);
  const dayLabel = (iso: string) => labels[iso] ?? iso;
  const day = dayLabel(initial.planDate);
  const planLabel = /^domani,/u.test(day) ? 'Apri il piano di domani' : /^oggi,/u.test(day) ? 'Apri il piano di oggi' : 'Apri il piano';
  const shortNeed = result?.needs.find((n) => n.status === 'short') ?? null;
  const answer = result ? answerOf(result, dayLabel) : null;
  // I ritiri di quel giorno con queste dosi: la stessa riga dell'anteprima in chat.
  const pickups = result ? simulationPickups(world, result) : null;
  const pickupLines = pickups ? simulationPickupLines(pickups, dayLabel) : [];

  async function revise(next: SimLineState[], mode: ExistingMode | null): Promise<void> {
    if (!draftId.current || revision.current === null) return;
    const res = await reviseSimulationAction({ id: draftId.current, revision: revision.current, payload: payloadOf(world, initial.planDate, next, mode) });
    if (res.outcome === 'revised') { revision.current = res.revision; return; }
    if (res.outcome === 'changed') {
      setNotice('La simulazione è cambiata altrove (in chat o su un altro dispositivo): ti mostro la versione di adesso.');
      router.refresh();
      return;
    }
    // Non più modificabile insieme alla bozza: si continua sulla copia, che si salva da sola.
    goLocal();
    draftId.current = null;
    setNotice(res.message);
  }

  /** Prima correzione di chi può salvare: la simulazione diventa una bozza sul server, ritrovabile (098). */
  async function start(next: SimLineState[], mode: ExistingMode | null): Promise<void> {
    const res = await startSimulationAction({ payload: payloadOf(world, initial.planDate, next, mode), requestKey: requestKey.current, seen: fingerprint });
    if (res.outcome === 'started') {
      const sim = res.simulation;
      if (sim.status === 'live' && sim.revision !== null) {
        goLive(sim.proposalId, sim.revision, sim.where);
        // L'indirizzo identifica la bozza: il server rilegge chi può vederla e modificarla.
        if (typeof window !== 'undefined') window.history.replaceState(null, '', `/production/simula?proposta=${sim.proposalId}`);
      } else {
        startStopped.current = true;
      }
      return;
    }
    if (res.outcome === 'changed') { setNotice(res.message); router.refresh(); return; }
    // Bozza non creata (ruolo, giorno chiuso, guasto): la pagina resta utilizzabile, il salvataggio riprova.
    startStopped.current = true;
  }

  async function sync(next: SimLineState[], mode: ExistingMode | null): Promise<void> {
    if (liveRef.current && draftId.current) return revise(next, mode);
    if (!canSave || past || startStopped.current) return;
    return start(next, mode);
  }

  function commit(next: SimLineState[], mode: ExistingMode | null) {
    setLines(next);
    setExisting(mode);
    setHandoff(false);
    if (!liveRef.current && typeof window !== 'undefined') window.history.replaceState(null, '', urlOf(initial.planDate, next, mode));
    if (!liveRef.current && (!canSave || past)) return;
    // Ogni correzione diventa la revisione nuova della bozza (in chat i pulsanti della versione vecchia scadono).
    if (timer.current) clearTimeout(timer.current);
    queued.current = () => sync(next, mode);
    timer.current = setTimeout(() => { flush(); }, 350);
  }

  function flush(): Promise<void> | null {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const job = queued.current;
    queued.current = null;
    if (job) pendingRevise.current = (pendingRevise.current ?? Promise.resolve()).then(job);
    return pendingRevise.current;
  }

  function setBatches(recipeId: string, n: number) {
    if (!result) return;
    const hasPlan = !!world.plan && world.plan.items.length > 0;
    const next = materialize(result.lines).map((l) => {
      if (l.recipeId !== recipeId) return l;
      const perBatch = perBatchOf(world, l);
      return perBatch !== null && Number.isInteger(n) ? { ...l, pieces: n * perBatch, batches: null } : { ...l, batches: n, pieces: null };
    });
    commit(next, hasPlan ? 'replace' : existing);
  }

  function answerYield(recipeId: string) {
    const n = parseInt(yieldDraft, 10);
    if (!Number.isInteger(n) || n <= 0 || n > 100_000) { setNotice('Scrivi un numero intero di pezzi, ad esempio 20.'); return; }
    setNotice(null);
    setYieldDraft('');
    commit(lines.map((l) => (l.recipeId === recipeId ? { ...l, yieldOverride: n } : l)), existing);
  }

  /** «Continua in chat»: la bozza c'è (la crea se serve); in chat «riprendi» la porta lì, riletta. */
  async function toChat() {
    if (!result || past || receipt) return;
    setNotice(null);
    await flush();
    if (!(liveRef.current && draftId.current)) { startStopped.current = false; await start(lines, existing); }
    if (liveRef.current && draftId.current) setHandoff(true);
    else setNotice((n) => n ?? 'Non sono riuscito a salvare la bozza sul server: riprova tra poco. La simulazione resta qui.');
  }

  async function save() {
    if (saving || receipt || !result || !canSave) return;
    setSaving(true);
    setNotice(null);
    try {
      await flush();
      let res;
      if (liveRef.current && draftId.current && revision.current !== null) {
        res = await saveSimulationAction({ id: draftId.current, revision: revision.current });
      } else {
        res = await saveSimulationAction({ payload: payloadOf(world, initial.planDate, lines, existing), requestKey: requestKey.current, seen: fingerprint });
      }
      if (res.outcome === 'applied') {
        setReceipt({ lines: res.lines, planId: res.planId, short: result.verdict === 'short' });
        setHandoff(false);
      } else if (res.outcome === 'changed') {
        setNotice(res.message);
        router.refresh();
      } else {
        setNotice(res.message);
      }
    } finally {
      setSaving(false);
    }
  }

  const tone = result?.verdict === 'short' ? 'border-warning bg-warning-light' : result?.verdict === 'covered' ? 'border-success-soft bg-success-light' : 'border-border bg-surface-2';

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4 pb-40 sm:p-6 lg:pb-8" data-testid="sim-page">
      <header className="space-y-1">
        <Link href={back.href} className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold hover:underline">
          <ArrowLeft size={16} aria-hidden="true" /> {back.label}
        </Link>
        <h1 className="text-2xl font-bold text-ink">Cosa riesco a produrre</h1>
        <p className="text-sm text-ink-muted">
          <span>{day.charAt(0).toUpperCase() + day.slice(1)}</span> · {SOURCE[source]}{live ? (where === 'chat' ? ' · stessa versione della chat' : ' · bozza salvata') : ''}
        </p>
        {assumedTomorrow && <p className="text-xs text-ink-muted">Nella domanda non c&apos;era il giorno: considero domani.</p>}
        {/* Solo a chi ha collegato la propria chat; la barra in basso resta quella di sempre (stato + salva). */}
        {canSave && chat.active && !past && !receipt && (where !== 'chat' || !live) && (
          <Button variant="secondary" size="sm" onClick={toChat} disabled={!result || saving} data-testid="sim-to-chat">Continua in chat</Button>
        )}
      </header>

      <div aria-live="polite" className="space-y-2">
        {notice && <p role="status" className="rounded-lg bg-warning-light px-3 py-2 text-sm text-warning-strong" data-testid="sim-notice">{notice}</p>}
        {live && where === 'app' && !receipt && !handoff && (
          <p className="text-xs text-ink-muted" data-testid="sim-draft">
            Bozza salvata sul server: la ritrovi in Oggi per 12 ore{chat.active ? ', o in chat scrivendo «riprendi»' : ''}.
          </p>
        )}
        {handoff && !receipt && (
          <div className="space-y-2 rounded-lg border border-border bg-surface-2 px-3 py-3 text-sm text-ink" data-testid="sim-handoff">
            <p className="font-semibold">In chat scrivi «riprendi»: trovi questa simulazione con saldo e piano riletti.</p>
            <p className="text-ink-muted">Da lì in poi conta l&apos;ultima versione: se la cambi in chat, questa pagina te lo dice e si aggiorna.</p>
            {chat.href && <a href={chat.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Apri la chat</a>}
          </div>
        )}
      </div>

      {past && !receipt && <p className="rounded-lg bg-surface-offset px-3 py-2 text-sm text-ink">È un giorno passato: la simulazione non salva un piano per ieri.</p>}

      {receipt ? (
        <Card className="border-success-soft" data-testid="sim-receipt">
          <CardBody className="space-y-3">
            <p className="text-lg font-semibold text-success-strong">
              {receipt.lines[0] ?? 'Piano salvato in bozza.'}
            </p>
            <ul className="space-y-1 text-sm text-ink">
              {receipt.lines.slice(1).filter((l) => !/^Apri il piano/u.test(l)).map((l) => <li key={l}>{l}</li>)}
            </ul>
            <p className="text-xs text-ink-muted">Il magazzino non si muove finché non completi la produzione. Nessun ordine è stato preparato o inviato.</p>
            <div className="flex flex-col gap-2 sm:flex-row">
              {receipt.planId
                ? <ButtonLink href={`/production/${receipt.planId}`} variant="primary" data-testid="sim-open-plan">{planLabel}</ButtonLink>
                : <ButtonLink href="/production" variant="primary" data-testid="sim-open-plan">{planLabel}</ButtonLink>}
              {receipt.short && receipt.planId && (
                <ButtonLink href={`/production/${receipt.planId}#plan-atto`} variant="secondary" data-testid="sim-draft-order">
                  Prepara ordine in bozza (facoltativo)
                </ButtonLink>
              )}
              <ButtonLink href="/dashboard" variant="ghost">Torna a Oggi</ButtonLink>
            </div>
          </CardBody>
        </Card>
      ) : (
        <>
          {resolution.kind === 'missing_yield' && (
            <Card data-testid="sim-yield">
              <CardBody className="space-y-3">
                <label htmlFor="sim-yield-input" className="block text-lg font-semibold text-ink">{yieldQuestion(resolution.recipeName)}</label>
                <div className="flex gap-2">
                  <input id="sim-yield-input" inputMode="numeric" type="number" min={1} value={yieldDraft}
                    onChange={(e) => setYieldDraft(e.target.value)} placeholder="es. 20"
                    className="min-h-[44px] w-28 rounded-xl border border-border bg-surface-2 px-3 font-mono text-base" />
                  <Button onClick={() => answerYield(resolution.recipeId)}>Usa questa resa</Button>
                </div>
                <p className="text-xs text-ink-muted">Vale solo per questa simulazione: la ricetta non cambia. Giorno e altre righe restano come sono.</p>
              </CardBody>
            </Card>
          )}

          {resolution.kind === 'needs_mode' && (
            <Card data-testid="sim-mode">
              <CardBody className="space-y-3">
                <p className="text-base font-semibold text-ink">
                  Per {day} c&apos;è già una bozza: {resolution.plan.items.map((i) => `${world.recipes.find((r) => r.id === i.recipeId)?.name ?? 'Ricetta'} ${doses(i.batchCount)}`).join(', ')}.
                  {' '}Le quantità che hai chiesto sostituiscono quelle del piano o si aggiungono?
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => commit(lines, 'replace')}>Sostituiscono</Button>
                  <Button variant="secondary" onClick={() => commit(lines, 'add')}>Si aggiungono</Button>
                </div>
              </CardBody>
            </Card>
          )}

          {(resolution.kind === 'plan_locked' || resolution.kind === 'unknown_recipe') && (
            <p className="rounded-lg bg-surface-offset px-3 py-2 text-sm text-ink" role="status">
              {resolution.kind === 'plan_locked'
                ? `Il piano di ${day} non è più una bozza: la simulazione non lo riscrive.`
                : 'Una ricetta della simulazione non è più disponibile: riparti dalla domanda.'}
            </p>
          )}

          {result && answer && (
            <>
              <section className={cn('space-y-2 rounded-xl border p-4', tone)} data-testid="sim-answer" aria-live="polite">
                <p className="text-lg font-semibold leading-snug text-ink">{answer.headline}.</p>
                {/* Ciò che cambia la decisione, con le quantità: piani di prima, piani dopo scoperti, lotti scaduti, parte nota. */}
                {answer.first.map((t) => <p key={t} className="text-sm text-ink" data-testid="sim-first">{t}</p>)}
                {pickupLines.map((t) => <p key={t} className="text-sm text-ink" data-testid="sim-pickups">{t}</p>)}
                {answer.complete.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {answer.complete.map((r) => (
                      <ButtonLink key={r.recipeId} href={`/recipes/${r.recipeId}/edit`} size="sm" variant="secondary" data-testid="sim-complete-recipe">
                        Completa la ricetta {r.recipeName}
                      </ButtonLink>
                    ))}
                  </div>
                )}
                {result.fit && (
                  <div className="space-y-2">
                    <p className="text-sm text-ink">{fitText(result, dayLabel)}</p>
                    {result.fit.maxBatches > 0 && (
                      <Button size="sm" variant="secondary" data-testid="sim-use-fit" onClick={() => setBatches(result.fit!.recipeId, result.fit!.maxBatches)}>
                        Usa {result.fit.maxPieces !== null ? `${formatQuantityFull(result.fit.maxPieces)} ${pieceName(result.fit.recipeName, result.fit.maxPieces)}` : doses(result.fit.maxBatches)}
                      </Button>
                    )}
                  </div>
                )}
              </section>

              <Card data-testid="sim-lines">
                <CardBody className="space-y-4">
                  <h2 className="text-base font-semibold text-ink">Quantità</h2>
                  <ul className="space-y-4">
                    {result.lines.map((l) => (
                      <li key={l.recipeId} className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-semibold text-ink">{l.recipeName}</p>
                          <p className="text-sm text-ink-muted" data-testid={`sim-line-${l.recipeId}`}>
                            {/* Dosi e ciò che ne esce: pezzi e porzioni distinti («3 dosi → 3 crostate (24 porzioni)»). */}
                            {doseOutputText(l)}
                            {l.piecesPerBatch !== null ? ` · ${formatQuantityFull(l.piecesPerBatch)} per dose` : ''}
                            {result.incomplete.some((r) => r.recipeId === l.recipeId) ? ' · senza ingredienti registrati' : ''}
                            {l.yieldSource === 'simulation' ? ' · resa di simulazione' : ''}
                            {l.untouched ? ' · già nel piano' : l.before !== null ? ` · nel piano: ${doses(l.before)}` : ''}
                          </p>
                        </div>
                        <QuantityStepper value={String(l.batches)} min={0.5} fractional label={`dosi di ${l.recipeName}`}
                          onChange={(v) => { const n = Number(v); if (n > 0 && n <= 999 && Number(n.toFixed(4)) === n) setBatches(l.recipeId, n); }} />
                      </li>
                    ))}
                  </ul>
                </CardBody>
              </Card>

              <Card data-testid="sim-calc">
                <CardBody className="space-y-3">
                  <h2 className="text-base font-semibold text-ink">Il calcolo</h2>
                  <ul className="space-y-3">
                    {result.needs.map((n) => (
                      <li key={n.ingredientId} className="space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-ink">{n.name}</span>
                          <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold',
                            n.status === 'short' ? 'bg-danger-light text-danger-hover' : n.status === 'ok' ? 'bg-success-light text-success-strong' : 'bg-warning-light text-warning-strong')}>
                            {n.status === 'short' ? `manca ${amountText(n.shortage, n.unit)}` : n.status === 'ok' ? 'basta' : n.status === 'unknown' ? 'saldo sconosciuto' : 'unità da correggere'}
                          </span>
                        </div>
                        <p className="text-sm text-ink-muted">
                          {n.parts.map((p) => `${p.recipeName} ${doses(p.batches)} × ${amountText(p.perBatch, n.unit)}`).join(' + ')}
                          {' = '}{amountText(n.required, n.unit)}
                          {n.stock !== null ? ` · in magazzino ${amountText(n.stock, n.unit)}` : ''}
                          {committedBeforeText(n, dayLabel) ? ` · ${committedBeforeText(n, dayLabel)}` : ''}
                        </p>
                      </li>
                    ))}
                  </ul>
                  {incomingText({ ...result, verdict: 'covered' }, dayLabel).length > 0 && (
                    <div className="space-y-1 border-t border-divider pt-3" data-testid="sim-incoming">
                      <h3 className="text-sm font-semibold text-ink">In arrivo, non conteggiato</h3>
                      {incomingText({ ...result, verdict: 'covered' }, dayLabel).map((t) => <p key={t} className="text-sm text-ink-muted">{t}</p>)}
                    </div>
                  )}
                  <div className="space-y-1 border-t border-divider pt-3" data-testid="sim-limits">
                    <h3 className="text-sm font-semibold text-ink">Che cosa il calcolo non dice</h3>
                    <p className="text-sm text-ink-muted">{REGISTERED_NOTE}</p>
                    {limitsText(result, dayLabel).map((t) => <p key={t} className="text-sm text-ink-muted">{t}</p>)}
                  </div>
                </CardBody>
              </Card>
            </>
          )}

          <StickyActionBar fixedOnMobile className="lg:static">
            <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
              <p className="min-w-0 text-sm text-ink" data-testid="sim-status">
                {!result ? 'Completa la simulazione'
                  : shortNeed ? shortText(result)
                    : result.incomplete.length > 0 ? `Ricetta da completare: ${result.incomplete.map((r) => r.recipeName).join(', ')}`
                      : result.verdict === 'covered' ? 'Gli ingredienti bastano' : 'Manca un saldo registrato per decidere'}
              </p>
              {canSave ? (
                <Button onClick={save} loading={saving} disabled={!result || past} data-testid="sim-save">
                  {result ? saveLabel(result.verdict) : 'Salva piano'}
                </Button>
              ) : (
                <span className="text-right text-xs text-ink-muted" data-testid="sim-readonly">Sola lettura: il piano lo salva il titolare o chi produce.</span>
              )}
            </div>
          </StickyActionBar>
        </>
      )}
    </div>
  );
}
