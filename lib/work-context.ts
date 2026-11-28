// =============================================================================
// lib/work-context.ts — V7 «Cambio contesto» (firm-off S3, nota vincolante 1)
//
// Il contesto (Laboratorio / Banco / Titolare) è una PREFERENZA DI VISTA
// INIZIALE, ricordata su questo dispositivo (cookie). NON è un permesso:
// cambia solo cosa si vede per primo in Oggi. Cosa si può fare resta deciso da
// RLS, `current_org_role()` e dai controlli nei service (viewer in sola lettura).
// Nessuna UI di assegnazione dei ruoli.
//
// Puro e testato: nome del cookie, formato del valore (legato all'organizzazione,
// così due organizzazioni sullo stesso browser non si scambiano la vista),
// default per ruolo e momento della giornata (ora di Roma).
// =============================================================================

import type { OrgRole } from '@/lib/database.types';

export const WORK_CONTEXTS = ['laboratorio', 'banco', 'titolare'] as const;
export type WorkContext = (typeof WORK_CONTEXTS)[number];

export const WORK_CONTEXT_COOKIE = 'bakeryos_vista_v1';
/** Un anno: è una preferenza, non una sessione. */
export const WORK_CONTEXT_MAX_AGE_S = 365 * 24 * 3600;

export const WORK_CONTEXT_COPY: Record<WorkContext, { label: string; hint: string }> = {
  laboratorio: { label: 'Laboratorio', hint: 'Ricevimenti, produzione, lotti' },
  banco: { label: 'Banco', hint: 'Vendite, ritiri prenotati, chiusura della sera' },
  titolare: { label: 'Titolare', hint: 'Costi, ordini, attività, controlli' },
};

export function isWorkContext(x: unknown): x is WorkContext {
  return typeof x === 'string' && (WORK_CONTEXTS as readonly string[]).includes(x);
}

/**
 * Vista iniziale quando la persona non ne ha scelta una su questo dispositivo.
 * Solo un punto di partenza: il viewer vede la vista di consultazione del
 * titolare (costi, ordini, controlli) perché i gesti di laboratorio e banco gli
 * sarebbero comunque rifiutati dal server.
 */
export function defaultContextForRole(role: OrgRole): WorkContext {
  if (role === 'baker') return 'laboratorio';
  return 'titolare';
}

/** Valore del cookie: `<orgId>:<contesto>`. */
export function serializeWorkContext(orgId: string, ctx: WorkContext): string {
  return `${orgId}:${ctx}`;
}

/**
 * Legge il cookie in modo difensivo: valore assente, malformato, di un'altra
 * organizzazione o con un contesto sconosciuto ⇒ null (si usa il default).
 */
export function parseWorkContext(raw: string | undefined | null, orgId: string): WorkContext | null {
  if (!raw || raw.length > 80) return null;
  const i = raw.lastIndexOf(':');
  if (i <= 0) return null;
  const org = raw.slice(0, i);
  const ctx = raw.slice(i + 1);
  if (org !== orgId) return null;
  return isWorkContext(ctx) ? ctx : null;
}

export function resolveWorkContext(
  raw: string | undefined | null,
  orgId: string,
  role: OrgRole,
): { context: WorkContext; chosen: boolean } {
  const parsed = parseWorkContext(raw, orgId);
  return parsed ? { context: parsed, chosen: true } : { context: defaultContextForRole(role), chosen: false };
}

// ── Momento della giornata ───────────────────────────────────────────────────

export type DayMoment = 'mattino' | 'servizio' | 'sera';

/** Stessa soglia serale di «Chiudi la giornata» (lib/close-day EVENING_HOUR). */
export const SERVICE_FROM_HOUR = 11;
export const EVENING_FROM_HOUR = 17;

export function dayMoment(romeHour: number): DayMoment {
  if (romeHour >= EVENING_FROM_HOUR) return 'sera';
  if (romeHour >= SERVICE_FROM_HOUR) return 'servizio';
  return 'mattino';
}

export const DAY_MOMENT_LABEL: Record<DayMoment, string> = {
  mattino: 'Mattino',
  servizio: 'Servizio',
  sera: 'Sera',
};

export function romeHourOf(now: Date): number {
  return Number(
    new Intl.DateTimeFormat('it-IT', { hour: 'numeric', hour12: false, timeZone: 'Europe/Rome' }).format(now),
  );
}
