// =============================================================================
// modules/goods-receipts/item-links.ts — a quale ingrediente corrisponde una riga
// del documento di un fornitore. PURO e testabile.
//
// Un collegamento è una SCELTA, non una somiglianza. Precedenza:
//   1. collegamento già verificato per questo fornitore (094, `supplier_item_links`):
//      prima il codice articolo, poi la descrizione identica. Se punta a un
//      ingrediente che non c'è più, o con un'unità che non si converte, è una
//      contraddizione: la riga torna da decidere, con il motivo;
//   2. codice articolo uguale allo SKU di UN ingrediente dello stesso fornitore;
//   3. nome identico, solo se è l'unico, senza un codice diverso dello stesso
//      fornitore e con unità convertibile (il fornitore abituale non conta);
//   4. ingredienti che la descrizione contiene o a cui somiglia: sono CANDIDATI
//      da mostrare, mai un collegamento («Farina per croissant» non è «Farina 00»
//      finché qualcuno non lo dice);
//   5. nessun candidato: prodotto nuovo.
// =============================================================================
import type { UnitOfMeasure } from '@/lib/database.types';
import { unitConversionFactor } from './units';

export interface LinkProduct {
  id: string;
  name: string;
  unit: UnitOfMeasure;
  supplierId: string | null;
  sku: string | null;
}

/** Collegamento verificato: chiave dell'articolo (`code:…` | `name:…`) → ingrediente. */
export interface VerifiedLink {
  itemKey: string;
  productId: string;
  /** 100 — formato della confezione ricordato per l'articolo (1 CFZ = 180 pz), se chi riceve l'ha chiesto. */
  pack?: { unit: string | null; size: number; contentUnit: string | null } | null;
}

export interface DocumentItem {
  code: string | null;
  description: string;
  /** Unità del gestionale in cui la riga verrà registrata, se nota. */
  unit: UnitOfMeasure | null;
}

export interface LinkCandidate { id: string; name: string; unit: UnitOfMeasure }

export type LinkProposal =
  | { kind: 'existing'; product: LinkCandidate; via: 'verified' | 'code' | 'name' }
  /** Da decidere: i candidati si mostrano, con il motivo per cui non scelgo io. */
  | { kind: 'ambiguous'; candidates: LinkCandidate[]; reason: string }
  | { kind: 'new' };

const WORD = /[\p{L}\d]+/gu;
const strip = (value: string) => value.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();

/** Parole di una descrizione, senza accenti né maiuscole. */
export const wordsOf = (value: string): string[] => strip(value).match(WORD) ?? [];

/** Chiave di un codice articolo: com'è scritto, senza spazi né maiuscole. Mai corretto per somiglianza. */
export const codeKey = (code: string | null | undefined): string | null => {
  const bare = (code ?? '').replace(/\s+/gu, '').toLowerCase();
  return bare && bare.length <= 200 ? `code:${bare}` : null;
};

/** Chiave della descrizione: le sue parole, in ordine. */
export const nameKey = (description: string): string | null => {
  const bare = wordsOf(description).join(' ').slice(0, 200);
  return bare ? `name:${bare}` : null;
};

/** La chiave con cui il collegamento di questa riga si salva e si ritrova: il codice se c'è, altrimenti la descrizione. */
export const itemKey = (item: Pick<DocumentItem, 'code' | 'description'>): string | null => codeKey(item.code) ?? nameKey(item.description);

/**
 * Chiave di ogni riga DENTRO il documento: serve a ritrovare la stessa riga nel ricevimento quando
 * il DDT torna. Il codice se è unico nel documento; altrimenti la descrizione con la sua posizione
 * fra le righe uguali (due sacchi della stessa farina sono due righe).
 */
export function documentKeys(lines: readonly Pick<DocumentItem, 'code' | 'description'>[]): string[] {
  const base = lines.map((l) => codeKey(l.code) ?? nameKey(l.description) ?? 'name:riga');
  const total = new Map<string, number>();
  for (const key of base) total.set(key, (total.get(key) ?? 0) + 1);
  const seen = new Map<string, number>();
  return base.map((key) => {
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return (total.get(key) ?? 1) > 1 ? `${key}#${n}` : key;
  });
}

const sameUnit = (from: UnitOfMeasure | null, to: UnitOfMeasure) => from === null || unitConversionFactor(from, to) !== null;
const candidate = (p: LinkProduct): LinkCandidate => ({ id: p.id, name: p.name, unit: p.unit });

/** Ingredienti il cui nome è contenuto per intero nella descrizione, o che ne condividono la parola principale. */
function similar(description: string, catalog: readonly LinkProduct[]): LinkProduct[] {
  const said = wordsOf(description);
  if (said.length === 0) return [];
  const text = ` ${said.join(' ')} `;
  const scored = catalog.map((product) => {
    const parts = wordsOf(product.name);
    if (parts.length === 0) return { product, score: 0 };
    if (text.includes(` ${parts.join(' ')} `)) return { product, score: 100 + parts.length };
    // Stessa prima parola significativa («farina …» ↔ «Farina 00»): un candidato, non una scelta.
    const head = parts.find((w) => w.length >= 4 && !/^\d/u.test(w));
    const shared = parts.filter((w) => w.length >= 4 && said.includes(w)).length;
    return { product, score: head && said.includes(head) ? 10 + shared : 0 };
  }).filter((s) => s.score > 0);
  return scored.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name)).slice(0, 3).map((s) => s.product);
}

