// Firma compatta di un esito dell'interprete, per confrontare l'inventario chat ↔ sito
// (reports/agent-chat/inventory.json) con ciò che l'interprete fa davvero.
//   read:<azione>        consultazione del registro (nessuna proposta)
//   propose:<azione>     proposta completa: anteprima e pulsante di conferma
//   complete:<quadro>    proposta a cui manca un dato: la chat lo chiede
//   choice               due letture plausibili: si sceglie con un pulsante
//   reported:<azione>    comando riportato («c'è scritto annulla…»): si chiede se farlo o se è un racconto
//   question:<azione>    consultazione a cui manca un dato (testo, nessuna proposta)
//   guide:<voce>         risposta della tabella guide.ts (solo dal sito / dato non registrato)
//   forbidden:<regola>   rifiuto con la ragione
//   ignored:<motivo>     frase che non è un'operazione (ipotesi, racconto, dipendente da un rifiuto…)
//   courtesy             risposta a un saluto o a un grazie
//   explain              spiegazione già formulata (perché non si fa, che cosa si può fare)
//   help                 l'aiuto generico: la richiesta non è stata capita
import { GUIDE } from '../guide';
import type { Outcome } from '../interpret';

export function signature(o: Outcome): string {
  switch (o.type) {
    case 'read': return `read:${o.draft.actionId}`;
    case 'write': return `propose:${o.draft.actionId}`;
    case 'ask': return `complete:${o.pending.frame.kind}`;
    case 'choice': return 'choice';
    case 'reported': return `reported:${o.command.draft.actionId}`;
    case 'forbidden': return `forbidden:${o.rule}`;
    case 'ignored': return `ignored:${o.reason}`;
    case 'unknown': {
      if (o.courtesy) return 'courtesy';
      if (o.topic) return `question:${o.topic.actionId}`;
      if (!o.explained) return 'help';
      const entry = GUIDE.find((g) => g.reply === o.said);
      return entry ? `guide:${entry.id}` : 'explain';
    }
  }
}
