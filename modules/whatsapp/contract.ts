// =============================================================================
// modules/whatsapp/contract.ts — contratto di un'azione del registro WhatsApp.
//
// Ogni operazione che il canale può eseguire è una voce esplicita:
//   id stabile · schema dell'input · ruoli ammessi · effetti dichiarati ·
//   servizio di dominio che la esegue.
// Il contenuto di un messaggio non sceglie funzioni, tabelle, query o endpoint:
// può solo produrre un `Draft` il cui `actionId` deve esistere qui e il cui
// payload deve passare lo schema.
//
// Scritture in due tempi:
//   preview(payload) → legge lo stato CORRENTE del gestionale e restituisce
//     `resolved` (gli stessi valori che andranno al servizio), le righe del
//     riepilogo costruite da quei valori e `state` (ciò che, se cambia, rende
//     vecchio il riepilogo);
//   apply(resolved)  → chiama il servizio di dominio e VERIFICA l'esito prima di
//     dichiararlo.
// =============================================================================
import type { Frame } from './frames';
import type { z } from 'zod';
import type { Catalog } from './frames';

export interface SourceMedia {
  eventId: string;
  /** Lettura già eseguita del media (mai una seconda chiamata). */
  text: string;
  issues: { where: string; kind: string; zone?: string | null }[];
  /** Impronta SHA-256 dei byte ricevuti (calcolata all'arrivo): identifica il file senza riscaricarlo. */
  sha256: string | null;
  /** Scarica di nuovo il file originale per archiviarlo (nessuna inferenza). */
  file: () => Promise<File>;
}

export interface ActionContext {
  /** Verifica di una conferma già avviata, impostata solo dal coordinatore. */
  recovering?: 'inspect' | 'retry';
  /** Canale in cui è nata la proposta, anche quando si conferma dal sito. */
  channel?: 'whatsapp' | 'telegram' | 'web';
  today: string;
  now: Date;
  userId: string;
  organizationId: string;
  catalog: Catalog;
  /** Presente solo per le proposte nate da una foto o da un PDF. */
  source: SourceMedia | null;
  /** Chiave stabile della proposta: i servizi idempotenti la usano come requestKey. */
  requestKey: string;
}

export function channelLabel(ctx: ActionContext) {
  switch (ctx.channel) {
    case 'telegram': return 'Telegram';
    case 'whatsapp': return 'WhatsApp';
    case 'web': return 'BakeryOS';
    default: return 'chat';
  }
}

export interface ChooseOption {
  label: string;
  payload: Record<string, unknown>;
  /** Solo se la scelta porta a un'ALTRA azione del registro. */
  actionId?: string;
}

/**
 * Campo del payload ancora aperto: la risposta completa SOLO quello. `arrival_amount` è la quantità arrivata su un
 * ordine (`receipts.record`): la chiede il quadro dell'arrivo («Quanto è arrivato?»), e la risposta rifà il quadro.
 */
export type OpenField = 'production_doses' | 'supplier' | 'date' | 'number' | 'lot' | 'line_quantity' | 'arrival_amount'
  /** 100 — pratica del DDT: la risposta va a `practiceAnswer` (handlers/practice), sulla riga `index` (posizione sul foglio). */
  | 'practice_supplier' | 'practice_pack' | 'practice_remember' | 'practice_lots' | 'practice_expiry' | 'practice_quantity' | 'practice_link' | 'practice_links'
  | 'practice_pack_unit' | 'practice_intake' | 'practice_remaining';

/**
 * Simulazione del piano di un giorno (`production.plan_check`): il riepilogo è la risposta stessa, con pulsanti
 * suoi («Modifica quantità», «Vedi il calcolo», «Apri nell'app»; «Salva piano» quando basta).
 */
export interface SimulationView {
  verdict: 'covered' | 'short' | 'unknown';
  /** Testo di «Vedi il calcolo», già pronto: nessuna seconda lettura per mostrarlo. */
  calc: string[];
  /** «Modifica quantità»: la domanda e le risposte pronte (≤ 20 caratteri, una per riga suggerita). */
  fixPrompt: string;
  fixOptions: { label: string; value: string }[];
  /** «Usa 2 crostate»: applica subito il suggerimento (la prima risposta pronta) e ricalcola; il salvataggio resta
   *  un tocco a parte. Assente se non c'è un suggerimento o se il testo supera i 20 caratteri di WhatsApp. */
  fitLabel?: string | null;
}

/** Contenuto per la chat. La proposta completa resta in lines, i dati da applicare in resolved. */
export interface DdtCard {
  overview: string[];
  items: string[];
  prices: string[];
  priceNotice?: string;
}

