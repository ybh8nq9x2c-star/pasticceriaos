'use client';

// =============================================================================
// useWorkDraft — ADR 011 (D2 = C): bozza SUL SERVER per piano di produzione e
// revisione import. Stessa interfaccia di useDeviceDraft (il form non cambia):
//   * all'apertura la bozza arriva dal server (`initial`, letta dalla pagina) e
//     si riprende anche da un altro browser o telefono dello stesso utente;
//   * una vecchia bozza V5 rimasta su questo dispositivo viene proposta una
//     volta e, se ripresa, passa al server (poi la copia locale si cancella);
//   * salvataggio con debounce via /api/work-drafts (RPC save_work_draft):
//     solo il proprietario la scrive; l'esito «non salvata» è dichiarato;
//   * `requestKey` stabile per tutta la bozza (ADR 008), rinnovata da clear().
// P3 (Chiusura P0):
//   * lettura della bozza server FALLITA ≠ nessuna bozza: con `serverState:
//     'unavailable'` non si salva nulla sul server (l'upsert sostituirebbe la
//     bozza esistente) e il form lo dice;
//   * la copia V5 sul dispositivo si cancella solo DOPO che il server ha
//     confermato il salvataggio (prima veniva tolta subito: con un errore del
//     backend si perdeva l'unica copia);
//   * la copia V5 è di origine non verificabile (`pendingOrigin: 'legacy'`).
// P3 round 2 (P0_SPOTCHECK §P3, migration 081):
//   * ordine in persistenza: ogni istanza del form è uno scrittore (`writerId`)
//     con una sequenza crescente; il DB rifiuta un salvataggio più vecchio di
//     quello già scritto (stale) o di uno scarto (discarded). Un POST ritardato
//     non sovrascrive il più recente e non ricrea una bozza scartata;
//   * «Scarta» sulla bozza del server aspetta la conferma del server prima di
//     nascondere il banner: se non arriva, la bozza resta proposta e si dice;
//   * la copia V5 del dispositivo si tocca solo se è QUELLA proposta o ripresa:
//     scartare o chiudere la bozza del server non cancella una v1 distinta.
// P3 round 3 (084): lo scarto porta la sua sequenza e il DB non cancella una
// versione salvata dopo; `clear()` chiude sul server solo la bozza che questo
// form ha davvero usato (ripresa o salvata da lui), mai una bozza indipendente
// ancora in attesa di decisione; `discardFailed` lascia il banner visibile.
// Rilascio · Fase A:
//   * «del form» = ripresa da questo form OPPURE con almeno un salvataggio INVIATO da
//     lui, anche se la risposta non è ancora arrivata. Lo scarto di chiusura parte con
//     una sequenza più alta di ogni POST del form: se il POST è già arrivato la 084 lo
//     cancella, se arriva dopo la lapide della 081 lo respinge (discarded). L'esito non
//     dipende dall'ordine di arrivo delle risposte;
//   * la chiave di richiesta del form è SUA: quella della bozza proposta si adotta solo
//     alla ripresa. Un piano creato da zero con la bozza ancora in attesa non riusa la
//     chiave di quella bozza (altrimenti la ripresa successiva ricadeva sul primo piano).
// Bozza già salvata (residuo 1 del redesign):
//   * `locked`: il form non si modifica finché la bozza proposta non è risolta. Prima si poteva scrivere
//     con la scelta in sospeso, ma salvare avrebbe sostituito la bozza, quindi quel testo si perdeva alla
//     ricarica. Ora prima si sceglie («Riparti dalla bozza» o «Scarta», confermati), poi si scrive;
//   * vale anche prima dell'idratazione (`ready` falso: il controllo non è ancora fatto) e se lo scarto non
//     è confermato dal server (la bozza resta, il banner lo dice, si riprova);
//   * lettura della bozza fallita: il form resta bloccato finché non si riprova o si sceglie esplicitamente
//     «Continua senza bozza» (`continueWithoutDraft`), sapendo che quello che si scrive non è salvato;
//   * dopo «Scarta» lo stato del form (quello iniziale: non si poteva modificare) si salva come prima;
//   * testo non ancora confermato dal server (attesa di 800 ms, POST in volo, salvataggio non riuscito, oppure
//     scritto dopo «Continua senza bozza»): la pagina chiede conferma prima di uscire (`beforeunload`). Prima,
//     ricaricando in quel momento, la pagina si riapriva vuota senza avviso e il testo era perso in silenzio.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { newRequestKey, parseDraft, type DeviceDraft, type DraftOrigin } from '@/lib/device-draft';
import { discardWorkDraftRemote, saveWorkDraftRemote, type SaveWorkDraftResult } from '@/lib/work-draft-client';
import type { DeviceDraftApi } from './useDeviceDraft';
import { draftSaveDecision } from '@/lib/draft-baseline';