export function proposeLink(item: DocumentItem, supplierId: string, catalog: readonly LinkProduct[], links: readonly VerifiedLink[]): LinkProposal {
  const byId = new Map(catalog.map((p) => [p.id, p]));
  const code = codeKey(item.code);
  const name = nameKey(item.description);

  // 1) Collegamento verificato, controllando che valga ancora.
  const verified = links.find((l) => code !== null && l.itemKey === code) ?? links.find((l) => name !== null && l.itemKey === name);
  let contradiction: string | null = null;
  if (verified) {
    const product = byId.get(verified.productId);
    if (product && sameUnit(item.unit, product.unit)) return { kind: 'existing', product: candidate(product), via: 'verified' };
    contradiction = product
      ? `era collegata a «${product.name}», che è gestito in ${product.unit}: il documento è in ${item.unit}`
      : 'era collegata a un ingrediente che non è più a catalogo';
  }

  // 2) Codice articolo = SKU di UN ingrediente di questo fornitore.
  if (code && !contradiction) {
    const sameCode = catalog.filter((p) => p.supplierId === supplierId && codeKey(p.sku) === code);
    if (sameCode.length === 1 && sameUnit(item.unit, sameCode[0].unit)) return { kind: 'existing', product: candidate(sameCode[0]), via: 'code' };
    if (sameCode.length >= 1) {
      return {
        kind: 'ambiguous', candidates: sameCode.slice(0, 3).map(candidate),
        reason: sameCode.length > 1 ? 'più ingredienti di questo fornitore hanno lo stesso codice' : `«${sameCode[0].name}» ha lo stesso codice ma è gestito in ${sameCode[0].unit}`,
      };
    }
  }

  // 3) Nome identico: vale solo se non c'è nulla che lo contraddica.
  const sameName = name ? catalog.filter((p) => nameKey(p.name) === name) : [];
  if (sameName.length === 1 && !contradiction) {
    const p = sameName[0];
    // Il fornitore abituale dell'ingrediente non conta: lo stesso zucchero si compra da più fornitori.
    // Un codice diverso contraddice solo se è un codice di QUESTO fornitore (o di nessuno): ogni
    // fornitore ha i propri codici per lo stesso prodotto.
    const sameSource = p.supplierId === null || p.supplierId === supplierId;
    const otherCode = sameSource && code !== null && codeKey(p.sku) !== null && codeKey(p.sku) !== code;
    if (!otherCode && sameUnit(item.unit, p.unit)) return { kind: 'existing', product: candidate(p), via: 'name' };
    return {
      kind: 'ambiguous', candidates: [candidate(p)],
      reason: otherCode ? `«${p.name}» ha lo stesso nome ma un altro codice articolo` : `«${p.name}» ha lo stesso nome ma è gestito in ${p.unit}`,
    };
  }
  if (sameName.length > 1) return { kind: 'ambiguous', candidates: sameName.slice(0, 3).map(candidate), reason: 'più ingredienti hanno questo nome' };

  // 4) Candidati per somiglianza: mai una scelta.
  const near = similar(item.description, catalog);
  if (near.length > 0) return { kind: 'ambiguous', candidates: near.map(candidate), reason: contradiction ?? `somiglia a «${near[0].name}», ma non è detto che sia lo stesso prodotto` };
  if (contradiction) return { kind: 'ambiguous', candidates: [], reason: contradiction };
  return { kind: 'new' };
}

/** «FARINA PER CROISSANT 10KG» → «Farina per croissant 10kg»: la descrizione del documento, solo resa leggibile. */
export function readableName(description: string): string {
  const clean = description.replace(/\s+/gu, ' ').trim().slice(0, 200);
  if (!clean || clean !== clean.toUpperCase()) return clean;
  const lower = clean.toLowerCase();
  return lower.replace(/^\p{L}/u, (c) => c.toUpperCase()).replace(/(?<=[.!?]\s)\p{L}/gu, (c) => c.toUpperCase());
}

/**
 * Nome proposto per un prodotto nuovo: la descrizione del documento. Se un ingrediente DIVERSO ha già
 * quel nome (il catalogo ammette un nome una volta sola) il prodotto resta distinto: si aggiunge il
 * fornitore, poi il codice. Mai una fusione per nome.
 */
export function newProductName(description: string, supplierName: string, code: string | null, taken: ReadonlySet<string>): string {
  const key = (value: string) => value.trim().toLowerCase();
  const base = readableName(description) || 'Prodotto';
  const options = [base, `${base} (${supplierName})`, ...(code ? [`${base} (${supplierName} ${code})`] : [])].map((n) => n.slice(0, 200));
  for (const option of options) if (!taken.has(key(option))) return option;
  for (let n = 2; n < 50; n++) {
    const option = `${base} (${supplierName} ${n})`.slice(0, 200);
    if (!taken.has(key(option))) return option;
  }
  return options[options.length - 1];
}
