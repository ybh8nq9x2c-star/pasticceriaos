'use client';

// =============================================================================
// PortalOrderActions — azioni touch-first del portale fornitore:
// conferma ordine (48px), segnala problema (textarea), upload DDT/fattura
// (input file con accept pdf+immagini: da mobile apre camera roll).
// =============================================================================

import { businessToday } from '@/lib/business-calendar';
import { useRef, useState, useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import {
  portalConfirmOrderAction,
  portalReportIssueAction,
  portalUploadDocumentAction,
} from '@/modules/portal/actions';
import type { OrderStatus } from '@/lib/database.types';

const fieldClass =
  'w-full rounded-xl border border-border px-3 py-3 bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring';

export function PortalOrderActions({
  token,
  orderId,
  status,
}: {
  token: string;
  orderId: string;
  status: OrderStatus;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [showIssue, setShowIssue] = useState(false);
  // V7 UX-25: «Scatta foto» apre la fotocamera, «Scegli file» la galleria/PDF.
  // Stesso campo, stessa validazione lato server (prepareUpload: magic byte,
  // dimensione, metadati EXIF/GPS rimossi).
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  function pick(camera: boolean) {
    const el = fileRef.current;
    if (!el) return;
    if (camera) {
      el.setAttribute('capture', 'environment');
      el.accept = 'image/*';
    } else {
      el.removeAttribute('capture');
      el.accept = '.pdf,image/*';
    }
    el.click();
  }

  const issueBound = portalReportIssueAction.bind(null, token, orderId) as (
    prev: ActionState, formData: FormData,
  ) => Promise<ActionState>;
  const [issueState, issueAction, issuePending] = useActionState(issueBound, IDLE_STATE);

  const uploadBound = portalUploadDocumentAction.bind(null, token, orderId) as (
    prev: ActionState, formData: FormData,
  ) => Promise<ActionState>;
  const [uploadState, uploadAction, uploadPending] = useActionState(uploadBound, IDLE_STATE);

  async function handleConfirm() {
    setConfirming(true);
    setConfirmError(null);
    const result = await portalConfirmOrderAction(token, orderId);
    setConfirming(false);
    if (result.status === 'error') setConfirmError(result.error);
    else router.refresh();
  }

  return (
    <div className="space-y-4">
      {/* Conferma */}
      {status === 'sent' && (
        <div className="bg-surface-2 rounded-xl border border-border p-4 space-y-3">
          {confirmError && <p className="text-sm text-danger">{confirmError}</p>}
          <button
            onClick={handleConfirm}
            disabled={confirming}
            className="w-full min-h-[48px] bg-primary text-primary-fg rounded-xl text-base font-bold hover:bg-primary-hover disabled:opacity-60 transition-colors"
          >
            {confirming ? 'Conferma in corso…' : '✓ Conferma ordine'}
          </button>
          <button
            onClick={() => setShowIssue((v) => !v)}
            className="w-full min-h-[48px] border border-danger-soft text-danger rounded-xl text-base font-semibold hover:bg-danger-light transition-colors"
          >
            Segnala un problema
          </button>
        </div>
      )}
      {status === 'confirmed' && (
        <div className="bg-neutral-light rounded-xl border border-border p-4 text-sm text-ink">
          ✓ Hai confermato questo ordine. Quando consegni, allega il DDT qui sotto.
        </div>
      )}
      {status === 'partial' && (
        <div className="bg-warning-light rounded-xl border border-warning-soft p-4 text-sm text-warning-strong">
          Consegna parziale: la pasticceria ha registrato solo una parte della merce. Il resto risulta
          ancora da consegnare. Allega il DDT della prossima consegna o segnala un problema.
        </div>
      )}
      {status === 'received' && (
        <div className="bg-success-light rounded-xl border border-success-soft p-4 text-sm text-success-strong">
          ✓ La pasticceria ha registrato la consegna. Puoi allegare la fattura qui sotto.
        </div>
      )}

      {/* Segnala problema */}
      {(showIssue || status !== 'sent') && status !== 'received' && (
        <div className={`bg-surface-2 rounded-xl border border-border p-4 ${!showIssue && status === 'sent' ? 'hidden' : ''}`}>
          {issueState.status === 'success' ? (
            <p className="text-sm font-semibold text-success-strong">✓ {issueState.message}</p>
          ) : (
            <form action={issueAction} className="space-y-3">
              <label htmlFor="portal-order-message" className="block text-sm font-medium text-ink">
                {status === 'sent' ? 'Descrivi il problema' : 'Comunica qualcosa alla pasticceria'}
              </label>
              <textarea
                id="portal-order-message"
                name="message"
                rows={3}
                required
                maxLength={1000}
                placeholder="es. Burro non disponibile fino a giovedì, posso sostituire con…"
                className={`${fieldClass} resize-none`}
              />
              {issueState.status === 'error' && (
                <p className="text-sm text-danger">{issueState.error}</p>
              )}
              <button
                type="submit"
                disabled={issuePending}
                className="w-full min-h-[48px] bg-primary text-primary-fg rounded-xl text-base font-semibold hover:bg-primary-hover disabled:opacity-60"
              >
                {issuePending ? 'Invio…' : 'Invia segnalazione'}
              </button>
            </form>
          )}
        </div>
      )}

      {/* Upload documento */}
      <div className="bg-surface-2 rounded-xl border border-border p-4">
        <p className="text-sm font-semibold text-ink mb-1">Allega DDT o fattura</p>
        <p className="text-xs text-ink-muted mb-3">
          Fotografa il documento o scegli un PDF. Le righe vengono precompilate
          dall&apos;ordine; dalla foto si tolgono posizione e dati della fotocamera.
        </p>
        {uploadState.status === 'success' ? (
          <p className="text-sm font-semibold text-success-strong">✓ {uploadState.message}</p>
        ) : (
          <form action={uploadAction} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <select name="documentType" aria-label="Tipo di documento" required defaultValue={status === 'received' ? 'invoice' : 'delivery_note'} className={fieldClass}>
                <option value="delivery_note">DDT</option>
                <option value="invoice">Fattura</option>
              </select>
              <input name="documentNumber" aria-label="Numero del documento" type="text" maxLength={100} placeholder="Numero doc." className={fieldClass} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input name="documentDate" aria-label="Data del documento" type="date" required defaultValue={businessToday()} className={fieldClass} />
              <input name="totalAmount" aria-label="Totale in euro" type="number" step="0.01" min={0} inputMode="decimal" placeholder="Totale €" className={fieldClass} />
            </div>
            <input
              ref={fileRef}
              name="file"
              type="file"
              accept=".pdf,image/*"
              aria-label="File del documento"
              data-testid="portal-file-input"
              onChange={(e) => setFileName(e.target.files?.[0]?.name ?? null)}
              className="sr-only"
            />
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => pick(true)}
                data-testid="portal-take-photo"
                className="min-h-[48px] rounded-xl border border-primary-soft bg-primary-light text-base font-semibold text-primary"
              >
                Scatta foto
              </button>
              <button
                type="button"
                onClick={() => pick(false)}
                data-testid="portal-choose-file"
                className="min-h-[48px] rounded-xl border border-border bg-surface-2 text-base font-semibold text-ink"
              >
                Scegli file
              </button>
            </div>
            <p className="text-xs text-ink-muted" aria-live="polite" data-testid="portal-file-name">
              {fileName ? `Pronto da inviare: ${fileName}` : 'Nessun file scelto. Puoi inviare anche solo numero e data.'}
            </p>
            {uploadState.status === 'error' && (
              <p className="text-sm text-danger">{uploadState.error}</p>
            )}
            <button
              type="submit"
              disabled={uploadPending}
              className="w-full min-h-[48px] bg-primary text-primary-fg rounded-xl text-base font-bold hover:bg-primary-hover disabled:opacity-60"
            >
              {uploadPending ? 'Invio…' : fileName ? 'Invia documento' : 'Invia senza file'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
