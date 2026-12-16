import { ORDER_LIST_STATES } from '@/modules/ordering/list-views';

export function ordersHref(stato?: string | null, q = '', pagina = 1) {
  const params = new URLSearchParams();
  if (stato && (stato === 'da-ricevere' || ORDER_LIST_STATES.some(view => view.key === stato))) {
    params.set('stato', stato);
  }
  if (q.trim()) params.set('q', q.trim().slice(0, 80));
  if (Number.isSafeInteger(pagina) && pagina > 1) params.set('pagina', String(pagina));
  return params.size ? '/orders?' + params : '/orders';
}

// Ricostruisci sempre una destinazione locale. Il parametro arriva anche da link esterni.
export function ordersReturnHref(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || !value.startsWith('/orders?')) return '/orders';
  const params = new URLSearchParams(value.slice('/orders?'.length).split('#')[0]);
  const stato = params.get('stato');
  let href = ordersHref(stato, params.get('q') ?? '', Number(params.get('pagina')));
  if (stato === 'da-ricevere') {
    for (const key of ['pratiche', 'condivisi']) {
      const page = Number(params.get(key));
      if (Number.isSafeInteger(page) && page > 1) href += `&${key}=${page}`;
    }
  }
  return href;
}

export function orderDetailHref(id: string, returnHref: string): string {
  const back = ordersReturnHref(returnHref);
  return '/orders/' + encodeURIComponent(id) + (back === '/orders' ? '' : '?ritorno=' + encodeURIComponent(back));
}
