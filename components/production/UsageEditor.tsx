'use client';

import { useState } from 'react';
import { formatQuantityFull, unitConversionFactor } from '@/lib/units';
import { usageFor, substituteOptions, type Alternative, type RecipeVersions, type UsageDraft } from '@/modules/production/actual-usage';

const field = 'min-h-11 w-full min-w-0 rounded-lg border border-border bg-surface px-2 text-base text-ink';
export function UsageEditor({ row, products, draft, change }: {
  row: RecipeVersions; products: Alternative[]; draft: UsageDraft; change: (draft: UsageDraft) => void;
}) {
  const { choice, usage, changed, error } = usageFor(row, draft, products);
  const batches = usage.batches;
  const setLine = (id: string, value: NonNullable<UsageDraft['entries']>[string]) =>
    change({ ...draft, entries: { ...draft.entries, [id]: value } });
  function scale(factor: number) {
    change({ ...draft, entries: Object.fromEntries(choice.lines.map(line =>
      [line.id, { ...draft.entries?.[line.id], amount: String(Number((line.quantity * batches * factor).toFixed(7))) }])) });
  }
  return <div className="min-w-0 space-y-2 rounded-lg border border-border p-3 text-sm" data-testid="usage-editor">
    {changed && <div className="space-y-2 rounded-lg bg-warning-light p-2 text-warning-strong">
      <label className="block font-semibold">{choice.name} · La ricetta è cambiata. Quale hai usato?
        <select className={field} value={draft.selected ?? ''} onChange={e => change({ selected: e.target.value })}>
          <option value="">Scegli la versione</option>
          {[row.planned!,row.current].map((v,i) => <option key={v.fingerprint} value={v.fingerprint}>
            {i ? 'Attuale' : 'Del piano'} · {v.output} pezzi per dose
          </option>)}
        </select>
      </label>
      {[row.planned!,row.current].map((v,i) => <p key={v.fingerprint} className="break-words">
        <b>{i ? 'Attuale' : 'Del piano'}</b> · {v.lines.map(l => l.name + ' ' + formatQuantityFull(l.quantity * batches) + ' ' + l.unit).join(', ')}
      </p>)}
    </div>}
    <details open={changed || undefined}>
      <summary className="min-h-11 cursor-pointer py-2 font-semibold text-primary">
        Consumi effettivi · {choice.name}{usage.lines.length ? ' (' + usage.lines.length + ' dichiarati)' : ''}
      </summary>
      <p className="text-ink-muted">Scrivi i totali per {batches === 1 ? 'una dose' : batches + ' dosi'}. I campi vuoti seguono la ricetta. Se usi una parte dell’impasto, controlla anche la resa.</p>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="link min-h-11" onClick={() => scale(1)}>Confermo le quantità previste</button>
        <button type="button" className="link min-h-11" onClick={() => scale(0.5)}>Dimezza le quantità previste</button>
        <button type="button" className="link min-h-11" onClick={() => change({ selected: draft.selected })}>Ripristina la ricetta</button>
      </div>
      {choice.lines.map(line => {
        const entry = draft.entries?.[line.id] ?? {};
        const options = substituteOptions(products, line);
        const product = products.find(p => p.id === (entry.productId || line.id));
        const lots = product?.lots ?? [];
        const replacing = !!entry.productId && entry.productId !== line.id;
        return <div key={line.id} className="space-y-1 border-t border-divider py-2">
          <div className="break-words font-medium">{line.name} · previsti {formatQuantityFull(line.quantity * batches)} {line.unit}</div>
          <div className="flex flex-wrap items-end gap-2">
            {options.length > 0 && <label className="min-w-0 flex-1 basis-40">Ingrediente usato
              <select className={field} value={entry.productId || line.id} onChange={e => setLine(line.id,{ productId: e.target.value })}>
                <option value={line.id}>{line.name}</option>
                {options.map(p => <option value={p.id} key={p.id}>{p.name} ({p.unit})</option>)}
              </select>
            </label>}
            <label className="w-32">Totale ({line.unit})
              <input aria-label={'Usato per ' + line.name + ' in ' + line.unit} className={field} inputMode="decimal" required={replacing || !!entry.lotId}
                placeholder={replacing || entry.lotId ? 'Obbligatorio' : formatQuantityFull(line.quantity * batches)}
                value={entry.amount ?? ''} onChange={e => setLine(line.id,{ ...entry, amount:e.target.value })} />
            </label>
          </div>
          {lots.length > 0 && <label className="block min-w-0">Lotto usato per {product?.name}
            <select className={field} value={entry.lotId ?? ''} onChange={e => setLine(line.id, { ...entry, lotId: e.target.value })}>
              <option value="">Automatico, prima scadenza</option>
              {lots.map(lot => <option key={lot.id} value={lot.id}>
                {lot.number || 'Senza numero'} · {lot.expiry.split('-').reverse().join('/')} · {formatQuantityFull(lot.remaining)} {lot.unit}
              </option>)}
            </select>
          </label>}
          {entry.lotId && <p className="text-ink-muted">Indica il totale prelevato da questo lotto. Deve coprire tutta la riga.</p>}
          {replacing && <p className="text-warning-strong">Il prelievo passa al sostituto. Verifica gli allergeni della variante prima di usare la scheda del lotto.</p>}
        </div>;
      })}
    </details>
    {error && <p role="alert" className="text-danger">{error}</p>}
  </div>;
}

