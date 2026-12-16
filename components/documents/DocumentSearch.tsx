'use client';

import Form from 'next/form';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { FormPending } from '@/components/ui/FormPending';
import { DOCUMENT_TYPE_LABELS } from '@/modules/documents/types';
import { DOCUMENT_TYPES, type documentFilters } from '@/lib/documents-links';

export function DocumentSearch({ status, type, q }: ReturnType<typeof documentFilters>) {
  return (
    <Form action="/documents" prefetch={false} role="search" data-testid="documents-search"
      className="grid grid-cols-[minmax(0,1fr)_31%_2.75rem] items-center gap-2 max-[359px]:grid-cols-[1fr_auto] bigtext:grid-cols-[1fr_auto] sm:grid-cols-[1fr_auto_auto]">
      {status && <input type="hidden" name="stato" value={status} />}
      <label className="relative min-w-0 max-[359px]:col-span-full bigtext:col-span-full">
        <span className="sr-only">Cerca per numero o fornitore</span>
        <input id="document-search" type="search" name="q" maxLength={80} defaultValue={q} placeholder="Numero o fornitore"
          className="h-11 w-full rounded-lg border border-border bg-surface-2 px-3 text-base text-ink placeholder:text-sm"
          onKeyDown={e => {
            if (e.key !== 'ArrowDown' || e.nativeEvent.isComposing || e.currentTarget.value !== q) return;
            const first = document.querySelector<HTMLAnchorElement>('#document-list tbody a');
            if (first) { e.preventDefault(); first.focus(); }
          }} />
      </label>
      <label className="min-w-0">
        <span className="sr-only">Tipo documento</span>
        <select name="tipo" defaultValue={type ?? ''}
          onChange={event => event.currentTarget.form?.requestSubmit()}
          className="h-11 w-full max-w-full rounded-lg border border-border bg-surface-2 px-2 text-sm font-medium text-ink sm:min-w-48">
          <option value="">Tutti i tipi</option>
          {DOCUMENT_TYPES.map(t => <option value={t} key={t}>{DOCUMENT_TYPE_LABELS[t]}</option>)}
        </select>
      </label>
      <Button type="submit" variant="secondary" className="relative min-h-11 min-w-11 !px-2 sm:!px-4">
        <Search size={17} aria-hidden /><span className="max-sm:sr-only">Cerca</span><FormPending />
      </Button>
    </Form>
  );
}
