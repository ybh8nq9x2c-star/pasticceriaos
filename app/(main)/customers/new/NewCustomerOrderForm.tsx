'use client';

import { startTransition, useActionState, useRef, useState } from 'react';
import { PriceEstimate } from '@/components/customers/PriceEstimate';
import type { VatRegime } from '@/modules/identity/fiscal-regime';
import { Plus, Trash2 } from 'lucide-react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { button, euro, field, label } from '@/components/customers/presentation';
import { newRequestKey } from '@/lib/device-draft';
import { IDLE_STATE } from '@/lib/utils';
import { createCustomerOrderAction } from '@/modules/customers/actions';
import { saveQuoteAction } from '@/modules/customers/quote-actions';
import type { CustomerOrder } from '@/modules/customers/types';
import type { CustomerQuote, QuoteState } from '@/modules/customers/quote-types';

interface RecipeOption {
  id: string;
  name: string;
  price: number | null;
  rate: number | null;
  cost: number | null;
  portionsPerPiece: number | null;
}

interface ItemRow {
  key: number;
  recipeId: string;
  description: string;
  quantity: string;
  unitPrice: string;
  notes: string;
}

const blank = (key: number): ItemRow => ({ key, recipeId: '', description: '', quantity: '1', unitPrice: '', notes: '' });
const toCents = (s: string) => Math.round(Number(s) * 100);
const suggested = (recipe?: RecipeOption) => recipe?.portionsPerPiece === 1 && recipe.price !== null ? String(recipe.price) : '';

// Il collegamento è manuale. Un numero di persone non cambia mai i pezzi da produrre.
function checkServings(item: ItemRow, recipe: RecipeOption, notes: string) {
  const size = recipe.portionsPerPiece;
  const count = Number(item.quantity);
  const request = [item.description === recipe.name ? '' : item.description, item.notes, notes]
    .join(' ').match(/\b(\d+)\s*(?:persone|porzioni|invitati|coperti)\b/iu);
  if (!request || count <= 0) return null;
  const requested = Number(request[1]);
  if (!requested || (size !== null && (size === requested || size * count === requested))) return null;
  return requested;
}

