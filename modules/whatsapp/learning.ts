import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import manifest from '../../package.json';
import type { Inbound } from './meta';

type Change = { id: string; status: string; revision: number; changed_at: string };
type Category = 'infrastructure' | 'business' | 'software' | 'model' | 'unknown';
type Capture = {
  origin?: Inbound['telegramOrigin']; candidate?: string; pendingInput?: boolean;
  observationStarted?: number;
  captureState?: 'excluded' | 'filtered' | 'unavailable' | 'candidate'; pilot?: boolean;
  org: string; event: string | null; changes: Change[]; error?: Category;
  path?: string; attempted?: boolean; attempt: string; started: number; action?: string;
};
type Phase = 'start' | 'change' | 'finish' | 'duplicate';
// null distingue un turno escluso da una notifica asincrona senza turno.
const active = new AsyncLocalStorage<Capture | null>();
// Resta legato al turno anche se il pilota viene spento durante la RPC.
export function isPilotTurn(eventId: string): boolean {
  const turn = active.getStore();
  return turn?.event === eventId && turn.pilot === true;
}

function pilotOrgs() {
  if (process.env.PILOT_METADATA !== 'on' || process.env.PILOT_ORG_ID || process.env.LEARNING_CAPTURE === 'on') return null;
  const ids = (process.env.PILOT_ORG_IDS ?? '').split(',').map(id => id.trim().toLowerCase()).sort();
  return ids.length === 2 && ids[0] !== ids[1] &&
    ids.every(id => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) ? ids : null;
}
const enabled = (org: string) => !process.env.PILOT_ORG_IDS && process.env.PILOT_METADATA !== 'on' && process.env.LEARNING_CAPTURE === 'on' &&
  !!org && process.env.LEARNING_ORG_ID === org;
const counters = { submitted: 0, acknowledged: 0, retried: 0, failed: 0, overflow: 0, stopped: 0 };
type Job = { org: string; tries: number; payload: Record<string, unknown> };
let inFlight = 0;
const queue: Job[] = [];
const outstanding = new Set<Job>();

/** Contatori di processo. Una RPC riuscita può anche essere stata ignorata dagli interruttori SQL. */
export function learningStats() {
  return { ...counters, pending: outstanding.size };
}

function pump() {
  while (inFlight < 4 && queue.length) {
    const job = queue.shift()!;
    if (!enabled(job.org)) {
      outstanding.delete(job);
      counters.stopped++;
      continue;
    }
    inFlight++;
    void deliver(job);
  }
}

async function deliver(job: Job) {
  try {
    const db = createAdminClient() as unknown as SupabaseClient;
    const { error } = await db.rpc('learning_capture', job.payload).abortSignal(AbortSignal.timeout(1500));
    if (error) throw new Error('RPC');
    counters.acknowledged++;
    outstanding.delete(job);
  } catch {
    // Solo la RPC di osservazione. Il tentativo e le chiavi delle revisioni restano identici.
    if (++job.tries < 3 && enabled(job.org)) {
      counters.retried++;
      setTimeout(() => { queue.push(job); pump(); }, job.tries === 1 ? 150 : 750).unref();
    } else {
      outstanding.delete(job);
      counters.failed++;
      console.warn('[learning] invio esaurito', learningStats());
    }
  } finally {
    inFlight--;
    queueMicrotask(pump);
  }
}

function enqueue(batch: Capture, phase: Phase, changes: Change[] = []) {
  if (!enabled(batch.org)) return;
  if (outstanding.size >= 256) {
    if (++counters.overflow % 100 === 1) console.warn('[learning] coda piena', learningStats());
    return;
  }
  const job = { org: batch.org, tries: 0, payload: {
    p_org: batch.org, p_event: batch.event, p_changes: changes,
    p_meta: {
      phase, attempt: batch.attempt, software: manifest.version,
      git: process.env.RAILWAY_GIT_COMMIT_SHA ?? null,
      deploy: process.env.RAILWAY_DEPLOYMENT_ID ?? null,
      interpreter: 2, instructions: 1, error: batch.error ?? null,
      action: batch.action ?? null,
      elapsed_ms: phase === 'finish' ? Math.round(performance.now() - batch.started) : null,
    },
  } };
  counters.submitted++;
  outstanding.add(job);
  queue.push(job);
  queueMicrotask(pump);
}