export type PreviewResult<R> =
  | { kind: 'ready'; title: string; lines: string[]; confirmLabel: string; resolved: R; state: unknown; sim?: SimulationView; ddt?: DdtCard }
  | { kind: 'blocked'; message: string }
  | { kind: 'choose'; question: string; options: ChooseOption[] }
  | {
      kind: 'ask'; question: string; field: OpenField; index?: number; options?: { label: string; value: string }[];
      /** La domanda riguarda QUESTO ordine (arrivo oltre il residuo): ordine, fornitore e prodotto si fissano nel quadro. */
      /** La risposta completa le dosi senza perdere la resa né le altre ricette. */
      production?: { recipeId: string; obtained: number };
      pin?: { orderId: string; supplierId: string; ingredientProductId: string };
    }
  | { kind: 'done'; message: string }
  /** Il lavoro è già un'altra operazione (pratica del DDT già aperta, 100): si dice perché e si passa alla sua anteprima. */
  | { kind: 'continue'; preface: string; next: { actionId: string; payload: Record<string, unknown> } };

export interface Receipt {
  ddt?: DdtCard;
  /** Esito verificato, già in forma di messaggio. */
  lines: string[];
  /**
   * Facoltativo: una CONSULTAZIONE del registro da mostrare subito dopo la ricevuta, con i suoi pulsanti
   * (dopo «Collega» i ritiri ricalcolati con «Simula 1 dose in più»): il resto del lavoro non si riscrive.
   * Solo letture; non si ripete quando la ricevuta si rimostra («Già fatto»).
   */
  next?: { actionId: string; payload: Record<string, unknown> };
}

export type ChannelRole = 'owner' | 'baker' | 'viewer';
/** Consultazioni: chiunque faccia parte dell'organizzazione. */
export const READERS: readonly ChannelRole[] = ['owner', 'baker', 'viewer'];
/** Scritture operative: chi può scrivere anche dal sito (owner e baker). Il viewer resta in sola lettura. */
export const WRITERS: readonly ChannelRole[] = ['owner', 'baker'];

export type Domain = 'produzione' | 'ordini' | 'ricevimenti' | 'documenti' | 'magazzino' | 'ricette' | 'banco' | 'prenotazioni' | 'riepiloghi';

interface ActionBase<P> {
  id: string;
  domain: Domain;
  /**
   * Ruoli dell'organizzazione ammessi dal canale (ADR 015): ogni mittente agisce con il PROPRIO ruolo.
   * Non allarga mai i permessi: il servizio di dominio e il database li ricontrollano comunque.
   */
  roles: readonly ChannelRole[];
  /** Effetti dichiarati, in italiano: finiscono nella mappa delle operazioni. */
  effects: string;
  /** Servizio di dominio che esegue davvero l'operazione. */
  service: string;
  schema: z.ZodType<P>;
}

/**
 * Una consultazione che propone il passo successivo («Simula 1 dose in più»): la risposta resta una lettura,
 * i pulsanti portano ad ALTRE azioni del registro (`actionId` obbligatorio), ognuna con la sua anteprima e la
 * sua conferma. Nessuna scrittura parte dalla consultazione stessa.
 */
export interface ReadAnswer {
  lines: string[];
  offers: (ChooseOption & { actionId: string })[];
  /**
   * Facoltativo: alla consultazione manca un dato che solo la persona conosce («quanto dura la lievitazione?»).
   * Le righe sono la domanda; la risposta breve completa `frame` (interpret.answerPending) e rifà la STESSA
   * consultazione. Il dato detto vale solo per quella: salvarlo è un'altra azione, con la sua conferma.
   */
  ask?: { field: string; frame: Frame };
}

export interface ReadAction<P> extends ActionBase<P> {
  kind: 'read';
  answer(payload: P, ctx: ActionContext, role?: string): Promise<string[] | ReadAnswer>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface WriteAction<P, R = any> extends ActionBase<P> {
  kind: 'write';
  /**
   * true solo se il servizio di dominio riconosce `ctx.requestKey` (o se l'operazione è idempotente per
   * natura, provata da un collaudo): ripetere `apply` con gli stessi valori restituisce lo stesso esito
   * senza un secondo effetto. Solo queste azioni vengono riprese da sole dopo un'interruzione fra
   * scrittura e ricevuta; le altre dichiarano l'esito incerto. Se l'azione usa più servizi,
   * il predicato distingue la scrittura ripetibile dai valori effettivamente inviati.
   */
  idempotent?: boolean | ((resolved: R) => boolean);
  preview(payload: P, ctx: ActionContext): Promise<PreviewResult<R>>;
  apply(resolved: R, ctx: ActionContext): Promise<Receipt>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Action = ReadAction<any> | WriteAction<any, any>;

export const blocked = (message: string) => ({ kind: 'blocked' as const, message });
