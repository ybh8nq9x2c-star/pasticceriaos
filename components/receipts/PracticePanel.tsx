// =============================================================================
// components/receipts/PracticePanel.tsx — la pratica del DDT da una foto (100), come la vede l'app: le stesse
// righe, le stesse correzioni e la stessa foto della chat. Per ogni riga: ciò che riporta il DDT e ciò che è
// arrivato (mai lo stesso dato), la conversione della confezione, lotti e scadenze con la loro provenienza
// (letti, confermati, corretti, mancanti) e il prezzo del documento con il suo stato (ADR 007).
// =============================================================================
import type { ReactNode } from 'react';
import { ButtonLink } from '@/components/ui/Button';
import { formatDateShort } from '@/lib/utils';
import { documentQuantity, PRICE_STATUS_TEXT, priceFacts, priceText } from '@/modules/goods-receipts/ddt-practice';
import { canInitialize, loadPractice, sheetOf, type Basis, type PracticeState } from '@/modules/goods-receipts/practice-state';
import { listSuppliers } from '@/modules/catalog/service';
import { documentSupplier, supplierWarning } from '@/modules/goods-receipts/supplier-names';
import { practicePreview } from '@/modules/whatsapp/site-practice';
import { PracticeRegister } from './PracticeRegister';
import { PracticeSupplierLink } from './PracticeSupplierLink';
import { businessToday } from '@/lib/business-calendar';
import { intakeDate, isExpired, suggestedPack } from '@/modules/goods-receipts/ddt-checks';

