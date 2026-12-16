import type { DocumentStatus, DocumentType } from '@/lib/database.types';

export const DOCUMENT_STATES = ['received', 'anomaly', 'matched', 'archived'] as const satisfies readonly DocumentStatus[];
export const DOCUMENT_TYPES = ['delivery_note', 'invoice', 'order_confirmation', 'credit_note'] as const satisfies readonly DocumentType[];

type Input = Record<string, string | string[] | undefined>;

export function documentFilters(input: Input) {
  const page = typeof input.pagina === 'string' ? Number(input.pagina) : 1;
  return {
    status: DOCUMENT_STATES.find(status => status === input.stato) ?? null,
    type: DOCUMENT_TYPES.find(type => type === input.tipo) ?? null,
    q: typeof input.q === 'string' ? input.q.trim().slice(0, 80) : '',
    page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
  };
}

export function documentsHref({ status, type, q, page }: Partial<ReturnType<typeof documentFilters>> = {}) {
  const params = new URLSearchParams();
  if (status) params.set('stato', status);
  if (type) params.set('tipo', type);
  if (q) params.set('q', q);
  if (page && page > 1) params.set('pagina', String(page));
  return params.size ? '/documents?' + params : '/documents';
}

// Il ritorno non può indicare altre pagine o riprodurre parametri di azioni.
export function documentsReturnHref(raw: string | string[] | undefined): string {
  if (typeof raw !== 'string' || !raw.startsWith('/documents?')) return '/documents';
  const query = new URLSearchParams(raw.slice('/documents?'.length).split('#')[0]);
  return documentsHref(documentFilters(Object.fromEntries(query)));
}

export function documentDetailHref(id: string, returnHref: string): string {
  const back = documentsReturnHref(returnHref);
  return '/documents/' + encodeURIComponent(id) + (back === '/documents' ? '' : '?ritorno=' + encodeURIComponent(back));
}
