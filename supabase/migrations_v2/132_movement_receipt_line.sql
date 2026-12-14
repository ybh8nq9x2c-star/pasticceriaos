-- Un ricevimento può comprendere un primo arrivo manuale e più documenti.
-- Conserviamo la riga effettivamente caricata, comprese le righe fuori ordine.
-- Nessuna riscrittura dello storico: importo e data non identificano una riga.
begin;

alter table public.inventory_movements
  add column receipt_line_id uuid references public.purchase_receipt_lines(id);
create index inventory_movements_receipt_line_idx on public.inventory_movements(receipt_line_id)
  where receipt_line_id is not null;
comment on column public.inventory_movements.receipt_line_id is
  'Riga di carico effettiva. Per il documento di una parte fuori ordine si risale alla riga madre.';

-- Mantiene calcolo del delta, controlli, lock e permessi della funzione interna.
do $migration$
declare
  definition text := pg_get_functiondef('public.post_receipt_lines(uuid,uuid[])'::regprocedure);
  cols constant text := 'unit, reference_type, reference_id, performed_by, qty_before, qty_after, notes';
  vals constant text := 'v_product_unit, ''purchase_receipt'', p_receipt_id, v_user, v_before, v_before + v_post_qty,';
begin
  if array_length(string_to_array(definition, cols), 1) <> 2
     or array_length(string_to_array(definition, vals), 1) <> 2 then
    raise exception 'La scrittura del movimento in post_receipt_lines è cambiata. Verificare la 132.';
  end if;
  execute replace(replace(definition, cols, 'receipt_line_id, ' || cols), vals, 'v_line.id, ' || vals);
end
$migration$;

commit;