export function NewCustomerOrderForm({ recipes, quote, repeat, back, today, regime }: {
  repeat?: CustomerOrder | null;
  regime: VatRegime | null;
  recipes: RecipeOption[];
  quote?: CustomerQuote | null;
  back: string;
  today: string;
}) {
  const quoting = quote !== undefined;
  const [items, setItems] = useState<ItemRow[]>(() => quote?.items.map((item, key) => ({
    key, recipeId: item.recipeId ?? '', description: item.description,
    quantity: String(item.quantity), unitPrice: String(item.unitPrice), notes: item.notes ?? '',
  })) ?? repeat?.items.map((item, key) => ({
    key, recipeId: recipes.find(r => r.id === item.recipeId)?.id ?? '', description: item.description,
    quantity: String(item.quantity), unitPrice: item.unitPrice == null ? '' : String(item.unitPrice), notes: '',
  })) ?? [blank(0)]);
  const nextKey = useRef(items.length);
  const [deposit, setDeposit] = useState(quote?.depositRequested ? String(quote.depositRequested) : '');
  const [notes, setNotes] = useState(quote?.notes ?? '');
  const [requestKey] = useState(newRequestKey);
  const [state, submit, pending] = useActionState<QuoteState, FormData>(async (prev, form) => {
    form.set('requestKey', requestKey);
    form.set('items', JSON.stringify(items.map(item => ({
      recipeId: item.recipeId || null,
      description: item.description,
      quantity: Number(item.quantity),
      unitPrice: item.unitPrice === '' ? null : Number(item.unitPrice),
      notes: item.notes,
    }))));
    if (quoting) {
      form.set('depositRequested', deposit || '0');
      return saveQuoteAction(prev, form);
    }
    const result = await createCustomerOrderAction(IDLE_STATE, form);
    return result.status === 'error' ? { error: result.error } : {};
  }, {});

  function update(key: number, prop: Exclude<keyof ItemRow, 'key'>, value: string) {
    setItems(rows => rows.map(item => {
      if (item.key !== key) return item;
      const changed = { ...item, [prop]: value };
      if (prop === 'recipeId') {
        const previous = recipes.find(r => r.id === item.recipeId);
        const recipe = recipes.find(r => r.id === value);
        if (!item.description || previous?.name === item.description) changed.description = recipe?.name ?? '';
        if (!item.unitPrice || item.unitPrice === suggested(previous)) {
          changed.unitPrice = recipe && checkServings(changed, recipe, rows.length === 1 ? notes : '') ? '' : suggested(recipe);
        }
      }
      return changed;
    }));
  }

  // Un prezzo assente lascia il totale sconosciuto. Le somme visibili sono in centesimi.
  const complete = items.every(item => item.unitPrice !== '' && Number(item.quantity) > 0);
  const total = complete ? items.reduce((sum, item) => sum + Number(item.quantity) * toCents(item.unitPrice), 0) : null;
  const excessive = total !== null && toCents(deposit) > total;
  const missingPrice = total === null && toCents(deposit) > 0;
  const unlinked = items.some(item => item.description.trim() && !item.recipeId);

  return (
    <form action={submit} className="space-y-5" data-testid={quoting ? 'quote-form' : 'order-form'}
      onSubmit={event => {
        // Mantieni tutti i campi, foto compresa, se il server chiede una correzione.
        event.preventDefault();
        if (pending) return;
        const form = new FormData(event.currentTarget);
        startTransition(() => submit(form));
      }}>
      {quote && <>
        <input type="hidden" name="id" value={quote.id} />
        <input type="hidden" name="revision" value={quote.revision} />
      </>}
      <fieldset disabled={pending} className="min-w-0 space-y-5">
        <Card>
          <CardBody className="space-y-4">
            <h2 className="text-lg font-bold">Cliente e ritiro</h2>
            <div>
              <label htmlFor="customer-order-customerName" className={label}>Nome cliente *</label>
              <input id="customer-order-customerName" name="customerName" autoComplete="off" required maxLength={200}
                defaultValue={quote?.customerName ?? repeat?.customerName} placeholder="Es. Maria Rossi" className={field} />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="customer-order-customerPhone" className={label}>Telefono</label>
                <input id="customer-order-customerPhone" name="customerPhone" type="tel" maxLength={50}
                  defaultValue={quote?.customerPhone ?? repeat?.customerPhone ?? ''} className={field} />
              </div>
              <div>
                <label htmlFor="customer-order-customerEmail" className={label}>Email</label>
                <input id="customer-order-customerEmail" name="customerEmail" type="email" maxLength={254}
                  defaultValue={quote?.customerEmail ?? repeat?.customerEmail ?? ''} className={field} />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="customer-order-pickupDate" className={label}>Data ritiro *</label>
                <input id="customer-order-pickupDate" name="pickupDate" type="date" required min={quoting || repeat ? today : undefined}
                  defaultValue={quote?.pickupDate} className={field} />
              </div>
              <div>
                <label htmlFor="customer-order-pickupTime" className={label}>Ora ritiro</label>
                <input id="customer-order-pickupTime" name="pickupTime" type="time"
                  defaultValue={quote?.pickupTime?.slice(0, 5) ?? ''} className={field} />
              </div>
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody className="space-y-4">
            <h2 className="text-lg font-bold">Articoli</h2>
            {items.map((item, index) => {
              const recipe = recipes.find(r => r.id === item.recipeId);
              const id = 'customer-item-' + index;
              const mismatch = recipe && checkServings(item, recipe, items.length === 1 ? notes : '');
              const size = recipe?.portionsPerPiece;
              const yieldLabel = size == null ? 'Resa da verificare' : size === 1
                ? 'Una porzione al pezzo' : `${size.toLocaleString('it-IT')} porzioni al pezzo`;
              return (
                <fieldset key={item.key} data-testid={id} className="min-w-0 space-y-3 border-t border-divider py-2">
                  <legend className="pr-3 text-sm text-ink-muted">Articolo {index + 1}</legend>
                  <div>
                    <label className={label} htmlFor={id + '-recipe'}>Ricetta per il laboratorio</label>
                    <select className={field} id={id + '-recipe'} name="recipeId" value={item.recipeId}
                      aria-describedby={recipe ? id + '-yield' : undefined}
                      onChange={e => update(item.key, 'recipeId', e.target.value)}>
                      <option value="">Fuori ricettario</option>
                      {item.recipeId && !recipe && <option value={item.recipeId} disabled>Ricetta da verificare</option>}
                      {recipes.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                    <div id={id + '-yield'} role="status" className="mt-1 text-sm">
                      {recipe && (mismatch ? (
                        <p className="rounded-lg bg-warning-light p-2 text-warning-strong">
                          Hai indicato {mismatch} {mismatch === 1 ? 'porzione' : 'porzioni'}. {yieldLabel}.
                          {' '}Verifica ricetta e prezzo. Il piano usa i pezzi indicati, senza adattare le dosi alle porzioni.
                          {' '}Puoi scegliere «Fuori ricettario» e collegare la ricetta in seguito.
                        </p>
                      ) : (
                        <p className="text-ink-muted">
                          {yieldLabel} · {recipe.price === null ? 'Prezzo da definire' : `Listino ${euro(recipe.price)} a porzione`}
                          {' · '}{recipe.cost === null ? 'Costo ingredienti da verificare' : `Ingredienti ${euro(recipe.cost)} al pezzo`}.
                          {size !== 1 && ' Indica il prezzo del pezzo intero.'}
                        </p>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className={label} htmlFor={id + '-description'}>Descrizione *</label>
                    <input className={field} id={id + '-description'} name="description" type="text" required maxLength={300}
                      placeholder="Descrizione (obbligatoria) · es. Millefoglie per 12 persone"
                      value={item.description} onChange={e => update(item.key, 'description', e.target.value)} />
                  </div>
                  <div className="grid grid-cols-2 gap-3 bigtext:grid-cols-1">
                    <div>
                      <label className={label} htmlFor={id + '-quantity'}>Pezzi *</label>
                      <input className={field} id={id + '-quantity'} name="quantity" type="number" inputMode="numeric"
                        required min="1" max="100000" step="1" value={item.quantity}
                        onChange={e => update(item.key, 'quantity', e.target.value)} />
                    </div>
                    <div>
                      <label className={label} htmlFor={id + '-price'}>Prezzo al pezzo (€){quoting && ' *'}</label>
                      <input className={field} id={id + '-price'} name="unitPrice" type="number" inputMode="decimal"
                        required={quoting} min="0" max="99999999.99" step="0.01" value={item.unitPrice}
                        onChange={e => update(item.key, 'unitPrice', e.target.value)} />
                    </div>
                  </div>
                  {quoting && <PriceEstimate key={item.recipeId} cost={mismatch ? null : recipe?.cost ?? null}
                    regime={regime} rate={recipe?.rate ?? null} apply={price => update(item.key, 'unitPrice', price)} />}
                  <div>
                    <label htmlFor={id + '-notes'} className={label}>Personalizzazioni</label>
                    <input className={field} id={id + '-notes'} name="personalization" maxLength={500}
                      placeholder="Es. Scritta «Auguri Sofia» e fragole" value={item.notes}
                      onChange={e => update(item.key, 'notes', e.target.value)} />
                  </div>
                  {items.length > 1 && <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button variant="ghost" className={button} aria-label={`Rimuovi articolo ${index + 1}`}
                      onClick={() => setItems(rows => rows.filter(row => row.key !== item.key))}>
                      <Trash2 size={16} aria-hidden="true" /> Rimuovi
                    </Button>
                    {item.unitPrice && item.quantity && <span className="tnum font-bold">
                      {euro(toCents(item.unitPrice) * Number(item.quantity) / 100)}
                    </span>}
                  </div>}
                </fieldset>
              );
            })}
            <Button className={button} variant="secondary" disabled={items.length >= 100}
              onClick={() => setItems([...items, blank(nextKey.current++)])}>
              <Plus size={16} aria-hidden="true" /> Aggiungi articolo
            </Button>
            {unlinked && <p className="text-sm text-warning-strong">
              Per calcolare dosi e ingredienti collega una ricetta a ogni articolo da produrre.
            </p>}
          </CardBody>
        </Card>
        <Card>
          <CardBody className="space-y-4">
            <div>
              <label htmlFor="customer-order-notes" className={label}>{quoting ? 'Note per il cliente' : 'Note'}</label>
              <textarea id="customer-order-notes" name="notes" rows={2} maxLength={2000}
                value={notes} onChange={e => setNotes(e.target.value)} className={field} />
            </div>
            {quoting && (
              <div>
                <label htmlFor="quote-photo" className={label}>{quote?.hasPhoto ? 'Sostituisci foto' : 'Foto di riferimento'}</label>
                <p id="quote-photo-guide" className="mb-1 text-sm text-ink-muted">
                  Solo per il laboratorio. JPEG, PNG o WebP fino a 5 MB.
                </p>
                <input id="quote-photo" type="file" name="photo" accept="image/jpeg,image/png,image/webp"
                  aria-describedby="quote-photo-guide" className="min-h-11 w-full max-w-full py-2 text-sm"
                  onChange={event => {
                    const file = event.target.files?.[0];
                    event.target.setCustomValidity(file && file.size > 5 * 1024 * 1024 ? 'Scegli una foto fino a 5 MB.' : '');
                  }} />
                {quote?.hasPhoto && <label className="flex min-h-11 items-center gap-2">
                  <input className="size-5" type="checkbox" name="removePhoto" /> Rimuovi la foto attuale
                </label>}
              </div>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardBody className="space-y-3">
            <div className="flex flex-wrap justify-between gap-2 text-lg font-bold">
              <h2>Totale</h2>
              <span className="tnum" data-testid="customer-total">{total === null ? 'Prezzo da definire' : euro(total / 100)}</span>
            </div>
            <div>
              <label htmlFor="customer-order-depositPaid" className={label}>
                {quoting ? 'Acconto richiesto (€)' : 'Acconto già incassato (€)'}
              </label>
              <input id="customer-order-depositPaid" name={quoting ? 'depositRequested' : 'depositPaid'} type="number"
                inputMode="decimal" step="0.01" min="0" max={total === null ? undefined : total / 100}
                className={field} value={deposit} onChange={e => setDeposit(e.target.value)} />
            </div>
            {excessive ? <p role="alert" className="text-danger">L’acconto supera il totale.</p>
              : missingPrice ? <p role="alert" className="text-warning-strong">Per indicare un acconto completa i prezzi.</p>
                : quoting ? <p className="text-sm text-ink-muted">L’acconto richiesto resta da incassare anche dopo l’accettazione.</p>
                  : total !== null && <p className="tnum font-semibold">Da incassare {euro((total - toCents(deposit)) / 100)}</p>}
          </CardBody>
        </Card>
      </fieldset>
      {state.error && <p role="alert" className="rounded-lg bg-danger-light p-3 text-danger">{state.error}</p>}
      <div className="flex flex-wrap justify-end gap-3">
        <ButtonLink href={back} className={button}>Annulla</ButtonLink>
        <Button type="submit" className={button} loading={pending} disabled={excessive || missingPrice}>
          {quoting ? 'Salva preventivo' : 'Registra ordine'}
        </Button>
      </div>
    </form>
  );
}
