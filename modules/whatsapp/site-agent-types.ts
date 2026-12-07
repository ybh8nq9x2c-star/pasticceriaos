// Tipi dell'agente dentro le pagine (site-agent.ts): condivisi fra server e componenti client.

/** Domanda predefinita, legata al record della pagina: nessun testo libero, nessuna chiamata AI. */
export type AgentAsk =
  | { question: 'ritiri.domani' }
  | { question: 'ritiri.oggi' }
  | { question: 'piano.manca'; planId: string }
  | { question: 'ricevimento.ordine'; receiptId: string };

export interface AgentReply {
  lines: string[];
  /** Azioni dell'app: collegamenti a pagine esistenti; la scrittura resta lì, con la sua conferma. */
  actions: { label: string; href: string }[];
}