const BASIS: Record<Basis, string> = { read: 'letto dal DDT', confirmed: 'confermato', corrected: 'corretto' };
const n = (v: number) => v.toLocaleString('it-IT', { maximumFractionDigits: 7 });
const eur = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`);

export async function PracticePanel({ receiptId, documentId, canWrite, origin, children, loaded }: {
  loaded?: PracticeState | null;
  receiptId: string;
  documentId?: string;
  canWrite: boolean;
  origin?: 'chat' | 'document';
  children: ReactNode;
}) {
  const practice = loaded === undefined ? await loadPractice(receiptId, documentId).catch(() => null) : loaded;
  // Un allegato caricato dal sito può non avere righe lette. Resta apribile anche senza pannello.
  if (!practice?.document || !practice.lines.some((l) => l.read)) return (
    <div id={origin === 'document' ? 'pratica-documento' : undefined} className="scroll-mt-24">
      {origin === 'chat' && (
        <p role="alert" id="pratica-in-chat" className="scroll-mt-24 text-warning-strong">Non riesco a leggere la pratica indicata nella chat. Controlla il documento prima di registrare il carico.</p>
      )}
      {children}
    </div>
  );
  const open = ['draft', 'expected', 'partial'].includes(practice.status);
  const read = practice.document.supplierRead;
  const suppliers = !practice.supplierId && open && canWrite ? await listSuppliers(true) : [];
  const identity = read && suppliers.length ? documentSupplier(read, suppliers) : null;
  const warning = supplierWarning(identity?.notice ?? null, read?.name ?? null);
  const a = practice.document.amounts;
  const today = businessToday();
  const arrival = intakeDate(practice);
  const counted = practice.initialStock;
  const rows = practice.lines.flatMap(l => {
    const sheet = sheetOf(l);
    if (!sheet || !l.position) return [];
    const unit = l.unit;
    const max = documentQuantity(sheet, unit, l.packSize);
    return [{ position: l.position, name: l.productName ?? l.description, unit, max, expiry: l.expiry }];
  });
  const expired = rows.filter(r => isExpired(r.expiry, today));
  // «Registra questo DDT»: solo chi scrive, a pratica aperta e con un fornitore; l'anteprima è quella della chat.
  // Un errore imprevisto dell'anteprima non rompe la pagina del ricevimento: il pulsante semplicemente non c'è.
  const register = open && canWrite && practice.supplierId
    ? await practicePreview(practice.id, practice.documentId ?? null).catch((error: unknown) => {
      console.error('[pratica] anteprima di «Registra questo DDT» non riuscita', { error: error instanceof Error ? error.name : 'unknown' });
      return null;
    })
    : null;
  const question = register?.outcome === 'not_ready' ? register.question : undefined;
  const packKey = question?.field.startsWith('practice_pack') ? question.position : null;
  const ddtLabel = `DDT${practice.number ? ` ${practice.number}` : ''}${practice.date ? ` del ${formatDateShort(practice.date)}` : ''}`;
  return (
    <section id={documentId ? `pratica-${documentId}` : 'pratica'} data-testid="receipt-practice" className="scroll-mt-24 rounded-xl border border-border bg-surface-2 p-4 space-y-3">
      {origin === 'chat' && <p id="pratica-in-chat" className="scroll-mt-24 text-sm font-semibold text-ink-muted">DDT aperto dalla chat</p>}
      <h2 id={origin === 'document' ? 'pratica-documento' : undefined} className="scroll-mt-24 text-base font-semibold text-ink">
        Pratica del DDT{practice.number ? ` ${practice.number}` : ''}{practice.date ? ` del ${formatDateShort(practice.date)}` : ''} · letta da una foto
        {practice.document.deliveryDate && <span className="font-normal text-ink-muted"> · consegna {formatDateShort(practice.document.deliveryDate)}</span>}
      </h2>
      {children}
      {counted && <p className="font-semibold">Giacenze iniziali registrate. Le quantità sul documento restano quelle originali.</p>}
      {open && arrival && arrival < today && <p className="text-sm font-semibold text-warning-strong">
        DDT arretrato · {formatDateShort(arrival)}. Verifica quanto è rimasto prima di caricare la merce.
      </p>}
      {expired.length > 0 && <div role="alert" data-testid="practice-expired" className="rounded-lg border border-warning-soft bg-warning-light p-3 text-sm text-warning-strong">
        <p className="font-semibold">Scadenza superata. Verifica le confezioni.</p>
        <ul>{expired.map(r => <li key={r.position}>{r.name} · {formatDateShort(r.expiry!)}</li>)}</ul>
        <p>I pezzi scaduti restano in giacenza fino allo scarico. La produzione li esclude dal calcolo delle scorte disponibili.</p>
      </div>}

      {!practice.supplierId && (
        <div className="rounded-lg border border-warning-soft bg-warning-light p-3 space-y-2" data-testid="practice-supplier">
          <p className="text-sm text-ink">
            <span className="font-semibold">Fornitore da collegare.</span> Sul DDT: {read?.name ?? 'non leggibile'}
            {[read?.vat ? `P. IVA ${read.vat}` : null, read?.email, read?.phone ? `tel. ${read.phone}` : null].filter(Boolean).map((x) => ` · ${x}`)}
          </p>
          {open && canWrite ? (
            <>
              {warning && <p className="text-sm font-semibold text-warning-strong">{warning}</p>}
              <PracticeSupplierLink receiptId={practice.id} suppliers={suppliers.map(s => ({
                id: s.id, name: warning && identity?.candidates.includes(s) && s.email ? `${s.name} (${s.email})` : s.name,
              }))} />
              {!warning && <ButtonLink href={`/suppliers/new?pratica=${practice.id}`} size="sm">Aggiungi fornitore</ButtonLink>}
            </>
          ) : (
            <p className="text-sm text-ink-muted">Il fornitore lo aggiunge o lo collega chi può scrivere (titolare o laboratorio): la pratica resta qui.</p>
          )}
        </div>
      )}

      <ol className="divide-y divide-border text-sm" data-testid="practice-lines">
        {practice.lines.filter((l) => l.read).map((l) => {
          const s = sheetOf(l)!;
          const facts = priceFacts(s, l.unit, l.packSize);
          const price = priceText(facts);
          const offParts = l.parts.filter((x) => x.offOrder);
          const lots = [{ lot: l.lot, expiry: l.expiry, lotBasis: l.lotBasis, expiryBasis: l.expiryBasis, quantity: l.qtyReceived }, ...l.parts.filter((x) => !x.offOrder)]
            .filter((x, i) => i === 0 ? offParts.length === 0 || x.quantity > 0 : true);
          const received = l.qtyReceived + l.parts.reduce((t, x) => t + x.quantity, 0);
          const correction = register?.outcome === 'ready' ? register.preview.corrections.find((c) => c.position === l.position) : null;
          return (
            <li key={l.id} id={`receipt-line-${l.id}`} className="py-2 space-y-0.5" data-testid="practice-line" data-position={l.position ?? undefined}>
              <p className="font-medium text-ink">r.{l.position} {l.productName ?? l.description}</p>
              <p className="text-ink-muted">
                Sul DDT: {s.quantity !== null ? `${n(s.quantity)} ${s.unitSaid ?? s.unit ?? ''}` : 'quantità non leggibile'}
                {correction
                  ? <strong className="text-warning-strong"> · Correzione in chat da confermare · {n(correction.quantity)} {correction.unit || l.unit}</strong>
                  : <> · {counted ? 'Rimaste' : 'Ricevute'}: {counted || received > 0 ? `${n(received)} ${l.unit}` : 'da indicare'}</>}
                {l.packSize ? ` · 1 ${s.unitSaid ?? 'confezione'} = ${n(l.packSize)} ${l.unit}${l.packBasis === 'remembered' ? ' (formato ricordato)' : ''}` : ''}
                {l.qtyPosted + l.parts.reduce((t, x) => t + x.posted, 0) > 0 ? ` · caricate ${n(l.qtyPosted + l.parts.reduce((t, x) => t + x.posted, 0))} ${l.unit}` : ''}
              </p>
              {/* Bozza salvata (chat o app) e non ancora caricata: la conferma di QUESTO DDT la caricherà. */}
              {!correction && received - (l.qtyPosted + l.parts.reduce((t, x) => t + x.posted, 0)) > 0.0001 && (
                <p className="text-warning-strong" data-testid="practice-line-pending">
                  Da confermare: {n(received - (l.qtyPosted + l.parts.reduce((t, x) => t + x.posted, 0)))} {l.unit} (salvate, non ancora a magazzino)
                </p>
              )}
              {(lots.some((x) => x.lot || x.expiry) || s.expiryUnreadable) && (
                <p className="text-ink-muted">
                  {lots.filter((x) => x.lot || x.expiry).map((x, i) => (
                    <span key={i}>{i > 0 ? ' + ' : ''}{lots.length > 1 ? `${n(x.quantity)} ${l.unit} ` : ''}{x.lot ? `lotto ${x.lot} (${BASIS[x.lotBasis ?? 'read']})` : ''}{x.expiry ? ` scad. ${formatDateShort(x.expiry)} (${BASIS[x.expiryBasis ?? 'read']})` : ''}</span>
                  ))}
                  {s.expiryUnreadable && !l.expiry && <span className="text-danger"> scadenza illeggibile sul DDT: mancante</span>}
                </p>
              )}
              {offParts.length > 0 && (
                // 100: la parte oltre il residuo dell'ordine, lotto per lotto: stessa riga del DDT, nessuna quantità propria sul foglio.
                <p className="text-ink-muted" data-testid="practice-line-off-order">
                  {lots.length > 0 ? `Sull'ordine ${n(lots.reduce((t, x) => t + x.quantity, 0))} ${l.unit} · ` : ''}
                  {n(offParts.reduce((t, x) => t + x.quantity, 0))} {l.unit} fuori ordine, dalla riga del DDT:{' '}
                  {offParts.map((x, i) => (
                    <span key={i}>{i > 0 ? ' + ' : ''}{n(x.quantity)} {l.unit}{x.lot ? ` lotto ${x.lot}` : ''}{x.expiry ? ` scad. ${formatDateShort(x.expiry)}` : ''}</span>
                  ))}
                </p>
              )}
              {!l.packSize && suggestedPack(s.description, s.unit ?? s.unitSaid, s.quantity) !== null &&
                <p className="font-semibold text-warning-strong">Verifica il formato indicato nella descrizione. {open ? 'Scegli sotto come contare le confezioni.' : 'Il carico è chiuso. Controlla la giacenza prima di fare una rettifica.'}</p>}
              {price && <p className="text-ink-muted">Prezzo sul DDT: {price} · <span className={facts.status === 'to_verify' ? 'text-danger' : ''}>{PRICE_STATUS_TEXT[facts.status]}</span></p>}
              {l.openReason && <p className="text-warning-strong">{l.openReason}</p>}
            </li>
          );
        })}
      </ol>
      {(a.goods !== null || a.total !== null) && (
        <p className="text-sm text-ink-muted" data-testid="practice-amounts">
          Merce {eur(a.goods)} · trasporto {eur(a.transport)} · IVA {eur(a.vat)}{a.other !== null ? ` · altro ${eur(a.other)}` : ''} · totale {eur(a.total)}
        </p>
      )}
      {register && (
        // Stessa posizione per «pronto» e «non pronto»: dopo il tocco la pagina si rilegge (il DDT risulta registrato)
        // e la ricevuta mostrata resta, invece di sparire con il pulsante.
        <PracticeRegister key={[practice.id, practice.documentId, packKey].join('/')} receiptId={practice.id} documentId={practice.documentId ?? null} label={`Registra questo DDT · ${ddtLabel}`}
          rows={rows} allowInitial={canInitialize(practice)} question={question}
          initial={register.outcome === 'ready' ? register.preview : null} message={register.outcome === 'not_ready' ? register.message : null} />
      )}
      {!open && practice.status !== 'cancelled' && canWrite && practice.documentId && (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-sm">Il carico è chiuso. Puoi controllare i prezzi per le ricette senza muovere la merce.</p>
          <ButtonLink href={`/documents/${practice.documentId}#prezzi-ddt`} size="sm">Verifica i prezzi provvisori</ButtonLink>
        </div>
      )}
    </section>
  );
}