export interface ServerDraftSnapshot {
  payload: unknown;
  openRow: string | null;
  requestKey: string | null;
  updatedAt: string;
}

export interface WorkDraftApi<T> extends DeviceDraftApi<T> {
  /** true = scarto confermato (dal server, se la bozza era lì). false = la bozza resta. */
  discard: () => Promise<boolean>;
  /** Dove vive la bozza in attesa di ripresa: server o (vecchia) copia del dispositivo. */
  pendingFrom: 'server' | 'device' | null;
  error: string | null;
  /** Salvataggio sul server in corso (es. migrazione della copia del dispositivo). */
  saving: boolean;
  /** P3 round 3: l'ultimo scarto della bozza proposta non è stato confermato dal server. */
  discardFailed: boolean;
  /** Controllo della bozza da proporre fatto (dopo l'idratazione): prima, `pending` è null anche se c'è. */
  ready: boolean;
  /** Il form non va reso modificabile: bozza da risolvere, controllo non ancora fatto o lettura fallita. */
  locked: boolean;
  /** Lettura della bozza fallita e nessuna scelta fatta: si propone di riprovare o continuare senza. */
  unavailablePending: boolean;
  /** Dopo una lettura fallita: si lavora senza bozza, sapendo che non si salva. */
  continueWithoutDraft: () => void;
}

export const WORK_DRAFT_CLOSE_FAILED =
  'La bozza sul server non si è potuta chiudere: alla prossima apertura la ritrovi, scartala allora.';
export const WORK_DRAFT_SUPERSEDED =
  'Questa bozza è stata scartata o salvata più di recente altrove: le modifiche di questa pagina non sono la bozza salvata.';

export const WORK_DRAFT_UNAVAILABLE =
  'La bozza salvata sul server non si è potuta leggere: per non sovrascriverla, le modifiche di questa pagina non vengono salvate come bozza. Ricarica la pagina tra poco.';

