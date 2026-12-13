-- Un DDT successivo a una consegna manuale usa una riga propria, sempre sullo
-- stesso ordine. Il documento può adottare soltanto la riga attesa ancora vuota.
-- Le quantità, i lotti e le bozze precedenti rimangono sulla loro riga.
-- Conserviamo corpo, firma, permessi e controlli della 100. In caso di deriva
-- nella selezione della riga interrompiamo la migrazione prima di sostituirla.
begin;
do $migration$
declare
  definition text := pg_get_functiondef('public.receive_delivery_note(jsonb,uuid)'::regprocedure);
  before_clause constant text := 'and document_key is null and not (id = any(v_touched))';
  after_clause constant text := 'and document_key is null and not (id = any(v_touched))
         and qty_posted = 0 and qty_received = 0
         and lot_number is null and expiry_date is null and discrepancy_reason is null';
begin
  if array_length(string_to_array(definition, before_clause), 1) <> 2
     or strpos(definition, after_clause) > 0 then
    raise exception 'La selezione delle righe di receive_delivery_note è cambiata. Verificare la 129.';
  end if;
  execute replace(definition, before_clause, after_clause);
end
$migration$;
commit;
