// Rimando a una pagina del sito dentro una risposta dell'agente. L'indirizzo è
// quello pubblico configurato (NEXT_PUBLIC_APP_URL): se non c'è, chi risponde
// indica il percorso a parole («Magazzino › Documenti»), mai un indirizzo inventato.
export function siteLink(path: string): string | null {
  const base = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
  if (!base || !/^https?:\/\//u.test(base)) return null;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Il documento resta nell’indirizzo anche se il login perde il frammento. */
export function practiceLink(receiptId: string, documentId?: string | null) {
  return siteLink(`/receipts/${receiptId}${documentId ? '?ddt=' + documentId + '#pratica-in-chat' : '#pratica'}`);
}

/** Lo stesso vincolo vale per il testo inviato in chat e per i comandi sul sito. */
export function needsOriginalFile(actionId: string, hasSource: boolean) {
  return hasSource && [
    'documents.archive_source', 'receipts.prepare_shared', 'receipts.practice_open', 'receipts.receive_document', 'receipts.open_from_document',
  ].includes(actionId);
}

const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
// Anche nei riepiloghi possono esserci note dettate. Un indirizzo diventa
// un link solo se la rotta e tutti i parametri corrispondono a quelli generati dal sito.
const destinations = [
  [new RegExp(`^/sales/new\\?ordine=${uuid}$`, 'u'), 'Verifica la vendita del ritiro'],
  [new RegExp(`^/customers/${uuid}$`, 'u'), 'Apri la prenotazione'],
  [new RegExp(`^/customers/quotes/${uuid}$`, 'u'), 'Apri il preventivo'],
  [new RegExp(`^/marketplace/orders/${uuid}$`, 'u'), 'Apri l’ordine condiviso'],
  [new RegExp(`^/documents/${uuid}$`, 'u'), 'Apri il documento'],
  [new RegExp(`^/production/${uuid}$`, 'u'), 'Apri il piano di produzione'],
  [new RegExp(`^/receipts/${uuid}(?:#pratica|\\?ddt=${uuid}#pratica-in-chat)?$`, 'u'), 'Apri il ricevimento'],
  [new RegExp(`^/production\\?registra=1&recipe=${uuid}&dosi=\\d+(?:\\.\\d+)?&ottenuti=\\d+&invio=${uuid}#registra$`, 'u'), 'Controlla i pesi'],
] as const;

export function receiptDestination(line: string) {
  const match = /^(.*?)(https?:\/\/[^/\s]+)(\/\S+)$/u.exec(line.trim());
  if (!match) return null;
  const [, prefix, , href] = match;
  const link = destinations.find(([pattern]) => pattern.test(href));
  return link ? { prefix: prefix.trimEnd(), href, label: link[1] } : null;
}
