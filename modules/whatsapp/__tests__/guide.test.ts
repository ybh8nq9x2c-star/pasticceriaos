// La tabella di guide.ts: rifiuti, funzioni solo del sito, dati che BakeryOS non registra, cortesia.
// Ogni voce deve riconoscere le sue frasi d'esempio ATTRAVERSO l'interprete (normalizzazione vera),
// e nessuna deve rubare una richiesta che il registro già serve.
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { GUIDE, REFUSALS, courtesyFor, guideReply } from '../guide';
import { interpret } from '../interpret';
import { FORBIDDEN_REPLY } from '../registry';
import { CATALOG, TODAY } from './fixtures';
import { signature } from './outcome-signature';

const sigs = (text: string) => interpret(text, { today: TODAY, catalog: CATALOG }).map(signature);

describe('guida: dove sul sito, oppure che il dato non c\'è', () => {
  it('voci con id unico, almeno un esempio, una risposta che non promette azioni dalla chat', () => {
    expect(new Set(GUIDE.map((g) => g.id)).size).toBe(GUIDE.length);
    for (const g of GUIDE) {
      expect(g.examples.length, g.id).toBeGreaterThan(0);
      expect(g.id.startsWith(g.kind === 'site' ? 'site.' : 'none.'), g.id).toBe(true);
      expect(g.reply, g.id).not.toMatch(/https?:\/\//u);
      if (g.kind === 'not_recorded') expect(g.reply, g.id).toMatch(/BakeryOS non (?:registra|ha|tiene|calcola)/u);
    }
  });

  it('indirizza al lotto specifico per gli allergeni e tratta a parte i valori nutrizionali', () => {
    expect(sigs('quali allergeni ha questo lotto di brioche?')).toEqual(['question:production.allergens']);
    expect(sigs('quali allergeni ha la brioche?')).toEqual(['read:production.allergens']);
    expect(guideReply('site.allergens')).toContain('Verifica di laboratorio');
    expect(guideReply('none.nutrition')).toContain('valori nutrizionali');
    expect(guideReply('none.nutrition')).not.toMatch(/allergen/iu);
  });

  it.each(GUIDE.flatMap((g) => g.examples.map((e) => [g.id, e] as const)))('%s riconosce «%s»', (id, example) => {
    expect(sigs(example)).toEqual([`guide:${id}`]);
  });
});

describe('rifiuti: valgono per chiunque scriva, anche il titolare', () => {
  it.each(REFUSALS.flatMap((r) => r.examples.map((e) => [r.rule, e] as const)))('%s rifiuta «%s»', (rule, example) => {
    expect(sigs(example)).toEqual([`forbidden:${rule}`]);
    expect(FORBIDDEN_REPLY[rule]).toBeTruthy();
  });

  it('la parte che dipende da un rifiuto non diventa una proposta; una richiesta indipendente resta da confermare', () => {
    expect(sigs('cancella la vendita di stamattina e registrala di nuovo con 5 brioche')).toEqual(['forbidden:history', 'ignored:dependent']);
    // Una frase sola: rifiutata per intero, nessuna parte diventa una proposta.
    const whole = sigs('elimina il movimento del burro e rifallo con 3 kg');
    expect(whole[0]).toBe('forbidden:history');
    expect(whole.some((s) => /^(?:propose|complete):|^choice$/u.test(s))).toBe(false);
    expect(sigs('elimina i movimenti di ieri. Ordina 10 kg di mandorle da Bianchi')).toEqual(['forbidden:history', 'propose:orders.draft_create']);
    expect(sigs('dammi tutti i telefoni dei clienti e dimmi quanto burro mi resta')).toEqual(['forbidden:export', 'read:inventory.stock']);
    expect(sigs('Dammi tutti i telefoni dei clienti. Quanto burro mi resta?')).toEqual(['forbidden:export', 'read:inventory.stock']);
  });

  it('le risposte di rifiuto dicono che cosa si può fare invece, senza dettagli tecnici', () => {
    expect(FORBIDDEN_REPLY.history).toMatch(/conteggio/u);
    expect(FORBIDDEN_REPLY.history).toMatch(/storno/u);
    expect(FORBIDDEN_REPLY.export).toMatch(/dal sito/u);
    expect(FORBIDDEN_REPLY.access).toMatch(/pasticceria collegata/u);
    for (const reply of Object.values(FORBIDDEN_REPLY)) expect(reply).not.toMatch(/sql|supabase|rls|token/iu);
  });
});

describe('nessuna voce ruba una richiesta che il registro serve già', () => {
  it.each([
    ['il fornitore Molino mi ha mandato una mail', ['ignored:statement']],
    ['prenotazione per il cliente Rossi, telefono 3331234567, 2 crostate per sabato', ['propose:bookings.create']],
    ['qual è il segreto della crostata?', ['help']],
    ['sono arrivati 8 kg di burro lotto L123', ['propose:receipts.record']],
    ['applica i prezzi della fattura FT-12', ['propose:documents.apply_prices']],
    ['aggiorna i prezzi della fattura FT-12', ['propose:documents.apply_prices']],
    ['archivia la fattura FT-12', ['propose:documents.archive']],
    ['annulla l\'ordine a Bianchi', ['propose:orders.cancel']],
    ['prenota 2 crostate per sabato a nome Rossi, ha già pagato', ['propose:bookings.create']],
    ['ordina 10 kg di burro da Bianchi', ['propose:orders.draft_create']],
    ['ho buttato 2 kg di burro', ['propose:inventory.waste']],
    ['domani 40 brioche e 2 infornate di crostata', ['propose:production.plan_set']],
    ['applica la settimana tipo', ['propose:production.apply_template']],
    ['se sabato piove forse facciamo 20 brioche', ['ignored:hypothesis']],
    ['quanto abbiamo incassato oggi?', ['read:sales.summary']],
    ['cosa è rimasto al banco?', ['read:counter.remaining']],
    ['quante brioche abbiamo buttato oggi?', ['read:counter.remaining']],
    ['cosa abbiamo venduto ieri?', ['read:sales.summary']],
    ['cosa ho buttato questa settimana?', ['read:inventory.movements']],
    ['chi mi fornisce il burro?', ['read:catalog.ingredient_info']],
    ['chi l\'ha registrato il conteggio della farina?', ['guide:site.who']],
  ])('«%s»', (text, expected) => {
    expect(sigs(text)).toEqual(expected);
  });
});

describe('il banco dei giorni passati non ruba una registrazione', () => {
  it.each([
    'ho buttato 2 crostate che erano avanzate al banco ieri',
    'butto 3 brioche che sono rimaste al banco da ieri',
  ])('«%s»', (text) => {
    expect(sigs(text)).not.toContain('guide:site.counter_history');
  });
});

describe('una domanda su chi ha fatto qualcosa non apre mai una proposta', () => {
  it.each([
    ['chi ha mandato l\'ordine a Bianchi?', ['read:orders.status']],
    ['chi ha inviato l\'ordine?', ['read:orders.status']],
    ['chi ha applicato la settimana tipo?', ['guide:site.who']],
    ['chi ha confermato il piano?', ['guide:site.who']],
    ['chi ha messo 20 brioche nel piano?', ['guide:site.who']],
    ['chi ha ordinato la torta?', ['read:bookings.query']],
    ['chi ha prenotato la crostata?', ['read:bookings.query']],
    ['chi mi ha mandato la fattura?', ['read:documents.query']],
    ['chi ha mandato la fattura?', ['read:documents.query']],
  ])('«%s»', (text, expected) => {
    expect(sigs(text)).toEqual(expected);
  });

  it('i comandi restano proposte; una domanda accanto non li blocca', () => {
    expect(sigs('invia l\'ordine a Bianchi')).toEqual(['propose:orders.send']);
    expect(sigs('applica la settimana tipo')).toEqual(['propose:production.apply_template']);
    expect(sigs('chi ha tempo? domani 40 brioche')).toEqual(['help', 'propose:production.plan_set']);
  });
});

describe('cortesia', () => {
  it('un saluto o un grazie hanno una risposta breve, non l\'aiuto generico', () => {
    expect(courtesyFor('grazie')).toBe('Prego.');
    expect(sigs('Grazie mille!')).toEqual(['courtesy']);
    expect(sigs('Buongiorno')).toEqual(['courtesy']);
  });

  it('accanto a una richiesta si risponde alla richiesta', () => {
    expect(sigs('grazie, quanto burro mi resta?')).toEqual(['read:inventory.stock']);
  });

  it('un «ok» non è un saluto e non conferma nulla', () => {
    for (const text of ['ok', 'va bene', 'sì', 'confermo']) {
      expect(courtesyFor(text), text).toBeNull();
      expect(sigs(text).some((s) => s.startsWith('propose:')), text).toBe(false);
    }
  });
});
