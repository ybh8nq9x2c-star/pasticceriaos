'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { businessToday } from '@/lib/business-calendar';
import { formatDateShort } from '@/lib/utils';
import { isExpired, type DdtIntake, type PackChoice } from '@/modules/goods-receipts/ddt-checks';
import { previewPracticeAction, registerPracticeAction } from '@/modules/whatsapp/site-actions';
import type { PracticePreview, ReviewQuestion } from '@/modules/whatsapp/site-practice';

interface CountRow {
  position: number;
  name: string;
  unit: string;
  max: number | null;
  expiry: string | null;
}
interface Props {
  receiptId: string;
  documentId: string | null;
  label: string;
  initial: PracticePreview | null;
  message: string | null;
  question?: ReviewQuestion;
  allowInitial: boolean;
  rows: CountRow[];
}

const wrap = 'h-auto min-h-11 !whitespace-normal py-2 text-center';
const entry = 'min-h-11 min-w-0 rounded-lg border border-border bg-surface px-3 text-base text-ink';
const valueOf = (raw = '') => /^\d+(?:[.,]\d{1,4})?$/.test(raw.trim()) ? Number(raw.trim().replace(',', '.')) : NaN;

// Anteprima e conferma ripetono gli stessi controlli di Telegram. La scelta del formato salva
// una bozza. Solo un secondo riepilogo, con un'altra chiave, può muovere il magazzino.
export function PracticeRegister({ receiptId, documentId, label, initial, message, question, allowInitial, rows }: Props) {
  const router = useRouter();
  const [preview, setPreview] = useState(initial);
  const [seenInitial, setSeenInitial] = useState(initial?.seen ?? null);
  if ((initial?.seen ?? null) !== seenInitial) {
    setSeenInitial(initial?.seen ?? null);
    setPreview(initial);
  }
  const [intake, setIntake] = useState<DdtIntake>();
  const [pack, setPack] = useState<PackChoice>();
  const [counting, setCounting] = useState(false);
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [size, setSize] = useState('');
  const [remember, setRemember] = useState(false);
  const [requestKey] = useState(() => crypto.randomUUID());
  const [note, setNote] = useState<string | null>(null);
  const [done, setDone] = useState<string[] | null>(null);
  const [pending, start] = useTransition();
  const field = question?.field;
  const packs = field === 'practice_pack_unit' || field === 'practice_pack';
  const position = question?.position;
  const show = (choice?: DdtIntake, format?: PackChoice) => start(async () => {
    setNote(null);
    const out = await previewPracticeAction({ receiptId, documentId, intake: choice, pack: format });
    if (out.outcome !== 'ready') { setNote(out.message); return; }
    setIntake(choice);
    setPack(format);
    setPreview(out.preview);
  });
  const register = () => start(async () => {
    if (!preview) return;
    const out = await registerPracticeAction({ receiptId, documentId, seen: preview.seen, requestKey, intake, pack });
    if (out.outcome === 'applied') {
      setDone(out.lines);
      setNote(null);
      router.refresh();
    } else {
      if (out.outcome === 'changed') setPreview(out.preview);
      setNote(out.message);
    }
  });
  const count = () => {
    const remaining = rows.map(r => ({ position: r.position, quantity: valueOf(counts[r.position]) }));
    const i = remaining.findIndex(({ quantity }, j) => !Number.isFinite(quantity) || quantity > (rows[j].max ?? 1_000_000)
      || (['pz', 'bustina', 'foglio'].includes(rows[j].unit) && !Number.isInteger(quantity)));
    if (i !== -1) {
      setNote('Controlla la quantità di ' + rows[i].name + '. Scrivi zero se non ne rimane.');
      return;
    }
    show({ mode: 'initial', remaining });
  };
  if (done) return <div role="status" className="space-y-1 rounded-lg bg-success-light p-3 text-sm" data-testid="practice-register-receipt">
    {done.map((x, i) => <p key={i} className="break-words">{x}</p>)}
  </div>;
  const alert = note && <p role="alert" data-testid="practice-register-note" className="font-semibold text-warning-strong">{note}</p>;
  if (preview) return (
    <div className="space-y-3 rounded-lg border border-border bg-surface p-3 text-sm" data-testid="practice-register">
      <div className="space-y-1" data-testid="practice-register-preview">
        {preview.lines.map((x, i) => <p key={i} className={/scadut/i.test(x) ? 'font-semibold text-warning-strong' : 'whitespace-pre-wrap break-words'}>{x}</p>)}
      </div>
      {alert}
      <div className="flex flex-wrap gap-2">
        {(intake || pack) && <Button variant="secondary" type="button" disabled={pending} onClick={() => { setPreview(null); setNote(null); }}>Modifica</Button>}
        <Button type="button" onClick={register} loading={pending} data-testid="practice-register-button" className={wrap}>
          {preview.step === 'pack' ? 'Salva formato in bozza' : preview.confirmLabel === 'È un’altra consegna' ? preview.confirmLabel
            : preview.step === 'initial' ? 'Conferma giacenze iniziali' : label}
        </Button>
      </div>
      <p className="text-xs text-ink-muted">{preview.step === 'pack' ? 'Il magazzino resta invariato fino alla conferma del carico.'
        : 'La conferma riguarda solo questo DDT. Le altre bozze restano aperte.'}</p>
    </div>
  );
  if (packs && position) return (
    <fieldset disabled={pending} className="space-y-3 rounded-lg border border-border bg-surface p-4 text-sm" data-testid="practice-pack">
      <legend className="font-semibold">Formato della confezione</legend>
      <p>{message}</p>
      {field === 'practice_pack_unit' ? <div className="flex flex-wrap gap-2">
        {question?.options.map(o => <Button key={o.value} type="button" className={wrap} variant="secondary"
          onClick={() => show(undefined, { position, size: o.value === 'pieces' ? 1 : Number(o.value.split(':')[1]), remember: false })}>
          {o.label}
        </Button>)}
      </div> : <>
        <label className="grid gap-1 font-semibold">Pezzi per confezione
          <input type="text" inputMode="numeric" value={size} onChange={e => setSize(e.target.value)} className={entry} />
        </label>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
          Ricorda il formato per i prossimi DDT del fornitore</label>
        <Button type="button" disabled={!/^\d+$/.test(size) || Number(size) < 1 || Number(size) > 100_000}
          onClick={() => show(undefined, { position, size: Number(size), remember })}>Verifica formato</Button>
      </>}
      {alert}
    </fieldset>
  );
  if (field === 'practice_intake' || field === 'practice_remaining') return (
    <fieldset disabled={pending} className="space-y-3 rounded-lg border border-border bg-surface p-4 text-sm" data-testid="practice-intake">
      <legend className="font-semibold">Come vuoi registrare la merce?</legend>
      <p>{message}</p>
      {!counting ? <>
        <Button type="button" className={wrap} variant="secondary" onClick={() => show({ mode: 'arrival' })}>Registra la consegna</Button>
        <p>Carichi le quantità ricevute. Controlla prima se le hai già registrate.</p>
        {allowInitial && <>
          <Button type="button" className={wrap} variant="secondary" onClick={() => { setCounting(true); setNote(null); }}>Inserisci giacenze iniziali</Button>
          <p>Indica quanto resta di ogni prodotto. Questa scelta è riservata ai prodotti senza movimenti precedenti.</p>
        </>}
      </> : <>
        <p className="font-semibold">Quanto rimane oggi? Compila tutte le righe. Scrivi 0 per i prodotti finiti.</p>
        {rows.map(r => <label key={r.position} className="grid gap-1 border-t border-divider py-2">
          <span className="font-semibold">{r.position}. {r.name}</span>
          {isExpired(r.expiry, businessToday()) && <span className="text-warning-strong">Scadenza superata il {formatDateShort(r.expiry!)}</span>}
          <span className="flex flex-wrap items-center gap-2">
            <input type="text" inputMode={['pz', 'bustina', 'foglio'].includes(r.unit) ? 'numeric' : 'decimal'} aria-label={'Residuo ' + r.name} className={entry + ' w-28'}
              value={counts[r.position] ?? ''} onChange={e => setCounts({ ...counts, [r.position]: e.target.value })} />
            {r.unit}{r.max !== null ? ' su ' + r.max.toLocaleString('it-IT', { maximumFractionDigits: 7 }) + ' ' + r.unit : ''}
          </span>
        </label>)}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => { setCounting(false); setNote(null); }}>Indietro</Button>
          <Button type="button" onClick={count}>Controlla giacenze</Button>
        </div>
      </>}
      {alert}
    </fieldset>
  );
  return message ? <p className="text-sm text-ink-muted" data-testid="practice-register-not-ready">{message}</p> : null;
}
