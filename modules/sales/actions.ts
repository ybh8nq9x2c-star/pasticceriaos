// =============================================================================
// modules/sales/actions.ts
// Server Actions per il dominio vendite (deduzione magazzino al momento vendita).
// =============================================================================

'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import { formField, type ActionState } from '@/lib/utils';

/** V5: l'esito porta l'id della vendita, per aprire la ricevuta di passaggio. */
export type RecordSaleState = ActionState | { status: 'success'; message?: string; saleId: string; replayed?: boolean }
  | { status: 'confirm'; warning: SaleWarning; fingerprint: string; changed: boolean };
import * as analytics from './analytics';
import * as service from './service';
import * as counter from './counter-service';
import { saleWarning, type SaleWarning } from './counter-availability';

function revalidateSales() {
  revalidatePath('/analytics');
  revalidatePath('/banco');
  revalidatePath('/inventory/ritiri');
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
    const sale = {
      externalSaleId: formField(formData, 'externalSaleId'),
      source: 'manual',
      // B3: il campo data vuoto («adesso» nel form) arriva come "": è assenza, non
      // un valore. Lo schema accetta solo una data o niente; il default è nel service.
      soldAt: formField(formData, 'soldAt') || undefined,
      notes: formField(formData, 'notes'),
      lines,
    };
    const orderId = formField(formData, 'orderId');
    let summary;
    if (orderId) {
      summary = await service.sellPickup(sale, {
        orderId, requestKey: formField(formData, 'requestKey'), previousSales: formField(formData, 'previousSales'), expectedPaid: formField(formData, 'expectedPaid'),
        collect: formField(formData, 'collect') ?? 0,
      });
      revalidatePath('/customers');
      revalidatePath('/customers/' + orderId);
      revalidatePath('/production');
      revalidatePath('/activity');
    } else {
      const result = await counter.recordManualSale(sale, formField(formData, 'confirmed') || undefined);
      if (result.kind === 'confirm') {
        return { status: 'confirm', warning: saleWarning(result.check), fingerprint: result.fingerprint, changed: result.changed };
      }
      if (result.kind === 'replay') {
        revalidateSales();
        return { status: 'success', message: 'Vendita già registrata.', saleId: result.saleId, replayed: true };
      }
      summary = result.summary;
    }
    revalidateSales();

    const msg = summary.linesAbsorbedByCount
      ? `Vendita registrata. ${summary.linesAbsorbedByCount} rig${summary.linesAbsorbedByCount === 1 ? 'a già inclusa' : 'he già incluse'} nella conta. Movimenti al banco ${summary.movementsCreated}. Righe da collegare ${summary.linesNeedingAttention}.`
      : summary.linesNeedingAttention > 0
        ? `Vendita registrata. ${summary.linesDeducted}/${summary.linesTotal} righe dedotte — ${summary.linesNeedingAttention} da collegare.`
        : `Vendita registrata: magazzino aggiornato (${summary.movementsCreated} movimenti).`;
    return { status: 'success', message: msg, saleId: summary.saleId };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

/** Esito della vendita rapida: registrata, oppure «serve conferma» con l'avviso calcolato sul server. */
export type CounterSaleState = RecordSaleState
  | { status: 'stale'; message: string };

/**
 * Vendita rapida del Banco: prima di scrivere il server rilegge banco e ritiri di oggi. Se il carrello supera i
 * pezzi liberi (o una fonte non si legge) non scrive e chiede conferma; con `confirmed` = impronta dell'avviso
 * visto («Vendi comunque») registra la vendita come sempre. Stessa chiave = stessa vendita, mai due.
 */
export async function recordCounterSaleAction(_prev: CounterSaleState, formData: FormData): Promise<CounterSaleState> {
  let lines: unknown;
  try {
    lines = JSON.parse(formField(formData, 'lines') || '[]');
  } catch {
    return { status: 'error', error: 'Righe vendita non valide.' };
  }
  try {
    const result = await counter.recordCounterSale({
      externalSaleId: formField(formData, 'externalSaleId'),
      confirmed: formField(formData, 'confirmed') || undefined,
      day: formField(formData, 'day') || undefined,
      lines,
    });
    if (result.kind === 'confirm') {
      return { status: 'confirm', warning: saleWarning(result.check), fingerprint: result.fingerprint, changed: result.changed };
    }
    if (result.kind === 'day_changed') {
      // La pagina va riletta con la giornata nuova: senza questo il telefono rimanderebbe sempre il giorno vecchio.
      revalidatePath('/banco');
      const label = new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${result.day}T12:00:00Z`));
      return { status: 'stale', message: `È cambiata la giornata: questa pagina era rimasta al giorno prima. Niente è stato registrato. Ora mostra i pezzi e i ritiri di oggi, ${label}: controlla i numeri e tocca di nuovo «Registra vendita».` };
    }
    revalidateSales();
    const message = result.replayed
      ? 'Vendita registrata: era già stata registrata, non è stata duplicata.'
      : `Vendita registrata: banco aggiornato (${result.summary?.movementsCreated ?? 0} movimenti).${result.overridden ? ' Confermata con «Vendi comunque»: la nota della vendita dice che cosa si vedeva.' : ''}`;
    return { status: 'success', message, saleId: result.saleId, replayed: result.replayed };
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
          ? `Collegat${linked === 1 ? 'a 1 riga' : `e ${linked} righe`}. Le quantità già contate non vengono scalate di nuovo.`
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
    return { status: 'success', message: 'Vendita stornata. Sono stati annullati solo gli scarichi effettivi.' };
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
