// Tipi della chat dell'agente nel sito (web.ts): condivisi fra server e componenti client. Nessuna logica.

/** Contesto della pagina da cui si apre l'agente. Il server lo verifica: non è mai un'autorità. */
export type WebAgentContext = { page: 'domani'; day: string } | { page: 'piano'; day: string; planId: string };

export interface WebQuestionRef { id: string; revision: number }

export interface WebQuestion extends WebQuestionRef {
  body: string;
  buttons: WebButton[];
  acceptsText: boolean;
}

export interface WebButton { id: string; title: string }

export interface WebMessage {
  /** Stabile fra una lettura e l'altra: `<evento>:u` (persona) o `<evento>:a<n>` (agente). */
  key: string;
  from: 'me' | 'agent';
  body: string;
  /** Solo per i messaggi della persona: che cosa ha mandato. */
  kind?: 'text' | 'button' | 'image' | 'document' | 'audio';
  /** Chiave dell'invio generata dal browser (solo messaggi della persona): riconosce un invio già arrivato. */
  clientId?: string;
  /** Nome del file allegato, se c'è. */
  attachment?: string | null;
  buttons?: WebButton[];
  /** `pending`: acquisito, risposta in preparazione. `failed`: elaborazione non riuscita, nulla è stato eseguito. */
  state?: 'pending' | 'failed';
  /**
   * Il messaggio a cui risponde si può far ripartire così com'è (stesso testo, stesso file, stessa chiave): errore
   * tecnico nell'elaborazione o nella lettura. Il valore è la chiave dell'invio.
   */
  retry?: string;
  /** Esito definitivo della proposta di cui questa risposta diceva solo «la sto eseguendo». */
  outcome?: WebOutcome;
  at: string;
}

export interface WebOutcome {
  proposalId: string;
  /** `applying`: conferma ancora in corso. `uncertain`: esito non verificabile, da controllare prima di riprovare. */
  status: 'applied' | 'applying' | 'failed' | 'uncertain' | 'closed';
  lines: string[];
  /** La conferma è ferma da troppo: il pannello ne chiede la verifica (mai una seconda scrittura). */
  verify?: boolean;
}

export interface WebThread {
  messages: WebMessage[];
  /** Solo per gli scambi avviati dalla coda. null se nel frattempo è stata risolta o modificata. */
  question?: WebQuestion | null;
  /** C'è almeno un messaggio acquisito senza risposta: il pannello rilegge fra poco. */
  pending: boolean;
  /** Proposte aperte in un'altra chat (Telegram, WhatsApp) o nell'app: si confermano da «Da confermare». */
  elsewhere: number;
  /** Ruolo di adesso: chi consulta non vede il campo degli allegati operativi diversamente, ma lo sa. */
  role: string;
  /** Chiave opaca di persona e pasticceria, derivata dal server: separa ciò che il browser tiene in attesa. */
  viewer: string;
}

/**
 * `viewer`: la chiave della persona che il pannello sta mostrando (quella ricevuta con la conversazione). Non è
 * un'identità: il server la confronta con la sessione di ADESSO e, se in questo browser ha fatto accesso un'altra
 * persona, non acquisisce nulla.
 */
export type WebSend =
  | { kind: 'text'; clientId: string; text: string; replyTo?: WebQuestionRef; context?: WebAgentContext | null; viewer?: string | null }
  | { kind: 'button'; clientId: string; buttonId: string; replyTo?: WebQuestionRef; context?: WebAgentContext | null; viewer?: string | null };

export type WebResult =
  | { ok: true; thread: WebThread }
  /** Il giorno della pagina non è più quello mostrato (è passata la mezzanotte): nulla è stato acquisito. */
  | { ok: false; reason: 'day_changed'; day: string; message: string }
  /** La sessione non è più della persona che il pannello mostrava: nulla è stato acquisito, ripreso o verificato. */
  | { ok: false; reason: 'identity_changed'; message: string }
  | { ok: false; reason: 'error'; message: string };
