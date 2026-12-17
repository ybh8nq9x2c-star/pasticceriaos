import { isExpired, suggestedPack } from '@/modules/goods-receipts/ddt-checks';
import { dmy, joinItaliano } from '@/modules/goods-receipts/ddt-practice';
import type { DeliveryNoteCommand, DeliveryNoteOutcome } from '@/modules/goods-receipts/document-receiving';
import type { PracticeState } from '@/modules/goods-receipts/practice-state';
import { practiceLink, siteLink } from '../site-link';

/** Conta le righe del documento, anche se oggi si carica solo il residuo. Un lotto non è una riga in più. */
export function longDdt(p: PracticeState | null, command?: DeliveryNoteCommand) {
  const rows = p?.document?.lines.length ?? p?.lines.length ?? 0;
  return Math.max(rows, command?.lines.length ?? 0) > 5;
}

function links(id: string, documentId: string | null) {
  const receipt = practiceLink(id, documentId);
  const document = documentId && siteLink(`/documents/${documentId}`);
  return [
    receipt ? `Apri il ricevimento · ${receipt}` : 'Magazzino › Ricevimenti',
    ...(document ? [`Apri il DDT · ${document}`] : documentId ? ['Magazzino › Documenti'] : []),
  ];
}

function rowNumbers(positions: number[]) {
  if (positions.length === 1) return `riga ${positions[0]}`;
  if (positions.length > 5) return `${positions.length} righe`;
  return `righe ${joinItaliano(positions.map(String))}`;
}

/** Il documento già registrato si può consultare, senza riproporre il carico. */
export function closedDdtMessage(p: PracticeState, today: string, prices: string[], how?: string) {
  const expired: number[] = [];
  const packs: { position: number; size: number }[] = [];
  for (const l of p.lines) {
    if (!l.read) continue;
    if ((l.qtyPosted > 0 && isExpired(l.expiry, today)) || l.parts.some(x => x.posted > 0 && isExpired(x.expiry, today))) {
      expired.push(l.read.position);
    }
    const size = !l.packSize && suggestedPack(l.read.description, l.read.docUnit, l.read.docQuantity);
    if (size) packs.push({ position: l.read.position, size });
  }
  return [
    `*DDT${p.number ? ' ' + p.number : ''}${p.supplierName ? ' · ' + p.supplierName : ''}*`,
    `${p.initialStock ? 'Giacenze iniziali già registrate' : 'Merce già registrata'}${how ? ' (' + how + ')' : ''}. Nessun secondo carico.`,
    ...(expired.length ? [`⚠️ Lotti scaduti · ${rowNumbers(expired)}. Verifica le giacenze.`] : []),
    ...(packs.length ? [
      `⚠️ Controlla il formato prima di correggere le giacenze · ${rowNumbers(packs.map(x => x.position))}${packs.length === 1 ? ` (${packs[0].size} pezzi per confezione nella descrizione)` : ''}.`,
    ] : []),
    ...prices,
    ...links(p.id, p.documentId),
  ].join('\n');
}

type PostedPractice = {
  number: string | null;
  supplierName: string;
  receiptId: string;
  documentId: string | null;
  command: DeliveryNoteCommand;
};

/** I conteggi vengono dall'esito della conferma. Una riga può produrre più movimenti o nessuno. */
export function receiptOverview(p: PostedPractice, outcome: DeliveryNoteOutcome, today: string, closed: boolean, prices: string[]) {
  const { posted, created, open, replayed } = outcome;
  const count = new Set(posted.map(x => x.partOf ?? x.lineId)).size;
  const zero = p.command.initialStock ? p.command.lines.filter(l => l.quantity === 0).length : 0;
  const expired = posted.filter(x => isExpired(x.expiry, today));
  const warning = expired.length === 1
    ? `Lotto scaduto${expired[0].lot ? ' ' + expired[0].lot : ''} · ${expired[0].name} · ${dmy(expired[0].expiry ?? null)}.`
    : 'Controlla i lotti scaduti in «Vedi prodotti».';
  const summary = [
    ...(count ? [count === 1 ? '1 riga caricata' : `${count} righe caricate`] : ['Nessun movimento']),
    ...(posted.length !== count ? [`${posted.length} movimenti`] : []),
    ...(zero ? [zero === 1 ? '1 riga a zero' : `${zero} righe a zero`] : []),
    ...(created.length ? [created.length === 1 ? '1 prodotto nuovo' : `${created.length} prodotti nuovi`] : []),
  ];
  return [
    `*${p.command.initialStock ? 'Giacenze iniziali registrate' : 'Carico registrato'} · DDT${p.number ? ' ' + p.number : ''}*`,
    p.supplierName,
    ...(replayed ? ['Già registrato. Nessun secondo carico.'] : []),
    summary.join(' · '),
    ...(open.length ? [open.length === 1 ? '1 riga ancora aperta nel ricevimento.' : `${open.length} righe ancora aperte nel ricevimento.`] : []),
    ...(p.command.incomplete ? ['⚠️ La foto è tagliata. Potrebbero mancare righe.'] : []),
    ...(closed ? ['Pratica chiusa.'] : open.length ? [] : ['Pratica ancora aperta.']),
    ...(expired.length ? [`⚠️ ${warning} La produzione esclude i lotti scaduti.`] : []),
    ...prices,
    ...links(p.receiptId, p.documentId),
  ];
}