function capture(org: string, event: string | null): Capture {
  return { org, event, changes: [], attempt: randomUUID(), started: performance.now() };
}

export function noteDuplicate(org: string, event: string) {
  if (enabled(org)) enqueue(capture(org, event), 'duplicate');
}

export function observeTurn<T>(org: string, event: string, run: () => Promise<T>, origin?: Inbound['telegramOrigin'], input?: string): Promise<T> {
  if (process.env.PILOT_METADATA === 'on') {
    if (!pilotOrgs()?.includes(org)) return active.run(null, run);
    const body = origin && process.env.PILOT_TEXTS === 'on' ? input?.trim() : undefined;
    const candidate = body && JSON.stringify(body).length <= 2000 &&
      !/https?:|@|bearer|password|token|secret|api.key|collega\s+\d|\u0000/iu.test(body) ? body : undefined;
    // Capture before dispatch. Never put the original in the metadata or domain transcript.
    const captureState: Capture['captureState'] = process.env.PILOT_TEXTS !== 'on' ? 'excluded'
      : !body ? 'unavailable' : candidate ? 'candidate' : 'filtered';
    const scope = { ...capture(org, event), origin, candidate, captureState, pilot: true };
    return active.run(scope, async () => {
      try { return await run(); } catch (error) { noteError('unknown'); throw error; }
      finally { scope.candidate = undefined; }
    });
  }
  if (!enabled(org)) return run();
  const batch = capture(org, event);
  return active.run(batch, async () => {
    enqueue(batch, 'start');
    try {
      return await run();
    } catch (error) {
      noteError('unknown');
      throw error;
    } finally {
      enqueue(batch, 'finish', batch.changes.slice());
    }
  });
}

export function notePath(path: 'button' | 'recipes' | 'routing' | 'understand' | 'rephrase' | 'media') {
  const b = active.getStore();
  if (!b) return;
  b.path = path;
  if (path === 'understand' || path === 'rephrase' || path === 'media') b.attempted = true;
}

export function noteAction(action: string) {
  const batch = active.getStore();
  if (batch && /^[a-z]+(\.[a-z_]+)+$/.test(action)) batch.action ??= action;
}

export function noteError(category: Category) {
  const batch = active.getStore();
  if (batch) batch.error ??= category;
}

export function noteProposal(row: {
  id: string; organization_id: string; revision: number; status: string; updated_at: string;
}) {
  if (!enabled(row.organization_id)) return;
  const change = { id: row.id, revision: row.revision, status: row.status, changed_at: row.updated_at };
  const batch = active.getStore() ?? capture(row.organization_id, null);
  if (batch.org !== row.organization_id) return;
  batch.changes.push(change);
  enqueue(batch, 'change', [change]);
}

export function noteModelFailure(outcome: string | null) {
  if (!outcome || outcome === 'ok') return;
  if (['timeout', 'rete', 'http', 'non_configurato'].includes(outcome)) noteError('infrastructure');
  else if (['troncata', 'rifiuto', 'risposta_non_valida', 'senza_contenuto_leggibile'].includes(outcome)) noteError('model');
  else noteError('unknown');
}

// PILOTA-002. La RPC determina l'organizzazione dal record e controlla la coppia autorizzata.
const diagnostics = { missed: 0, repeated: 0, divergent: 0, retried: 0, recovered: 0, denied: 0 };
export function journalStats() { return { ...diagnostics }; }