export function StockPreview({ declarations, products }: {
  declarations: ReturnType<typeof usageFor>[]; products: Alternative[];
}) {
  const totals = new Map<string, number>();
  const requested = new Map<string, number>();
  for (const { usage, choice, error } of declarations) {
    if (error) return null;
    for (const line of choice.lines) {
      const edit = usage.lines.find(l => l.originalId === line.id);
      const p = products.find(p => p.id === (edit?.productId ?? line.id));
      if (!p) continue;
      const factor = unitConversionFactor(line.unit, p.unit);
      if (!factor) continue;
      const amount = (edit?.quantity ?? line.quantity * usage.batches) * factor;
      totals.set(p.id, (totals.get(p.id) ?? 0) + amount);
      if (edit?.lotId) requested.set(edit.lotId, (requested.get(edit.lotId) ?? 0) + amount);
    }
  }
  return <ul className="space-y-1 text-sm">
    {products.filter(p => totals.has(p.id)).map(p => {
      const qty = totals.get(p.id)!;
      const after = (p.stock ?? 0) - qty;
      const valid = (p.lots ?? []).reduce((n, l) => n + l.remaining * (unitConversionFactor(l.unit, p.unit) ?? 0), 0);
      return <li key={p.id} className="break-words">
        <b>{p.name}</b> · scarico {formatQuantityFull(qty)} {p.unit}
        {p.stock != null && <span className={after < -1e-9 ? 'text-warning-strong' : ''}> · saldo previsto {formatQuantityFull(after)} {p.unit}</span>}
        {p.lots && qty > valid + 1e-9 && <p className="text-warning-strong">Senza lotto valido · {formatQuantityFull(qty - valid)} {p.unit}</p>}
        {p.lots?.filter(l => requested.has(l.id)).map(l => {
          const used = requested.get(l.id)! * (unitConversionFactor(p.unit, l.unit) ?? 0);
          return <p key={l.id}>Lotto {l.number ?? 'senza numero'} · {formatQuantityFull(used)} {l.unit}
            {used > l.remaining + 1e-9 && <span className="text-danger"> · residuo insufficiente per il totale</span>}</p>;
        })}
      </li>;
    })}
  </ul>;
}

export function UsageFields({ row, products, obtained }: {
  row: RecipeVersions; products: Alternative[]; obtained: string;
}) {
  const [draft,setDraft] = useState<UsageDraft>({});
  const declaration = usageFor(row, draft, products);
  const { usage, error, reduced } = declaration;
  const missingYield = reduced && !obtained.trim();
  return <>
    <UsageEditor row={row} products={products} draft={draft} change={setDraft} />
    <StockPreview declarations={[declaration]} products={products} />
    {missingYield && <p role="alert" className="text-danger">Hai ridotto tutte le quantità. Indica anche la resa effettiva.</p>}
    <input type="hidden" name="usage" value={JSON.stringify(error || missingYield ? null : usage)} />
  </>;
}
