'use client';

import { useActionState, useEffect, useState } from 'react';
import { FACT_LABELS } from '@/lib/fact-state';
import { Button } from '@/components/ui/Button';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, type SourceRead } from '@/lib/source-status';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import { ALLERGENS, type Declaration, type RecipeReview } from '@/modules/production/allergens';
import { saveDeclarationAction, saveRecipeReviewAction } from '@/modules/production/allergen-actions';

type Sheet =
  | { kind: 'ingredient'; value: Declaration | null }
  | { kind: 'recipe'; value: RecipeReview | null };
type FormProps = Sheet & { id: string; canEdit: boolean; read: SourceRead };

const groups = [...new Set(ALLERGENS.map(a => a.group))].map(group => ({
  group, items: ALLERGENS.filter(a => a.group === group),
}));
const field = 'block mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-base text-ink';
const check = 'flex min-h-11 cursor-pointer items-center gap-3 py-2';
const checkbox = 'h-5 w-5 shrink-0 accent-primary';

function names(codes: string[]) {
  return ALLERGENS.filter(a => codes.includes(a.code)).map(a => a.label).join(', ') || 'Nessuna indicazione';
}

function ReadOnlySheet(sheet: Sheet) {
  if (!sheet.value?.reviewedAt) return <p>La verifica è ancora da fare.</p>;
  return (
    <dl className="space-y-3 [overflow-wrap:anywhere]">
      {sheet.kind === 'ingredient' ? <>
        <div><dt className="font-semibold">Scheda del fornitore</dt><dd>{sheet.value.source}</dd></div>
        <div><dt className="font-semibold">Composizione</dt><dd className="whitespace-pre-wrap">{sheet.value.composition}</dd></div>
        <div><dt className="font-semibold">Allergeni presenti</dt><dd>{names(sheet.value.contains)}</dd></div>
      </> : (
        <div>
          <dt className="font-semibold">Scadenza del prodotto finito</dt>
          <dd>{sheet.value.expiryDays === 0 ? 'Il giorno stesso' : `Dopo ${sheet.value.expiryDays} ${sheet.value.expiryDays === 1 ? 'giorno' : 'giorni'}`}</dd>
        </div>
      )}
      <div>
        <dt className="font-semibold">{sheet.kind === 'recipe' ? 'Possibili tracce in laboratorio' : 'Possibili tracce'}</dt>
        <dd>{names(sheet.value.traces)}</dd>
      </div>
    </dl>
  );
}

