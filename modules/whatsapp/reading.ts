// =============================================================================
// modules/whatsapp/reading.ts — da una trascrizione (foto, PDF, testo) a un
// documento commerciale o a una ricetta. PURO e deterministico: riusa i parser
// già testati dei moduli (DDT: goods-receipts/ddt-parser; ricette:
// recipe-import/parse). Nessuna chiamata AI.
//
// Regole di leggibilità:
//   • il segnaposto [illeggibile] lascia APERTO il campo che copre (quantità o
//     lotto) e non fa sparire la riga;
//   • una cella vuota non diventa zero;
//   • il fornitore è riconosciuto solo se una riga dell'intestazione contiene
//     per intero il nome di UN fornitore già in anagrafica.
// =============================================================================
import type { UnitOfMeasure } from '@/lib/database.types';
import { parseDdtText } from '@/modules/goods-receipts/ddt-parser';
import { parseText } from '@/modules/recipe-import/parse';
import { fold } from './language';
import type { Catalog, IngredientRef, RecipeDraft } from './frames';
import { resolveExactName } from './resolve';

export interface TranscriptIssue { where: string; kind: string }

const HOLE = /\[\s*(?:illeggibile|inaudibile)\s*\]/giu;
const HAS_HOLE = /\[\s*(?:illeggibile|inaudibile)\s*\]/iu;

export interface DocumentLine {
  description: string;
  quantity: number | null;
  unit: UnitOfMeasure | null;
  lotNumber: string | null;
  lotUnreadable: boolean;
  ingredientProductId: string | null;
}
export interface DocumentReading {
  documentType: 'delivery_note' | 'invoice';
  supplierSaid: string | null;
  supplierId: string | null;
  number: string | null;
  date: string | null;
  lines: DocumentLine[];
  /** La fonte sembra tagliata: potrebbero mancare righe. */
  cut: boolean;
}

export function isCut(issues: readonly TranscriptIssue[]): boolean {
  return issues.some((i) => i.kind === 'fonte_tagliata');
}

export function looksLikeDocument(text: string): boolean {
  const head = text.split('\n').slice(0, 15).join('\n');
  return /\b(?:d\.?\s?d\.?\s?t\.?|documento di trasporto|bolla di (?:consegna|accompagnamento)|fattura|nota di credito)\b/iu.test(head);
}

export function looksLikeRecipe(text: string): boolean {
  if (looksLikeDocument(text)) return false;
  return /\b(?:ingredienti|ricetta|procedimento|preparazione)\b/iu.test(text) || /^\s*(?:importa|salva|nuova)\b[^\n]*\bricett/imu.test(text);
}

/** Abbinamento al catalogo SOLO se univoco: nome esatto o contenuto per intero. */
function matchIngredient(name: string, ingredients: readonly IngredientRef[]): string | null {
  return resolveExactName(name, ingredients)?.id ?? null;
}

/**
 * Numero del documento quando il parser DDT non lo riconosce (fatture): solo da
 * un'etichetta esplicita («Numero: FT-2026-0090», «Fattura n. 12/A»), preso
 * com'è scritto. Mai dedotto, mai corretto.
 */
function labeledNumber(rawLines: readonly string[]): string | null {
  for (const line of rawLines.slice(0, 25)) {
    if (HAS_HOLE.test(line)) continue;
    const m = /\b(?:numero|fattura\s+n(?:[°.]|r\.?|um\.?)?|n[°.]|nr\.?)\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/.]{0,29})(?=\s|$)/iu.exec(line);
    if (m && /\d/u.test(m[1]) && !/^\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}$/u.test(m[1])) return m[1].replace(/[.]+$/u, '');
  }
  return null;
}