export function useWorkDraft<T>(opts: {
  kind: 'plan' | 'recipe-import';
  initial: ServerDraftSnapshot | null;
  /** Esito della lettura della bozza sul server fatta dalla pagina. */
  serverState?: 'loaded' | 'unavailable';
  isData: (x: unknown) => x is T;
  isMeaningful?: (d: T) => boolean;
  saveInitial?: boolean;
  /** Chiave della bozza V5 sul dispositivo, da migrare al server. */
  legacyStorageKey?: string;
}): WorkDraftApi<T> {
  const { kind, initial, isData, isMeaningful, saveInitial = false, legacyStorageKey, serverState = 'loaded' } = opts;
  const serverBlocked = serverState === 'unavailable';
  const [pending, setPending] = useState<DeviceDraft<T> | null>(null);
  const [pendingFrom, setPendingFrom] = useState<'server' | 'device' | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(serverBlocked ? WORK_DRAFT_UNAVAILABLE : null);
  const [saving, setSaving] = useState(false);
  const [decided, setDecided] = useState(false);
  // Fase A: chiave propria del form; quella della bozza proposta si adotta in resume().
  const [requestKey, setRequestKey] = useState<string>(() => newRequestKey());
  const baseline = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  // 081: scrittore = questa istanza del form; `order` cresce a ogni salvataggio o scarto inviato.
  const writerId = useRef<string>(newRequestKey());
  const order = useRef(0);
  /** La copia V5 del dispositivo è quella che il form sta usando (ripresa, migrazione non confermata). */
  const usingLegacy = useRef(false);
  /**
   * La bozza del server è «del form»: ripresa qui, o con almeno un salvataggio INVIATO da
   * questo form (Fase A: anche con la risposta ancora in volo). Solo allora clear() la chiude.
   */
  const consumed = useRef(false);
  const [discardFailed, setDiscardFailed] = useState(false);
  const [withoutDraft, setWithoutDraft] = useState(false);
  /** Ultimo stato del form passato a save(): dopo «Scarta» si salva questo, senza aspettare un'altra modifica. */
  const latest = useRef<{ data: T; openRow: string | null } | null>(null);
  const flushAfterDiscard = useRef(false);
  /** Residuo 1: c'è testo che il server non ha ancora confermato (vedi `beforeunload` sotto). */
  const [unsaved, setUnsaved] = useState(false);
  /** Primo stato visto con la bozza non leggibile: dopo «Continua senza bozza», diverso da questo = testo non salvato. */
  const blockedBaseline = useRef<string | null>(null);

  useEffect(() => {
    if (serverBlocked) {
      // Nessuna proposta di ripresa né migrazione: non sappiamo cosa c'è sul server.
      setDecided(true);
      return;
    }
    if (initial && isData(initial.payload) && (!isMeaningful || isMeaningful(initial.payload))) {
      setPending({ v: 1, kind, savedAt: initial.updatedAt, openRow: initial.openRow, requestKey: initial.requestKey, data: initial.payload });
      setPendingFrom('server');
      return;
    }
    if (legacyStorageKey) {
      try {
        const d = parseDraft<T>(window.localStorage.getItem(legacyStorageKey), kind, isData);
        if (d && (!isMeaningful || isMeaningful(d.data))) {
          setPending(d);
          setPendingFrom('device');
          return;
        }
      } catch {
        /* localStorage non disponibile: niente da migrare */
      }
    }
    setDecided(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pulizia del timer allo smontaggio, registrata sempre (prima l'effetto
  // usciva prima di registrarla quando c'era una bozza da riprendere).
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const removeLegacy = useCallback(() => {
    if (!legacyStorageKey) return;
    try {
      window.localStorage.removeItem(legacyStorageKey);
    } catch {
      /* niente da fare */
    }
  }, [legacyStorageKey]);

  /** true = il server ha confermato QUESTO salvataggio. */
  const push = useCallback(
    async (data: T, openRow: string | null, key: string): Promise<boolean> => {
      if (serverBlocked) return false;
      const mine = ++seq.current;
      // Fase A: dal momento dell'INVIO la bozza sul server è (o sarà) di questo form.
      consumed.current = true;
      // P3: fetch con timeout verso /api/work-drafts (lib/work-draft-client): un errore di
      // rete è un esito «non salvata», non un'eccezione che arriva all'error boundary.
      const res: SaveWorkDraftResult = await saveWorkDraftRemote({
        kind, payload: data, openRow, requestKey: key, writerId: writerId.current, seq: ++order.current,
      });
      if (mine !== seq.current) return false; // un salvataggio più recente è già partito
      if (res.status === 'saved') {
        setSavedAt(res.savedAt);
        setError(null);
        if (!timer.current) setUnsaved(false); // nessuna modifica in attesa dopo questa
        return true;
      }
      if (res.status === 'stale' || res.status === 'discarded') {
        // il DB ha tenuto una versione più recente (o lo scarto): non è «salvata» questa
        setSavedAt(null);
        setError(WORK_DRAFT_SUPERSEDED);
        return false;
      }
      setError(res.status === 'error' ? res.error : null);
      return false;
    },
    [kind, serverBlocked],
  );

  const resume = useCallback(() => {
    const d = pending;
    if (d?.requestKey) setRequestKey(d.requestKey);
    setPending(null);
    setDecided(true);
    if (d) {
      consumed.current = true;
      baseline.current = JSON.stringify(d.data);
      if (pendingFrom === 'device') {
        // La copia del dispositivo resta finché il server non conferma.
        setSavedAt(null);
        setSaving(true);
        usingLegacy.current = true;
        void push(d.data, d.openRow, d.requestKey ?? requestKey).then((ok) => {
          setSaving(false);
          if (ok) {
            removeLegacy();
            usingLegacy.current = false;
          }
        });
      } else {
        setSavedAt(d.savedAt);
      }
    }
    setPendingFrom(null);
    return d;
  }, [pending, pendingFrom, push, removeLegacy, requestKey]);

  const discard = useCallback(async (): Promise<boolean> => {
    if (pendingFrom === 'server') {
      if (serverBlocked) return false;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      seq.current++;
      // P3 round 2: si nasconde solo dopo la conferma del server; la v1 del dispositivo
      // (non proposta: il server ha la precedenza) non si tocca.
      const ok = await discardWorkDraftRemote(kind, writerId.current, ++order.current);
      if (!ok) {
        setDiscardFailed(true); // il banner resta e lo dice (DraftResumeBanner), anche se lo scarto parte da un altro gesto
        return false;
      }
      setDiscardFailed(false);
    } else if (pendingFrom === 'device') {
      removeLegacy(); // è la copia proposta e scartata
    }
    setPending(null);
    setPendingFrom(null);
    setDecided(true);
    setSavedAt(null);
    // il form tenuto durante la scelta ora si salva (effetto qui sotto, con `decided` aggiornato)
    flushAfterDiscard.current = true;
    return true;
  }, [kind, pendingFrom, removeLegacy, serverBlocked]);

  const save = useCallback(
    (data: T, openRow: string | null = null) => {
      if (serverBlocked) {
        // non si salva (sostituirebbe la bozza non letta): si tiene solo conto se c'è lavoro da perdere.
        // Con `isMeaningful` (piano, import) conta il contenuto, non il primo stato visto: l'import chiama
        // save() solo dalla revisione, e quella prima revisione è già lavoro.
        const j = JSON.stringify(data);
        if (blockedBaseline.current === null) blockedBaseline.current = j;
        setUnsaved(isMeaningful ? isMeaningful(data) : j !== blockedBaseline.current);
        return;
      }
      latest.current = { data, openRow };
      const json = JSON.stringify(data);
      const step = draftSaveDecision(baseline.current, json, { decided, saveInitial, savedAt });
      baseline.current = step.baseline;
      if (!step.save) return;
      if (timer.current) clearTimeout(timer.current);
      setUnsaved(true);
      timer.current = setTimeout(() => {
        timer.current = null;
        if (isMeaningful && !isMeaningful(data)) {
          seq.current++;
          void discardWorkDraftRemote(kind, writerId.current, ++order.current);
          setSavedAt(null);
          setUnsaved(false); // niente di significativo da perdere
          return;
        }
        void push(data, openRow, requestKey);
      }, 800);
    },
    [decided, isMeaningful, kind, push, requestKey, saveInitial, savedAt, serverBlocked],
  );

  useEffect(() => {
    if (!decided || !flushAfterDiscard.current) return;
    flushAfterDiscard.current = false;
    const l = latest.current;
    if (l) save(l.data, l.openRow);
  }, [decided, save]);

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setUnsaved(false); // registrato: niente più da perdere
    blockedBaseline.current = null;
    seq.current++;
    const legacyInUse = usingLegacy.current;
    usingLegacy.current = false;
    const used = consumed.current;
    consumed.current = false;
    // round 3: una bozza del server mai ripresa né scritta da questo form è indipendente e resta.
    // Fase A: «scritta» comprende il POST ancora in volo; la sequenza dello scarto supera ogni
    // POST del form, quindi 084 (già arrivato) e lapide 081 (arriva dopo) chiudono comunque.
    if (!serverBlocked && used) {
      void discardWorkDraftRemote(kind, writerId.current, ++order.current).then((ok) => {
        if (!ok) setError(WORK_DRAFT_CLOSE_FAILED);
        else if (legacyInUse) removeLegacy(); // la v1 era la base di questo lavoro, ora registrato
      });
    }
    setSavedAt(null);
    setPending(null);
    setPendingFrom(null);
    baseline.current = null;
    setRequestKey(newRequestKey());
  }, [kind, removeLegacy, serverBlocked]);

  // Residuo 1: uscire o ricaricare con testo non confermato fa chiedere conferma al browser (non più in silenzio).
  // Registrato solo finché serve: a form salvato, registrato o smontato non c'è nessuna domanda.
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [unsaved]);

  const pendingOrigin: DraftOrigin | null = pendingFrom === 'server' ? 'mine' : pendingFrom === 'device' ? 'legacy' : null;
  const ready = decided || pending !== null;
  const unavailablePending = serverBlocked && !withoutDraft;
  const locked = !ready || pending !== null || unavailablePending;
  const continueWithoutDraft = useCallback(() => setWithoutDraft(true), []);
  return {
    pending, pendingFrom, pendingOrigin, savedAt, available: error === null, error, saving, discardFailed, ready,
    locked, unavailablePending, continueWithoutDraft, requestKey, resume, discard, save, clear,
  };
}
