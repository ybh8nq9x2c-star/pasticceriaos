// =============================================================================
// modules/production/actions.ts
// Server Actions per production plans.
// =============================================================================

'use server';

import { cookies } from 'next/headers';
import { requireSession } from '@/modules/identity/service';
import { listRecipes } from '@/modules/catalog/service';
import { favoritesCookie, favoriteIds } from './favorites';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import { getCustomerOrdersForDate } from '@/modules/customers/service';
import * as service from './service';

// ── Letture on-demand del form piano (P0-1: via le fetch client mute) ─────────
// Contratto ONESTO: o dati, o un errore leggibile — mai [] su failure.

const previewItemsSchema = z
  .array(z.object({ recipeId: z.string().uuid(), batchCount: z.coerce.number().positive() }))
  .max(200);

export type PreviewRequirementsResult =
  | { ok: true; requirements: Awaited<ReturnType<typeof service.computePlanRequirements>> }
  | { ok: false; error: string };

/** Fabbisogno LIVE per un piano non salvato (chiamato debounced dal form). */
export async function previewRequirementsAction(rawItems: unknown, planDate?: string): Promise<PreviewRequirementsResult> {
  try {
    const items = previewItemsSchema.parse(rawItems);
    if (items.length === 0) return { ok: true, requirements: [] };
    const requirements = await service.computePlanRequirements(items, planDate);
    return { ok: true, requirements };
  } catch (err) {
    return { ok: false, error: getErrorMessage(err) };
  }
}

export interface PlanDateOrder {
  id: string;
  customerName: string;
  pickupTime: string | null;
  items: { recipeId: string | null; recipeName: string | null; description: string; quantity: number }[];
}

export type OrdersForDateResult =
  | { ok: true; orders: PlanDateOrder[] }
  | { ok: false; error: string };

/** Ordini clienti con ritiro nella data scelta (il piano li deve coprire). */
export async function ordersForPlanDateAction(date: string): Promise<OrdersForDateResult> {
  try {
    const parsed = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data non valida').parse(date);
    const orders = await getCustomerOrdersForDate(parsed);
    return {
      ok: true,
      orders: orders.map((o) => ({
        id: o.id,
        customerName: o.customerName,
        pickupTime: o.pickupTime,
        items: o.items.map((i) => ({
          recipeId: i.recipeId,
          recipeName: i.recipeName,
          description: i.description,
          quantity: i.quantity,
        })),
      })),
    };
  } catch (err) {
    return { ok: false, error: getErrorMessage(err) };
  }
}

/** V5: l'esito porta l'id del piano (e se era un ritentativo già salvato). */
export type CreatePlanState = ActionState | { status: 'success'; message?: string; planId: string; replayed: boolean };