export function readDocument(text: string, issues: readonly TranscriptIssue[], catalog: Catalog): DocumentReading {
  const rawLines = text.split(/\r?\n/u);
  // Il parser lavora su una copia senza segnaposto; le righe che li contenevano
  // vengono ripassate qui sotto per lasciare aperto il campo giusto.
  const parsed = parseDdtText(rawLines.filter((l) => !HAS_HOLE.test(l)).join('\n'));

  const lines: (DocumentLine & { order: number })[] = [];
  let cursor = 0;
  for (const line of parsed.lines) {
    const at = rawLines.findIndex((l, i) => i >= cursor && l.includes(line.rawName.split(' ')[0]) && l.includes(line.rawName.slice(-Math.min(6, line.rawName.length))));
    if (at >= 0) cursor = at + 1;
    lines.push({
      description: line.rawName.replace(/\s*lotto\b.*$/iu, '').trim() || line.rawName, quantity: line.qty, unit: line.unit,
      lotNumber: line.lotNumber, lotUnreadable: false, ingredientProductId: null, order: at >= 0 ? at : cursor,
    });
  }
  rawLines.forEach((raw, index) => {
    if (!HAS_HOLE.test(raw)) return;
    const lotHole = /lotto\s*[:.]?\s*\[\s*illeggibile\s*\]/iu.test(raw);
    if (lotHole) {
      // Quantità leggibile, lotto no: la riga resta, il lotto si chiede.
      const [only] = parseDdtText(raw.replace(/lotto\s*[:.]?\s*\[\s*illeggibile\s*\]/iu, ' ')).lines;
      if (only) { lines.push({ description: only.rawName, quantity: only.qty, unit: only.unit, lotNumber: null, lotUnreadable: true, ingredientProductId: null, order: index }); return; }
    }
    // «[illeggibile] l»: l'unità accanto alla quantità che non si legge non fa parte del nome.
    const description = raw.replace(/\[\s*(?:illeggibile|inaudibile)\s*\]\s*(?:kg|gr|g|lt|l|ml|pz)\b/giu, ' ').replace(HOLE, ' ').replace(/lotto\s*[:.]?\s*\S*/iu, ' ').replace(/\b\d+(?:[.,]\d+)?\s*(?:kg|gr|g|lt|l|ml|pz)?\b/giu, ' ').replace(/\s{2,}/gu, ' ').trim();
    if (description.length < 3 || !/\p{L}{3}/u.test(description)) return; // segnaposto nell'intestazione o in un totale
    const lot = /lotto\s*[:.]?\s*([A-Z0-9][A-Z0-9\-./]{1,24})/iu.exec(raw);
    lines.push({ description, quantity: null, unit: null, lotNumber: lot ? lot[1] : null, lotUnreadable: lotHole, ingredientProductId: null, order: index });
  });
  lines.sort((a, b) => a.order - b.order);

  // Fornitore: una riga dell'intestazione che contiene per intero il nome di UN fornitore esistente.
  const header = rawLines.slice(0, 10).map((l) => fold(l));
  const named = catalog.suppliers.filter((s) => header.some((h) => h.includes(fold(s.name))));
  const supplier = named.length === 1 ? named[0] : null;

  return {
    documentType: /\bfattura\b/iu.test(rawLines.slice(0, 12).join('\n')) ? 'invoice' : 'delivery_note',
    supplierSaid: parsed.header.supplierName,
    supplierId: supplier?.id ?? null,
    number: parsed.header.ddtNumber ?? labeledNumber(rawLines),
    date: parsed.header.ddtDate,
    lines: lines.map(({ order: _order, ...line }) => ({ ...line, ingredientProductId: matchIngredient(line.description, catalog.ingredients) })),
    cut: isCut(issues),
  };
}

const SENTINEL = 987654321;

export function readRecipes(text: string, catalog: Catalog): RecipeDraft[] {
  // Una riga con una dose illeggibile deve restare una riga ingrediente con la dose aperta.
  const prepared = text.split(/\r?\n/u).map((line) => {
    if (!HAS_HOLE.test(line)) return line;
    const name = line.replace(HOLE, ' ').replace(/\b\d+(?:[.,]\d+)?\b/gu, ' ').replace(/\b(?:kg|gr|g|lt|l|ml|pz)\b/giu, ' ').replace(/^[\s\-•*]+/u, '').replace(/\s{2,}/gu, ' ').trim();
    return name.length >= 2 ? `${SENTINEL} g ${name}` : line;
  }).join('\n')
    // «Importa questa ricetta:» è il comando, non il titolo.
    .replace(/^\s*(?:importa|salva|aggiungi|nuova)\b[^\n:]*\bricett\w*\s*:?[ \t]*/imu, '');

  return parseText(prepared).map((recipe) => ({
    name: recipe.name,
    basePortions: recipe.basePortions,
    notes: recipe.notes,
    ingredients: recipe.ingredients.map((line) => {
      const open = line.quantity === SENTINEL;
      return {
        name: line.name, rawText: open ? line.rawText.replace(`${SENTINEL} g `, '') : line.rawText,
        quantity: open ? null : line.quantity, unit: open ? null : line.unit,
        productId: matchIngredient(line.name, catalog.ingredients),
      };
    }),
  }));
}
