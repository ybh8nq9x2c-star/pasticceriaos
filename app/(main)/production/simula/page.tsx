// =============================================================================
// app/(main)/production/simula/page.tsx — «Cosa riesco a produrre?» (Server Component).
//
// Quattro ingressi, una sola simulazione (modules/production/simulation.ts, la stessa della chat):
//   ?proposta=<id>   la simulazione aperta in chat (link «Apri nell'app»): stessa riga, stessa revisione;
//   ?piano=<id>      «Verifica cosa manca» dal dettaglio del piano: giorno e righe già scelti;
//   ?q=<domanda>     la domanda scritta in Oggi, letta dall'interprete deterministico della chat (zero AI);
//   ?data=&r=&m=&y=  lo stato della pagina stessa, per ritrovarla uguale dopo un ricaricamento.
// I dati si leggono qui una volta (production.loadSimulationWorld, con la sessione); la pagina ricalcola a ogni
// tocco senza tornare al server e rilegge solo al salvataggio.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { NotFoundError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import { getPlan, loadSimulationWorld } from '@/modules/production/service';
import type { ExistingMode } from '@/modules/production/simulation';
import { loadCatalog } from '@/modules/whatsapp/catalog';
import type { CheckPayload } from '@/modules/whatsapp/handlers/simulation';
import { interpret, type Outcome } from '@/modules/whatsapp/interpret';
import { formatDate, romeDay } from '@/modules/whatsapp/language';
import { getLinkedSimulation, type LinkedSimulation } from '@/modules/whatsapp/site-simulation';
import { readChannel } from '../../dashboard/read-channel';
import { SimulationClient, type SimLineState } from './SimulationClient';

export const metadata: Metadata = { title: 'Cosa riesco a produrre' };

