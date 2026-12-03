// =============================================================================
// modules/sales/actions.ts
// Server Actions per il dominio vendite (deduzione magazzino al momento vendita).
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import { formField, type ActionState } from '@/lib/utils';

/** V5: l'esito porta l'id della vendita, per aprire la ricevuta di passaggio. */
export type RecordSaleState = ActionState | { status: 'success'; message?: string; saleId: string; replayed?: boolean };
import * as analytics from './analytics';
import * as service from './service';

function revalidateSales() {
  revalidatePath('/analytics');
  revalidatePath('/banco');
  revalidatePath('/inventory');
  revalidatePath('/inventory/movements');
  revalidatePath('/dashboard');
}

/**
 * Registra una vendita manuale e deduce il magazzino. Le righe arrivano come
 * JSON nel campo nascosto `lines` (il form client gestisce le righe dinamiche).
 */
export async function recordSaleAction(_prev: RecordSaleState, formData: FormData): Promise<RecordSaleState> {
  let lines: unknown;
  try {
    lines = JSON.parse(formField(formData, 'lines') || '[]');
  } catch {
    return { status: 'error', error: 'Righe vendita non valide.' };
  }

  try {
    const summary = await service.ingestSale('manual', {
      externalSaleId: formField(formData, 'externalSaleId'),
      source: 'manual',
      // B3: il campo data vuoto («adesso» nel form) arriva come "": è assenza, non
      // un valore. Lo schema accetta solo una data o niente; il default è nel service.
      soldAt: formField(formData, 'soldAt') || undefined,
      notes: formField(formData, 'notes'),
      lines,
    });

    revalidateSales();

    const msg =
      summary.linesNeedingAttention > 0
        ? `Vendita registrata. ${summary.linesDeducted}/${summary.linesTotal} righe dedotte — ${summary.linesNeedingAttention} da collegare.`
        : `Vendita registrata: magazzino aggiornato (${summary.movementsCreated} movimenti).`;
    return { status: 'success', message: msg, saleId: summary.saleId };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/**
 * V5 — «Collega e aggiorna»: campi `recipe_<saleLineId>` = ricetta scelta.
 * Scala il banco solo per le righe appena collegate (RPC relink_sale_lines).
 */
export async function linkSaleLinesAction(saleId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const links: { saleLineId: string; recipeId: string }[] = [];
  for (const [key, value] of formData.entries()) {
    if (key.startsWith('recipe_') && typeof value === 'string' && value) {
      links.push({ saleLineId: key.slice('recipe_'.length), recipeId: value });
    }
  }
  try {
    const { linked } = await service.linkSaleLines({ saleId, links });
    revalidateSales();
    revalidatePath(`/sales/${saleId}`);
    return {
      status: 'success',
      message:
        linked > 0
          ? `Collegat${linked === 1 ? 'a 1 riga' : `e ${linked} righe`}: banco aggiornato.`
          : 'Nessuna riga da aggiornare: erano già collegate.',
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/** Storna una vendita (movimenti inversi; la storia non viene modificata). */
export async function reverseSaleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await service.reverseSale({ saleId: formField(formData, 'saleId') });
    revalidateSales();
    return { status: 'success', message: 'Vendita stornata: magazzino ripristinato.' };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/**
 * Regime delle vendite (ADR 015). Solo il titolare, solo dal sito: il database
 * lo verifica di nuovo (P0050) e rifiuta il regime POS senza una cassa collegata
 * e verificata (P0273). Dal regime POS in poi nessuna vendita si inserisce a mano (P0272).
 */
export async function setSalesRegimeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const regime = formField(formData, 'regime');
  if (regime !== 'pos' && regime !== 'manual') return { status: 'error', error: 'Regime non valido.' };
  try {
    const result = await analytics.setSalesRegime(regime);
    revalidatePath('/', 'layout');
    if (!result.changed) return { status: 'success', message: 'Il regime era già questo: nulla è cambiato.' };
    return {
      status: 'success',
      message: regime === 'pos'
        ? 'Regime POS attivo: da ora le vendite nascono solo dagli scontrini della cassa.'
        : 'Regime manuale attivo: le vendite si inseriscono di nuovo a mano.',
    };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

// NB: il collegamento prodotto→ricetta ora ha UNA sola superficie: il wizard
// /sales/pos (upsertPosMappingAction, modules/pos). Il vecchio linkProductAction
// duplicava la mappatura senza porzioni ed è stato rimosso.
