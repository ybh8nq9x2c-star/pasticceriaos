-- =============================================================================
-- 084_work_drafts_discard_order.sql — Chiusura P0 · round 3, P3 (P0_SPOTCHECK.md «round 2» §P3)
--
-- La 081 ordinava i salvataggi, non gli scarti: discard_work_draft cancellava per
-- owner/tipo/ambito senza guardare la sequenza della bozza corrente. Verso
-- scoperto: lo stesso form svuota il piano (DELETE con seq N, l'autosave non lo
-- aspetta), poi si riprende a scrivere (POST con seq N+1). Se il POST arriva
-- prima, la UI riceve la conferma; poi il DELETE in ritardo cancellava proprio
-- quella versione.
--
-- Ora, sotto lo stesso lock: se la bozza corrente è dello STESSO scrittore con
-- una sequenza più alta di quella dello scarto, lo scarto è obsoleto e non
-- cancella nulla, né lascia la lapide (stesso trattamento del POST obsoleto).
-- Scrittore diverso o bozza senza ordine: lo scarto vale come prima (è la
-- persona che scarta ciò che vede). Stessa firma della 081: create or replace.
-- =============================================================================

create or replace function public.discard_work_draft(
  p_kind      text,
  p_scope     text default '',
  p_writer_id uuid default null,
  p_seq       bigint default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user  uuid := auth.uid();
  v_org   uuid := public.current_organization_id();
  v_scope text := coalesce(p_scope, '');
  v_cur   work_drafts%rowtype;
  n int;
begin
  perform public.assert_org_writer('discard_work_draft');  -- 074/080: P0001 · P0043 · P0050
  if (p_writer_id is null) <> (p_seq is null) or p_seq < 0 then
    raise exception 'Ordine della bozza non valido.' using errcode = 'P0042';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('work_drafts:' || v_org::text || ':' || v_user::text, 0));

  if p_writer_id is not null then
    select * into v_cur from work_drafts
    where organization_id = v_org and owner_id = v_user and kind = p_kind and scope = v_scope;
    if found and v_cur.writer_id = p_writer_id and v_cur.seq > p_seq then
      -- 084: scarto obsoleto, la versione salvata dopo resta
      return false;
    end if;
  end if;

  delete from work_drafts
  where organization_id = v_org and owner_id = v_user and kind = p_kind and scope = v_scope;
  get diagnostics n = row_count;
  if p_writer_id is not null then
    insert into work_draft_discards (organization_id, owner_id, kind, scope, writer_id, seq)
    values (v_org, v_user, p_kind, v_scope, p_writer_id, p_seq)
    on conflict (organization_id, owner_id, kind, scope) do update
      set writer_id = excluded.writer_id,
          seq = case when work_draft_discards.writer_id = excluded.writer_id
                     then greatest(work_draft_discards.seq, excluded.seq) else excluded.seq end,
          discarded_at = now();
  end if;
  return n > 0;
end;
$$;
revoke all on function public.discard_work_draft(text, text, uuid, bigint) from public, anon;
grant execute on function public.discard_work_draft(text, text, uuid, bigint) to authenticated;
comment on function public.discard_work_draft(text, text, uuid, bigint) is
  'ADR 011 (073, 074, 081, round 3 084): scarta la propria bozza. Viewer escluso. Uno scarto più vecchio di un salvataggio dello stesso scrittore non cancella (084).';

-- Rollback: riapplicare discard_work_draft dalla 081.