type Search = { proposta?: string; piano?: string; q?: string; data?: string; r?: string; m?: string; y?: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const ISO = /^\d{4}-\d{2}-\d{2}$/u;

interface Start { planDate: string; lines: SimLineState[]; existing: ExistingMode | null }

function fromPayload(p: CheckPayload): Start {
  return {
    planDate: p.planDate,
    existing: p.existing ?? null,
    lines: p.items.map((i) => ({
      recipeId: i.recipeId, recipeName: i.recipeName, pieces: i.requestedPieces,
      batches: i.requestedPieces === null ? i.batchCount : null, yieldOverride: i.yieldOverride ?? null,
    })),
  };
}

/** La domanda di Oggi, con l'interprete della chat. Senza giorno si intende domani, e lo si dice. */
function fromQuestion(q: string, today: string, catalog: Awaited<ReturnType<typeof loadCatalog>>): { start: Start | null; assumed: boolean } {
  const pick = (outcomes: Outcome[]): Start | null => {
    for (const o of outcomes) {
      if (o.type === 'write' && o.draft.actionId === 'production.plan_check') return fromPayload(o.draft.payload as CheckPayload);
      if (o.type === 'ask' && o.pending.frame.kind === 'check') {
        const f = o.pending.frame;
        const names = new Map(catalog.recipes.map((r) => [r.id, r.name]));
        return {
          planDate: f.date, existing: f.existing ?? null,
          lines: f.items.map((i) => ({
            recipeId: i.recipeId, recipeName: names.get(i.recipeId) ?? 'Ricetta',
            pieces: i.unit === 'batches' ? null : i.amount, batches: i.unit === 'batches' ? i.amount : null, yieldOverride: f.yields?.[i.recipeId] ?? null,
          })),
        };
      }
    }
    return null;
  };
  const direct = pick(interpret(q, { today, catalog }));
  if (direct) return { start: direct, assumed: false };
  return { start: pick(interpret(`Per domani ${q}`, { today, catalog })), assumed: true };
}

/** Lo stato salvato nell'indirizzo: r=<ricetta>.<n>p|b,…  y=<ricetta>.<resa>  m=add|replace. */
function fromParams(sp: Search, catalog: Awaited<ReturnType<typeof loadCatalog>>): Start | null {
  if (!sp.data || !ISO.test(sp.data) || !sp.r) return null;
  const names = new Map(catalog.recipes.map((r) => [r.id, r.name]));
  const yields = new Map((sp.y ?? '').split(',').map((x) => x.split('.')).filter(([id, n]) => UUID.test(id ?? '') && Number(n) > 0).map(([id, n]) => [id, Number(n)]));
  const lines: SimLineState[] = [];
  for (const part of sp.r.split(',').slice(0, 5)) {
    const m = /^([0-9a-f-]{36})\.(\d{1,6}(?:\.\d{1,4})?)([pb])$/u.exec(part);
    if (!m || !UUID.test(m[1]) || Number(m[2]) <= 0 || (m[3] === 'p' && !Number.isInteger(Number(m[2])))) continue;
    lines.push({
      recipeId: m[1], recipeName: names.get(m[1]) ?? 'Ricetta',
      pieces: m[3] === 'p' ? Number(m[2]) : null, batches: m[3] === 'b' ? Number(m[2]) : null, yieldOverride: yields.get(m[1]) ?? null,
    });
  }
  if (lines.length === 0) return null;
  return { planDate: sp.data, lines, existing: sp.m === 'add' || sp.m === 'replace' ? sp.m : null };
}

export default async function SimulaPage(props: { searchParams: Promise<Search> }) {
  const sp = await props.searchParams;
  const session = await requireSession();
  const today = romeDay(new Date());
  const catalog = await loadCatalog();

  let start: Start | null = null;
  let linked: LinkedSimulation | null = null;
  let source: 'chat' | 'bozza' | 'piano' | 'oggi' | 'pagina' = 'pagina';
  let back = { href: '/production', label: 'Produzione' };
  let assumed = false;
  let unreadable: string | null = null;

  if (sp.proposta && UUID.test(sp.proposta)) {
    try {
      linked = await getLinkedSimulation(sp.proposta);
    } catch (error) {
      if (error instanceof NotFoundError) notFound();
      throw error;
    }
    start = fromPayload(linked.payload);
    source = linked.where === 'chat' ? 'chat' : 'bozza';
  } else if (sp.piano && UUID.test(sp.piano)) {
    const plan = await getPlan(sp.piano).catch((error) => { if (error instanceof NotFoundError) notFound(); throw error; });
    const yields = new Map(catalog.recipes.map((r) => [r.id, r.piecesPerBatch]));
    start = {
      planDate: plan.planDate, existing: 'replace',
      lines: plan.items.map((i) => {
        const perBatch = Number.isInteger(i.batchCount) ? yields.get(i.recipeId) ?? null : null;
        return { recipeId: i.recipeId, recipeName: i.recipeName, pieces: perBatch ? i.batchCount * perBatch : null, batches: perBatch ? null : i.batchCount, yieldOverride: null };
      }),
    };
    source = 'piano';
    back = { href: `/production/${plan.id}`, label: 'Piano' };
  } else if (sp.q) {
    const q = sp.q.slice(0, 300);
    const read = fromQuestion(q, today, catalog);
    start = read.start;
    assumed = read.assumed && !!read.start;
    source = 'oggi';
    back = { href: '/dashboard', label: 'Oggi' };
    if (!start) unreadable = q;
  } else {
    start = fromParams(sp, catalog);
  }

  if (!start || start.lines.length === 0) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 p-4 sm:p-6">
        <Link href={back.href} className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold hover:underline">
          <ArrowLeft size={16} aria-hidden="true" /> {back.label}
        </Link>
        <h1 className="text-2xl font-bold text-ink">Cosa riesco a produrre</h1>
        <p className="text-sm text-ink" role="status">
          {unreadable
            ? <>Non ho capito «{unreadable}». Scrivi il giorno, le ricette e le quantità, ad esempio «Per domani riesco a fare 60 brioche e 3 crostate?».</>
            : <>Scrivi in Oggi che cosa vuoi produrre, ad esempio «Per domani riesco a fare 60 brioche e 3 crostate?».</>}
        </p>
        <form action="/production/simula" method="get" className="flex gap-2">
          <label htmlFor="sim-q" className="sr-only">Domanda</label>
          <input id="sim-q" name="q" defaultValue={unreadable ?? ''} placeholder="Per domani riesco a fare…"
            className="min-h-[44px] flex-1 rounded-xl border border-border bg-surface-2 px-3 text-base" />
          <button type="submit" className="min-h-[44px] rounded-xl bg-primary px-4 text-sm font-semibold text-primary-fg">Verifica</button>
        </form>
      </div>
    );
  }

  const [{ world, fingerprint }, channel] = await Promise.all([
    loadSimulationWorld({ planDate: start.planDate, recipeIds: [...new Set(start.lines.map((l) => l.recipeId))] }),
    // Solo per proporre «Continua in chat» a chi ha collegato la propria chat: senza, la pagina funziona uguale.
    readChannel(session.organizationId, session.role).catch(() => ({ kind: 'none' as const })),
  ]);
  const chatActive = channel.kind === 'telegram_active' || channel.kind === 'telegram_test' || channel.kind === 'whatsapp_active';
  const chatHref = channel.kind === 'telegram_active' ? channel.href : channel.kind === 'whatsapp_active' ? channel.href : null;
  const dates = new Set([world.date, ...world.incoming.map((i) => i.expectedDate).filter((d): d is string => !!d), ...Object.values(world.committed).flatMap((c) => [...c.before.dates, ...c.after.dates])]);
  const labels = Object.fromEntries([...dates].map((d) => [d, formatDate(d, today)]));

  return (
    <SimulationClient
      world={world}
      fingerprint={fingerprint}
      initial={start}
      linked={linked}
      source={source}
      back={back}
      assumedTomorrow={assumed}
      canSave={session.role !== 'viewer'}
      chat={{ active: chatActive, href: chatHref }}
      labels={labels}
      past={start.planDate < today}
    />
  );
}