export async function publishObservation(entity: string, target: string, expected: string, ver: number | null) {
  try {
    const orgs = pilotOrgs();
    if (!orgs) return;
    const batch = active.getStore();
    if (batch === null || (batch && !orgs.includes(batch.org))) return;
    const candidate = entity === 'whatsapp_events' && batch?.event === target &&
      process.env.PILOT_TEXTS === 'on' ? batch.candidate : undefined;
    if (candidate && batch) batch.observationStarted ??= performance.now();
    const h = {
      capture: entity === 'whatsapp_events' ? batch?.captureState : undefined,
      hasInput: !!candidate,
      telegramDate: batch?.origin?.telegramDate, updateId: batch?.origin?.updateId,
      orgs, org: batch?.org, path: batch?.path, attempted: batch?.attempted, event: batch?.event, action: batch?.action, error: batch?.error, attempt: batch?.attempt,
      software: manifest.version, git: process.env.RAILWAY_GIT_COMMIT_SHA,
      deployment: process.env.RAILWAY_DEPLOYMENT_ID, history: process.env.PILOT_HISTORY === 'on',
      texts: process.env.PILOT_TEXTS === 'on',
    };
    const client = createAdminClient() as unknown as SupabaseClient;
    const canSend = () => !!candidate && batch?.candidate === candidate &&
      process.env.PILOT_TEXTS === 'on' && pilotOrgs()?.join() === orgs.join();
    // I recuperi ripartono dai metadati, senza richiamare motore o trasporto.
    const finalCheck = entity === 'whatsapp_events' && batch?.event === target && batch.pendingInput === true;
    if (finalCheck) batch.pendingInput = false;
    const resumable = entity === 'delivery' || (entity === 'whatsapp_events' && !!batch?.origin && batch.event === target);
    let phase = entity === 'delivery' ? 'delivery' : 'metadata';
    for (const resume of finalCheck ? [true] : [false, true]) {
      if (resume) {
        if (!resumable || pilotOrgs()?.join() !== orgs.join() || (candidate && !canSend())) break;
        if (candidate && batch?.observationStarted !== undefined &&
            performance.now() - batch.observationStarted >= 4500) break;
        diagnostics.retried++;
      }
      const call = async (input?: string) => {
        phase = input ? 'input' : entity === 'delivery' ? 'delivery' : 'metadata';
        const signal = AbortSignal.timeout(resume ? 600 : 350);
        try {
          const { data, error, status } = await client.rpc('pilot_observe', {
            entity, target, expected, ver, h: { ...h, ...(resume ? {resume:true} : {}), ...(input ? {input} : {}) },
          }).abortSignal(signal);
          if (!error) return data;
          if (signal.aborted || [0, 408, 429, 500, 502, 503, 504].includes(status)) return 'busy';
          return 'error';
        } catch (error) {
          if (signal.aborted) return 'busy';
          throw error;
        }
      };
      let data = await call();
      if (data === 'need_input' && canSend()) {
        data = await call(candidate);
        if (data !== 'saved' && data !== 'busy' && data !== 'denied') data = 'error';
      }
      if (data === 'busy' && resumable && !resume) {
        console.warn('[pilot] recupero', phase);
        await new Promise(resolve => setTimeout(resolve, 65));
        continue;
      }
      if (data === 'denied') {
        diagnostics.denied++;
        console.warn('[pilot] negato', phase);
        return;
      }
      if (data === 'saved') {
        if (resume) {
          diagnostics.recovered++;
          console.info('[pilot] recuperato', phase);
        }
        // Solo una consegna confermata può sbloccare l'ultima verifica del turno.
        if (entity === 'delivery' && batch?.pendingInput && batch.event === target) {
          if (batch.candidate && process.env.PILOT_TEXTS === 'on' && batch.observationStarted !== undefined && performance.now() - batch.observationStarted < 4500) {
            await publishObservation('whatsapp_events', target, 'done', null);
          } else batch.pendingInput = false;
        }
        return;
      }
      if (data === 'repeat' && !resume) { diagnostics.repeated++; return; }
      if (data === 'divergent') { console.warn('[pilot] conflitti', ++diagnostics.divergent); return; }
      if (data === 'busy' && !finalCheck && candidate && batch && expected === 'done') {
        batch.pendingInput = true;
      }
      console.warn('[pilot] incompleto', phase, ++diagnostics.missed);
      return;
    }
    diagnostics.missed++;
    console.warn('[pilot] recupero sospeso', phase);
  } catch {
    console.warn('[pilot] osservazioni incomplete', ++diagnostics.missed);
  }
}