export async function createPlanAction(
  _prev: CreatePlanState,
  formData: FormData,
): Promise<CreatePlanState> {
  let plan: Awaited<ReturnType<typeof service.createPlan>>;
  try {
    const rawItems = formData.get('items');
    const items = rawItems ? JSON.parse(rawItems as string) : [];

    plan = await service.createPlan({
      planDate:   formData.get('planDate'),
      notes:      formData.get('notes'),
      items,
      requestKey: formData.get('requestKey') ?? undefined,
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/production');
  return {
    status: 'success',
    message: plan.replayed ? 'Piano già salvato da questa bozza: nessun doppione.' : 'Piano di produzione creato.',
    planId: plan.id,
    replayed: plan.replayed,
  };
}

export async function updatePlanAction(
  id: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const rawItems = formData.get('items');
    const items = rawItems ? JSON.parse(rawItems as string) : undefined;

    await service.updatePlan(id, {
      planDate: formData.get('planDate'),
      notes:    formData.get('notes'),
      status:   formData.get('status'),
      ...(items !== undefined ? { items } : {}),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/production');
  revalidatePath(`/production/${id}`);
  return { status: 'success', message: 'Piano aggiornato.' };
}

/** V5 (T5): l'esito porta il piano del giorno, dove si legge l'esito completo. */
export type QuickProduceState = ActionState | { status: 'success'; message?: string; planId: string | null };

export async function saveFavoritesAction(_prev: ActionState, data: FormData): Promise<ActionState> {
  try {
    const session = await requireSession();
    if (session.role === 'viewer') return { status: 'error', error: 'Profilo in sola lettura.' };
    const ids = favoriteIds.safeParse(data.getAll('recipe'));
    if (!ids.success) return { status: 'error', error: 'Scegli al massimo quattro ricette diverse.' };
    const active = new Set((await listRecipes()).map(r => r.id));
    if (ids.data.some(id => !active.has(id))) return { status: 'error', error: 'Una ricetta non è più disponibile.' };
    (await cookies()).set(favoritesCookie(session), ids.data.join(','), {
      httpOnly: true, sameSite: 'lax', path: '/production', maxAge: ids.data.length ? 31536000 : 0,
    });
    revalidatePath('/production');
    return { status: 'success' };
  } catch (error) {
    return { status: 'error', error: getErrorMessage(error) };
  }
}

export async function quickProduceAction(
  _prev: QuickProduceState,
  formData: FormData,
): Promise<QuickProduceState> {
  let res: Awaited<ReturnType<typeof service.quickProduce>>;
  try {
    res = await service.quickProduce({
      recipeId:   formData.get('recipeId'),
      batchCount: formData.get('batchCount'),
      // 092: ottenuto effettivo (facoltativo), chiave del comando e impronta della ricetta mostrata.
      actualOutput: formData.get('actualOutput'),
      usage: formData.get('usage'),
      requestKey: formData.get('requestKey'),
      expectedFingerprint: formData.get('expectedFingerprint'),
    });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/inventory', 'layout');
  revalidatePath('/inventory/movements');
  revalidatePath('/dashboard');
  revalidatePath('/production');
  revalidatePath('/banco');
  return { status: 'success', message: res.summary, planId: res.planId };
}

export async function completePlanAction(
  id: string,
  options: import('./schemas').CompletePlanOptions = {},
): Promise<ActionState> {
  try {
    // 092: chiave del comando (il reinvio non consuma due volte) e pezzi ottenuti per ricetta.
    await service.completePlan(id, options);
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/production');
  revalidatePath(`/production/${id}`);
  revalidatePath('/inventory', 'layout');
  revalidatePath('/banco');
  return { status: 'success', message: 'Piano completato.' };
}

export async function cancelPlanAction(id: string): Promise<ActionState> {
  try {
    await service.cancelPlan(id);
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }

  revalidatePath('/production');
  revalidatePath(`/production/${id}`);
  return { status: 'success', message: 'Piano cancellato.' };
}

// ── Settimana tipo ───────────────────────────────────────────────────────────

export async function saveWeekTemplateAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const raw = formData.get('items');
    const items = raw ? JSON.parse(raw as string) : [];
    await service.saveWeekTemplate({ items });
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/production/template');
  return { status: 'success', message: 'Settimana tipo salvata.' };
}

export async function applyWeekTemplateAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    // "Applica" salva prima le modifiche correnti (se presenti), poi applica:
    // un'unica azione per il pasticcere (niente "ho salvato?" intermedio).
    const raw = formData.get('items');
    if (raw) await service.saveWeekTemplate({ items: JSON.parse(raw as string) });
    const res = await service.applyWeekTemplate();
    revalidatePath('/production');
    revalidatePath('/dashboard');
    const c = res.created.length;
    const s = res.skipped.length;
    if (c === 0) {
      return { status: 'success', message: s > 0 ? `Tutti i giorni avevano già un piano: niente da creare.` : 'Nessun giorno da pianificare.' };
    }
    return {
      status: 'success',
      message: `Creati ${c} pian${c === 1 ? 'o' : 'i'}${s > 0 ? `, ${s} gi${s === 1 ? 'orno' : 'orni'} già pianificat${s === 1 ? 'o' : 'i'} (saltati).` : '.'}`,
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}