function SheetFields(sheet: Sheet) {
  const declaration = sheet.kind === 'ingredient' ? sheet.value : null;
  const [composition, setComposition] = useState(declaration?.composition ?? '');
  const [source, setSource] = useState(declaration?.source ?? '');
  const [expiry, setExpiry] = useState(sheet.kind === 'recipe' ? String(sheet.value?.expiryDays ?? '') : '');
  const [selection, setSelection] = useState<Record<string, string>>(() => Object.fromEntries(
    ALLERGENS.map(({ code }) => [code,
      declaration?.contains.includes(code) ? 'contains' : sheet.value?.traces.includes(code) ? 'traces' : '',
    ]),
  ));
  const select = (code: string, value: string) => setSelection(previous => ({ ...previous, [code]: value }));

  return (
    <>
      {sheet.kind === 'ingredient' ? <>
        <label className="block">Riferimento della scheda del fornitore
          <input name="source" maxLength={200} required className={field} value={source}
            onChange={e => setSource(e.target.value)} placeholder="Fornitore, nome del prodotto e data" />
        </label>
        <label className="block">Composizione dichiarata
          <textarea name="composition" required maxLength={1000} rows={3} className={field}
            value={composition} onChange={e => setComposition(e.target.value)} />
        </label>
        <p className="text-sm text-ink-muted">Riporta la composizione come appare sulla scheda. Indica qui sotto gli allergeni presenti e le possibili tracce.</p>
      </> : <>
        <label className="block">Giorni alla scadenza del prodotto finito
          <input name="expiryDays" type="number" inputMode="numeric" min={0} max={3650} step={1} required
            className={`${field} max-w-36`} value={expiry} onChange={e => setExpiry(e.target.value)} />
        </label>
        <p className="text-sm text-ink-muted">Con 0 il prodotto scade il giorno stesso. La durata del semilavorato si imposta a parte.</p>
        <p>Seleziona solo le possibili tracce dovute alla lavorazione in laboratorio. Quelle delle materie prime sono già nelle rispettive schede.</p>
      </>}
      {groups.map(({ group, items }) => (
        <fieldset key={group} className="min-w-0 border-t border-divider pt-2">
          <legend className="pr-3 font-semibold">{group}</legend>
          <div className={sheet.kind === 'ingredient' ? 'space-y-1' : 'grid gap-x-4 sm:grid-cols-2'}>
            {items.map(({ code, label }) => sheet.kind === 'ingredient' ? (
              <label key={code} className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-1">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
                <select className="min-h-11 max-w-full rounded-lg border border-border bg-surface px-2 text-base"
                  data-allergen={code} value={selection[code]} onChange={e => select(code, e.target.value)}>
                  <option value="">Non indicato</option>
                  <option value="contains">Presente</option>
                  <option value="traces">Possibile traccia</option>
                </select>
                {selection[code] && <input type="hidden" name={selection[code]} value={code} />}
              </label>
            ) : (
              <label key={code} className={check}>
                <input className={checkbox} type="checkbox" name="traces" value={code}
                  checked={selection[code] === 'traces'} onChange={e => select(code, e.target.checked ? 'traces' : '')} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
    </>
  );
}

function SaveSheet(props: FormProps) {
  const ingredient = props.kind === 'ingredient';
  const action = ingredient ? saveDeclarationAction : saveRecipeReviewAction;
  const [state, submit, pending] = useActionState<ActionState, FormData>(action, IDLE_STATE);
  const revision = props.value?.revision ?? '';
  const [reviewed, setReviewed] = useState(false);
  const [edited, setEdited] = useState(false);
  useEffect(() => { setReviewed(false); }, [state, revision]);
  return (
    <form action={submit} onChange={event => {
      if (event.target.getAttribute('name') !== 'reviewed') setReviewed(false);
      setEdited(true);
    }} onSubmit={() => setEdited(false)}>
      <input type="hidden" name="id" value={props.id} />
      <input type="hidden" name="revision" value={revision} />
      <fieldset key={revision} disabled={pending} className="min-w-0 space-y-4">
        <SheetFields {...props} />
        <label className={`${check} border-t border-divider font-semibold`}>
          <input className={checkbox} type="checkbox" name="reviewed" value="on" required checked={reviewed} onChange={event => setReviewed(event.target.checked)} />
          {ingredient ? 'Ho confrontato la composizione e gli allergeni con la scheda del fornitore.'
            : 'Ho verificato la scadenza e le possibili tracce in laboratorio.'}
        </label>
        <Button type="submit" className="min-h-11 w-full sm:w-auto" loading={pending}>
          {ingredient ? 'Salva scheda' : 'Salva verifica'}
        </Button>
      </fieldset>
      {!edited && !pending && state.status === 'error' && <p role="alert" className="mt-2 text-danger">{state.error}</p>}
      {!edited && !pending && state.status === 'success' && <p role="status" className="mt-2 text-success-strong">{state.message ?? 'Verifica salvata.'}</p>}
    </form>
  );
}

export function AllergenForm(props: FormProps) {
  const ingredient = props.kind === 'ingredient';
  const testId = ingredient ? 'ingredient-declaration' : 'recipe-review';
  const title = ingredient ? 'Allergeni e composizione' : 'Verifica di laboratorio';
  const stamp = <SourceStamp source={sectionSource([props.read])} section={testId}
    retryHref={`/${ingredient ? 'ingredients' : 'recipes'}/${props.id}`} />;
  if (!props.read.ok) return stamp;
  const status = props.value?.stale ? `${FACT_LABELS.to_verify} di nuovo` : props.value?.reviewedAt
    ? `Verifica del ${new Date(props.value.reviewedAt).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })}`
    : FACT_LABELS.to_verify;
  return (
    <div id={ingredient ? 'allergeni' : 'verifica-laboratorio'} className="scroll-mt-24">
      <DetailDisclosure testId={testId} label={`${title} · ${status}`}>
        {props.value?.stale && <p className="text-sm font-semibold text-warning-strong">
          {ingredient ? 'I dati del prodotto sono cambiati. Ricontrolla la scheda del fornitore.'
            : 'La ricetta è cambiata. Ricontrolla la scadenza e le possibili tracce.'}
        </p>}
        {props.canEdit ? <SaveSheet {...props} /> : <ReadOnlySheet {...props} />}
        {stamp}
      </DetailDisclosure>
    </div>
  );
}
