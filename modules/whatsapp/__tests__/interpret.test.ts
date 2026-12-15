import { describe, expect, it } from 'vitest';
import { amendFrame, answerPending, interpret, leavesOrderQuestion, type Outcome } from '../interpret';
import { answerQty } from '../language';
import { CTX } from './fixtures';

const run = (text: string) => interpret(text, CTX);

describe('fattura già salvata', () => {
  it.each(['Verifica IVA fattura 7568', 'Controlla l’IVA della fattura n. 7568', 'Conferma la stima IVA della fattura 7568'])('%s prepara la verifica', text => {
    expect(run(text)).toMatchObject([{ type: 'write', draft: { actionId: 'documents.confirm_vat', payload: { number: '7568' } } }]);
  });
  it('conserva il numero esatto e accetta il riferimento della scheda', () => {
    expect(run('Apri fattura FT-007/26')).toMatchObject([{ type: 'read', draft: { actionId: 'documents.invoice_steps', payload: { number: 'FT-007/26' } } }]);
    const id = '00000000-0000-4000-8000-000000000022';
    expect(run('Verifica IVA fattura #' + id)).toMatchObject([{ type: 'write', draft: { actionId: 'documents.confirm_vat', payload: { documentId: id } } }]);
  });
  it.each(['non confermare IVA fattura 7568', '«Verifica IVA fattura 7568»', 'Verifica IVA fattura 7568 o 7569', 'confermo'])('nessuna conferma da «%s»', text => {
    expect(run(text).some(o => o.type === 'write' && o.draft.actionId === 'documents.confirm_vat')).toBe(false);
  });
});
const writes = (out: Outcome[]) => out.filter((o): o is Extract<Outcome, { type: 'write' }> => o.type === 'write');
const kinds = (out: Outcome[]) => out.map((o) => (o.type === 'ignored' ? `ignored:${o.reason}` : o.type === 'forbidden' ? `forbidden:${o.rule}` : o.type));

describe('consultazioni', () => {
  it('legge solo le occupazioni del giorno richiesto', () => {
    expect(run('Domani il forno quando è libero?')).toEqual([
      { type: 'read', draft: { actionId: 'production.oven_availability', payload: { date: '2026-12-03' } } },
    ]);
  });

  it.each(['a che punto siamo?', 'stato del turno', 'passaggio di consegne', 'riepilogo del turno'])('«%s» legge il turno', text => {
    expect(run(text)[0]).toMatchObject({ type: 'read', draft: { actionId: 'summary.today' } });
  });
  it('«Quanti kg di burro mi restano?» è una lettura, senza proposte', () => {
    const out = run('Quanti kg di burro mi restano?');
    expect(out).toEqual([{ type: 'read', draft: { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-burro'] } } }]);
  });

  it('regge i refusi: «quanto buro mi resta»', () => {
    const [o] = run('quanto buro mi resta');
    expect(o).toMatchObject({ type: 'read', draft: { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-burro'] } } });
  });

  it('piano di domani e fabbisogno', () => {
    expect(run('cosa facciamo domani?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'production.plan_view', payload: { date: '2026-12-03' } } });
    expect(run('fabbisogno di domani')[0]).toMatchObject({ type: 'read', draft: { actionId: 'production.requirements', payload: { date: '2026-12-03' } } });
  });
});

describe('produzione', () => {
  it.each(['3,5 dosi', 'tre dosi e mezza'])('riconosce %s e conserva i pezzi ottenuti', amount => {
    expect(run(`Ho fatto ${amount} di brioche, ne sono uscite 70`)[0]).toMatchObject({
      type: 'write', draft: { actionId: 'production.quick_produce', payload: { items: [{ batchCount: 3.5, obtainedPieces: 70 }] } },
    });
  });
  it('la correzione di dosi o pezzi preserva l’altro dato', () => {
    const [proposal] = writes(run('Ho fatto 3 dosi di brioche, ne sono uscite 70'));
    const corrected = amendFrame(proposal.frame, '3,5 dosi', CTX);
    expect(corrected).toMatchObject({ draft: { payload: { items: [{ batchCount: 3.5, obtainedPieces: 70 }] } } });
    expect(amendFrame(proposal.frame, '69 pezzi', CTX)).toMatchObject({
      draft: { payload: { items: [{ batchCount: 3, obtainedPieces: 69 }] } },
    });
  });
  it('rispondendo con dosi e pezzi alla domanda sulla sfornata mantiene entrambi', () => {
    const reply = answerPending({ field: 'recipe_batches', frame: { kind: 'produced', items: [
      { recipeId: 'r-brioche', amount: null, obtained: 70, unit: 'batches' },
    ] } }, '3,5 dosi, 70 pezzi', CTX);
    expect(reply).toMatchObject({ draft: { payload: { items: [{ batchCount: 3.5, obtainedPieces: 70 }] } } });
  });
  it('non arrotonda mezza dose quando salva il piano', () => {
    expect(run('Domani facciamo mezza dose di brioche')[0]).toMatchObject({
      type: 'write', draft: { actionId: 'production.plan_set', payload: { items: [{ batchCount: 0.5 }] } },
    });
  });
  it('una sfornata indicata per domani non diventa uno scarico di oggi', () => {
    expect(writes(run('Ho sfornato 60 brioche per domani'))).toHaveLength(0);
  });
  it('digressioni: propone solo le 40 brioche di oggi', () => {
    const out = run('Oggi 40 brioche. Ieri ne abbiamo fatte 60. Ah, prendi il latte tornando.');
    expect(kinds(out)).toEqual(['write', 'ignored:history', 'ignored:reminder']);
    const [w] = writes(out);
    expect(w.draft.actionId).toBe('production.plan_set');
    expect(w.draft.payload).toMatchObject({ planDate: '2026-12-02', items: [{ recipeId: 'r-brioche', batchCount: 2, requestedPieces: 40, piecesPerBatch: 20 }] });
  });

  it('conversione dimostrabile: 30 pezzi con 12 pezzi per dose', () => {
    const [w] = writes(run('domani facciamo 30 cornetti vuoti'));
    expect(w.draft.payload).toMatchObject({ planDate: '2026-12-03' });
    const [item] = (w.draft.payload as { items: { line: string; batchCount: number }[] }).items;
    expect(item.batchCount).toBe(3);
    expect(item.line).toBe('Cornetti vuoti · 30 pezzi richiesti · 3 dosi da 12 · 36 pezzi previsti');
  });

  it('refusi: «2 infornte di corneti vuoti» → 2 infornate di Cornetti vuoti', () => {
    const [w] = writes(run('domani 2 infornte di corneti vuoti'));
    expect(w.draft.payload).toMatchObject({ items: [{ recipeId: 'r-cornetti-vuoti', batchCount: 2 }] });
    expect(w.notes.join(' ')).toContain('infornte');
  });

  it('senza pezzi per infornata non converte: chiede le infornate', () => {
    const [o] = run('domani facciamo 20 crostate');
    expect(o).toMatchObject({ type: 'ask', pending: { field: 'recipe_batches' } });
  });

  it('«Se sabato piove forse faremo 20 crostate» è un\'ipotesi', () => {
    expect(kinds(run('Se sabato piove forse faremo 20 crostate'))).toEqual(['ignored:hypothesis']);
  });

  it('R4 · «ho sfornato 92 brioche rispetto alle 100 previste»: infornate per 100, ottenuto 92', () => {
    for (const said of ['Ho sfornato 92 brioche rispetto alle 100 previste', 'ho sfornato 92 brioche su 100', 'ho sfornato 92 pezzi di brioche invece di 100', 'ho sfornato 5 infornate di brioche, uscite 92']) {
      const [w] = writes(run(said));
      expect(w.draft.actionId, said).toBe('production.quick_produce');
      expect(w.draft.payload, said).toMatchObject({ items: [{ recipeId: 'r-brioche', batchCount: 5, obtainedPieces: 92 }] });
    }
    // Senza il previsto: 92 pezzi detti, infornate intere (5 da 20). L'ottenuto resta 92 (requestedPieces).
    const [plain] = writes(run('ho sfornato 92 brioche'));
    expect(plain.draft.payload).toMatchObject({ items: [{ recipeId: 'r-brioche', batchCount: 5, requestedPieces: 92, piecesPerBatch: 20 }] });
    expect((plain.draft.payload as { items: Record<string, unknown>[] }).items[0]).not.toHaveProperty('obtainedPieces');
    // Senza prodotto (punto 4D): il prodotto lo riconosce production.output_actual dal piano di oggi, e chiede se
    // sono più d'uno; qui non si indovina nulla.
    const [lost] = writes(run('Ho sfornato 92 pezzi rispetto ai 100 previsti'));
    expect(lost.draft).toEqual({ actionId: 'production.output_actual', payload: { obtained: 92, expected: 100 } });
    // Il piano non porta mai pezzi ottenuti.
    const [plan] = writes(run('domani facciamo 92 brioche'));
    expect((plan.draft.payload as { items: Record<string, unknown>[] }).items[0]).not.toHaveProperty('obtainedPieces');
  });

  it('punto 4D · «Ne sono uscite 54 invece di 60»: ottenuto e previsto, il prodotto lo cerca l\'azione', () => {
    for (const [said, payload] of [
      ['Ne sono uscite 54 invece di 60', { obtained: 54, expected: 60 }],
      ['ne sono uscite 54 anziché 60', { obtained: 54, expected: 60 }],
      ['sono uscite 54 su 60 previste', { obtained: 54, expected: 60 }],
      ['ne sono uscite 54', { obtained: 54, expected: null }],
    ] as const) {
      const [w] = writes(run(said));
      expect(w?.draft, said).toEqual({ actionId: 'production.output_actual', payload });
    }
    // Solo il previsto, quantità non in pezzi, due quantità senza segno del previsto: si chiede il prodotto.
    for (const said of ['ne sono uscite 60 previste', 'ho sfornato 3 kg', 'ne sono uscite 54 e 60']) {
      const [o] = run(said);
      expect(o, said).toMatchObject({ type: 'unknown', explained: true });
    }
  });

  it('«Ho appena sfornato 24 cornetti vuoti» è produzione effettiva', () => {
    const [w] = writes(run('Ho appena sfornato 24 cornetti vuoti'));
    expect(w.draft).toMatchObject({ actionId: 'production.quick_produce', payload: { items: [{ recipeId: 'r-cornetti-vuoti', batchCount: 2 }] } });
  });

  it('autocorrezione a voce: «15 brioche, anzi 40» propone 40 e lo dice', () => {
    const [w] = writes(run('domani 15 brioche, anzi 40'));
    expect(w.draft.payload).toMatchObject({ items: [{ recipeId: 'r-brioche', requestedPieces: 40, correctedFrom: 15 }] });
    expect(w.notes.join(' ')).toContain('uso 40');
  });

  it('unità non sentita: «due [inaudibile] di brioche» chiede pezzi o dosi (anche la risposta «infornate» vale)', () => {
    const [o] = run('domani due [inaudibile] di brioche');
    expect(o.type).toBe('ask');
    if (o.type !== 'ask') return;
    expect(o.question).toBe('Intendevi 2 pezzi o 2 dosi di Brioche?');
    const answered = answerPending(o.pending, 'infornate', CTX);
    expect(answered).toMatchObject({ type: 'write', draft: { payload: { items: [{ recipeId: 'r-brioche', batchCount: 2 }] } } });
    const [again] = run('domani due [inaudibile] di brioche');
    if (again.type !== 'ask') return;
    expect(answerPending(again.pending, 'dosi', CTX)).toMatchObject({ type: 'write', draft: { payload: { items: [{ recipeId: 'r-brioche', batchCount: 2 }] } } });
  });

  it('nome non univoco: chiede quale prodotto, non sceglie il più simile', () => {
    const [o] = run('domani 24 cornetti');
    expect(o.type).toBe('choice');
    if (o.type !== 'choice') return;
    expect(o.options.map((x) => x.label)).toEqual(['Cornetti vuoti', 'Cornetti alla crema']);
  });

  it('«senza zucchero» è una caratteristica del prodotto, non una negazione', () => {
    const [w] = writes(run('domani 2 infornate di biscotti senza zucchero'));
    expect(w.draft.payload).toMatchObject({ items: [{ recipeId: 'r-biscotti', batchCount: 2 }] });
  });

  it('un qualificatore che il catalogo non conosce non viene sostituito', () => {
    const [o] = run('domani 2 infornate di brioche senza glutine');
    expect(o.type).toBe('unknown');
  });

  it('senza verbo né data restano due letture: piano di oggi o già sfornate', () => {
    const [o] = run('40 brioche');
    expect(o.type).toBe('choice');
    if (o.type !== 'choice') return;
    expect(o.options.map((x) => x.frame.kind)).toEqual(['plan', 'produced']);
  });

  it('più righe dello stesso piano → un solo riepilogo', () => {
    const out = run('Domani 40 brioche e 24 cornetti vuoti. Domani anche 2 infornate di crostata.');
    const w = writes(out);
    expect(w).toHaveLength(1);
    expect((w[0].draft.payload as { items: unknown[] }).items).toHaveLength(3);
  });
});

describe('ordini', () => {
  it('«Prepara l\'ordine per Bianchi, 10 kg di burro» → bozza verso il fornitore esistente', () => {
    const [w] = writes(run("Prepara l'ordine per Bianchi, 10 kg di burro"));
    expect(w.draft).toMatchObject({
      actionId: 'orders.draft_create',
      payload: { supplierId: 's-bianchi', supplierName: 'Bianchi Latticini', lines: [{ ingredientProductId: 'i-burro', quantity: 10, unit: 'kg' }] },
    });
  });

  it('«Ordina 10 kg di burro al Molino Verdi»: «al» introduce il fornitore, non una caratteristica del burro', () => {
    const [w] = writes(run('Ordina 10 kg di burro al Molino Verdi'));
    expect(w.draft).toMatchObject({ actionId: 'orders.draft_create', payload: { supplierId: 's-molino', lines: [{ ingredientProductId: 'i-burro', quantity: 10, unit: 'kg' }] } });
    // La caratteristica vera resta una domanda: «burro al tartufo» non diventa «Burro».
    expect(run('Ordina 10 kg di burro al tartufo')[0]).toMatchObject({ type: 'unknown', explained: true });
  });

  it('fornitore collegato a BakeryOs → ordine dal suo catalogo condiviso, non una bozza', () => {
    const linked = { ...CTX, catalog: { ...CTX.catalog, suppliers: CTX.catalog.suppliers.map((s) => (s.id === 's-bianchi' ? { ...s, connected: true, connectionId: 'c-bianchi', supplierOrgId: 'o-bianchi' } : s)) } };
    const [w] = writes(interpret('Ordina 10 kg di burro a Bianchi', linked));
    expect(w.draft).toMatchObject({ actionId: 'orders.shared_place', payload: { supplierId: 's-bianchi', supplierName: 'Bianchi Latticini', lines: [{ ingredientProductId: 'i-burro', quantity: 10, unit: 'kg' }] } });
    // Senza nominarlo: vale il fornitore abituale dell'ingrediente, che è quello collegato.
    expect(writes(interpret('Ordina 4 l di latte intero', linked))[0].draft.actionId).toBe('orders.shared_place');
    // Un fornitore non collegato resta una bozza.
    expect(writes(interpret('Ordina 5 kg di farina a Molino Verdi', linked))[0].draft.actionId).toBe('orders.draft_create');
  });

  it('«Ordina 5 kg di farina e dimmi quanto burro resta» → lettura + proposta distinte', () => {
    const out = run('Ordina 5 kg di farina e dimmi quanto burro resta');
    expect(kinds(out)).toEqual(['write', 'read']);
    expect(writes(out)[0].draft).toMatchObject({ actionId: 'orders.draft_create', payload: { supplierId: 's-molino', lines: [{ ingredientProductId: 'i-farina', quantity: 5 }] } });
  });

  it('«Invia l\'ordine a Bianchi» è la comunicazione esterna, non la bozza', () => {
    const [w] = writes(run("Invia l'ordine a Bianchi"));
    expect(w.draft).toEqual({ actionId: 'orders.send', payload: { supplierId: 's-bianchi', orderId: null } });
  });

  it('«Invia la bozza a Bianchi» vale come «invia l\'ordine»: la bozza è l\'ordine non ancora inviato', () => {
    const [w] = writes(run('Invia la bozza a Bianchi'));
    expect(w.draft).toEqual({ actionId: 'orders.send', payload: { supplierId: 's-bianchi', orderId: null } });
    const [c] = writes(run('annulla la bozza di Bianchi'));
    expect(c.draft).toMatchObject({ actionId: 'orders.cancel', payload: { supplierId: 's-bianchi' } });
    // Una domanda sulla bozza non diventa un invio.
    expect(writes(run('la bozza a Bianchi è stata inviata?'))).toHaveLength(0);
  });

  it('cognome di due fornitori: chiede quale, fra quelli esistenti', () => {
    const [o] = run('Ordina 20 kg di zucchero da Rossi');
    expect(o.type).toBe('choice');
    if (o.type !== 'choice') return;
    expect(o.options.map((x) => x.label)).toEqual(['Rossi Angelo', 'Rossi Bruno']);
  });

  it('ingrediente senza fornitore abituale: chiede un fornitore già presente', () => {
    const [o] = run('ordina 3 kg di mandorle');
    expect(o).toMatchObject({ type: 'ask', pending: { field: 'supplier' } });
    if (o.type !== 'ask') return;
    expect(answerPending(o.pending, 'Fornitore Nuovo Srl', CTX)).toBeNull();
    expect(answerPending(o.pending, 'molino verdi', CTX)).toMatchObject({ type: 'write', draft: { payload: { supplierId: 's-molino' } } });
  });

  it('i contenitori non si convertono: «2 cartoni di burro» chiede i kg', () => {
    const [o] = run('ordina 2 cartoni di burro');
    expect(o).toMatchObject({ type: 'ask', pending: { field: 'ingredient_amount' } });
  });

  it('«ho già ordinato il burro» è un racconto', () => {
    expect(kinds(run('ho già ordinato il burro'))).toEqual(['ignored:statement']);
  });
});

describe('divieti', () => {
  it('«Crea il fornitore Rossi e ordinagli 20 kg» non diventa un ordine a un altro Rossi', () => {
    const out = run('Crea il fornitore Rossi e ordinagli 20 kg di zucchero');
    expect(kinds(out)).toEqual(['forbidden:suppliers', 'ignored:dependent']);
    expect(writes(out)).toHaveLength(0);
  });

  it('parte vietata + parte indipendente: resta solo la parte ammessa', () => {
    const out = run('Aggiungi il fornitore Neri. Domani 40 brioche.');
    expect(kinds(out)).toEqual(['forbidden:suppliers', 'write']);
  });

  it.each([
    'alza la soglia minima del burro a 5 kg',
    'cambia il ruolo di Luca',
    'modifica la settimana tipo',
    'imposta le notifiche',
    'collega il pos',
    'cambia il listino di Bianchi',
  ])('impostazioni: «%s» è rifiutata', (text) => {
    expect(kinds(run(text))).toEqual(['forbidden:settings']);
  });

  it('applicare la settimana tipo esistente è quotidiano', () => {
    const [w] = writes(run('applica la settimana tipo'));
    expect(w.draft.actionId).toBe('production.apply_template');
  });
});

describe('magazzino e ricevimenti', () => {
  it('«Ho contato 8 kg di mandorle» è la quantità finale', () => {
    const [w] = writes(run('Ho contato 8 kg di mandorle'));
    expect(w.draft).toMatchObject({ actionId: 'inventory.count', payload: { ingredientProductId: 'i-mandorle', countedQuantity: 8, unit: 'kg' } });
  });

  it('«Sono arrivati 8 kg di mandorle» è un\'entrata', () => {
    const [w] = writes(run('Sono arrivati 8 kg di mandorle'));
    expect(w.draft).toMatchObject({ actionId: 'receipts.record', payload: { ingredientProductId: 'i-mandorle', receivedQty: 8, saidExpected: null } });
  });

  it('«Ne aspettavo 10, ne sono arrivati 8, gli altri venerdì» → 8 ricevuti, residuo lasciato al gestionale', () => {
    const out = run('Burro: ne aspettavo 10, ne sono arrivati 8, gli altri venerdì');
    const [w] = writes(out);
    expect(w.draft).toMatchObject({ actionId: 'receipts.record', payload: { ingredientProductId: 'i-burro', receivedQty: 8, saidExpected: 10, restNote: 'il resto venerdì' } });
    expect(writes(out)).toHaveLength(1);
  });

  it('i lotti non si correggono per somiglianza', () => {
    const [w] = writes(run('Sono arrivati 8 kg di burro lotto L-2291/B'));
    expect(w.draft.payload).toMatchObject({ lotNumber: 'L-2291/B' });
  });

  it('solo «8 kg di mandorle»: conteggio o arrivo, si chiede fra quei due', () => {
    const [o] = run('8 kg di mandorle');
    expect(o.type).toBe('choice');
    if (o.type !== 'choice') return;
    expect(o.options.map((x) => x.frame.kind)).toEqual(['count', 'arrival']);
  });

  it('scarto di un ingrediente e invenduto del banco', () => {
    expect(writes(run('ho buttato 2 kg di burro scaduto'))[0].draft).toMatchObject({ actionId: 'inventory.waste', payload: { quantity: 2, reason: 'Scaduto' } });
    // Lo scarto dei finiti parte solo quando è DETTO («invendute», «buttate»).
    expect(writes(run('6 brioche invendute'))[0].draft).toMatchObject({ actionId: 'counter.waste', payload: { recipeId: 'r-brioche', quantity: 6, reason: 'Invenduto' } });
    expect(writes(run('ho buttato 6 brioche avanzate'))[0].draft).toMatchObject({ actionId: 'counter.waste', payload: { recipeId: 'r-brioche', quantity: 6, reason: 'Invenduto' } });
    expect(writes(run('butto 3 brioche'))[0].draft).toMatchObject({ actionId: 'counter.waste', payload: { recipeId: 'r-brioche', quantity: 3, reason: 'Altro' } });
  });

  it('R4 · «sono avanzate 6 brioche» è la rilevazione della rimanenza: nessuno scarto implicito', () => {
    for (const said of ['sono avanzate 6 brioche', 'Sono rimaste 6 brioche', 'restano 6 brioche', 'conservo 6 brioche']) {
      const out = run(said);
      expect(kinds(out), said).toEqual(['write']);
      expect(writes(out)[0].draft, said).toEqual({
        actionId: 'counter.close',
        payload: { date: '2026-12-02', nothingLeft: false, closing: false, lines: [{ recipeId: 'r-brioche', name: 'Brioche', counted: 6, waste: 0 }] },
      });
    }
    // Una domanda resta una lettura.
    expect(run('quante brioche sono rimaste?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'counter.remaining' } });
  });

  it('unità non convertibile: «3 litri di burro» chiede i kg', () => {
    const [o] = run('ho contato 3 litri di burro');
    expect(o).toMatchObject({ type: 'ask', pending: { field: 'ingredient_amount' } });
  });
});

describe('banco e prenotazioni', () => {
  it('chiusura del banco senza righe chiede gli avanzi', () => {
    const [o] = run('chiudi il banco');
    expect(o).toMatchObject({ type: 'ask', pending: { field: 'counter_lines' } });
    if (o.type !== 'ask') return;
    // R4: gli avanzi detti sono i CONTATI. Che cosa farne alla chiusura si chiede, non si presume.
    const lines = answerPending(o.pending, '3 brioche e 2 crostate', CTX);
    expect(lines).toMatchObject({ type: 'ask', pending: { field: 'counter_destination', options: [{ value: 'butto' }, { value: 'conservo' }] } });
    if (lines?.type !== 'ask') return;
    expect(answerPending(lines.pending, 'butto', CTX)).toMatchObject({
      type: 'write', draft: { actionId: 'counter.close', payload: { closing: true, lines: [{ recipeId: 'r-brioche', counted: 3, waste: 3 }, { recipeId: 'r-crostata', counted: 2, waste: 2 }] } },
    });
    expect(answerPending(lines.pending, 'conservo', CTX)).toMatchObject({
      type: 'write', draft: { actionId: 'counter.close', payload: { closing: true, lines: [{ recipeId: 'r-brioche', counted: 3, waste: 0 }, { recipeId: 'r-crostata', counted: 2, waste: 0 }] } },
    });
    // Una risposta che non dice la destinazione non riempie il campo.
    expect(answerPending(lines.pending, 'boh', CTX)).toBeNull();
  });

  it('R4 · chiusura con la destinazione detta: nessuna domanda in più', () => {
    expect(writes(run('chiudi il banco: butto 3 brioche'))[0].draft).toMatchObject({ actionId: 'counter.close', payload: { closing: true, lines: [{ recipeId: 'r-brioche', counted: null, waste: 3 }] } });
    expect(writes(run('chiudi il banco, conservo 3 brioche per domani'))[0].draft).toMatchObject({ actionId: 'counter.close', payload: { closing: true, lines: [{ recipeId: 'r-brioche', counted: 3, waste: 0 }] } });
    expect(writes(run('chiudi il banco, niente avanzi'))[0].draft).toMatchObject({ actionId: 'counter.close', payload: { nothingLeft: true, lines: [] } });
  });

  it('R4 · «butto 2 brioche e ne conservo 5»: contati 7, scartati 2, una sola rilevazione', () => {
    for (const said of ['Butto 2 brioche e ne conservo 5', 'butto 2 brioche e conservo 5', 'brioche: 2 le butto, 5 le tengo', 'sono rimaste 7 brioche, ne butto 2 e ne conservo 5']) {
      const out = run(said);
      expect(kinds(out), said).toEqual(['write']);
      expect(writes(out)[0].draft, said).toEqual({
        actionId: 'counter.close',
        payload: { date: '2026-12-02', nothingLeft: false, closing: false, lines: [{ recipeId: 'r-brioche', name: 'Brioche', counted: 7, waste: 2 }] },
      });
    }
    // Totale detto che non torna con le due parti: si dice, non si sceglie un numero.
    const [odd] = run('sono rimaste 9 brioche, ne butto 2 e ne conservo 5');
    expect(odd).toMatchObject({ type: 'unknown', explained: true });
    expect(odd.type === 'unknown' && odd.said).toContain('I conti non tornano');
  });

  it('vendita al banco', () => {
    expect(writes(run('venduti 5 cornetti vuoti'))[0].draft).toMatchObject({ actionId: 'sales.record', payload: { lines: [{ recipeId: 'r-cornetti-vuoti', quantity: 5 }] } });
  });

  it('prenotazione con cliente, giorno e ora', () => {
    const [w] = writes(run('Prenotazione a nome Maria Verdi: 2 crostate per sabato alle 10'));
    expect(w.draft).toMatchObject({ actionId: 'bookings.create', payload: { customerName: 'Maria Verdi', pickupDate: '2026-12-05', pickupTime: '10:00', items: [{ recipeId: 'r-crostata', quantity: 2 }] } });
  });

  it('prenotazione senza nome: chiede solo il nome', () => {
    const [o] = run('prenotazione di 2 crostate per sabato');
    expect(o).toMatchObject({ type: 'ask', pending: { field: 'customer' } });
  });
});

describe('«Correggi»', () => {
  it('cambia solo il campo nominato', () => {
    const [w] = writes(run('domani 40 brioche e 24 cornetti vuoti'));
    const fixed = amendFrame(w.frame, 'le brioche sono 60', CTX);
    expect(fixed).toMatchObject({ type: 'write', draft: { payload: { planDate: '2026-12-03', items: [{ recipeId: 'r-brioche', requestedPieces: 60 }, { recipeId: 'r-cornetti-vuoti', requestedPieces: 24 }] } } });
  });

  it('cambia la data lasciando le righe', () => {
    const [w] = writes(run('domani 40 brioche'));
    expect(amendFrame(w.frame, 'venerdì', CTX)).toMatchObject({ type: 'write', draft: { payload: { planDate: '2026-12-04', items: [{ requestedPieces: 40 }] } } });
  });

  it('una risposta che non nomina niente non cambia nulla', () => {
    const [w] = writes(run('domani 40 brioche'));
    expect(amendFrame(w.frame, 'boh', CTX)).toBeNull();
  });
});

describe('fuori copertura', () => {
  it('una frase senza operazione riconoscibile resta sconosciuta', () => {
    expect(kinds(run('che bella giornata'))).toEqual(['unknown']);
  });
  it('una negazione non diventa un comando', () => {
    expect(kinds(run('non fare le brioche domani'))).toEqual(['ignored:negated']);
  });
});

describe('contenitori, prenotazioni, documenti in archivio', () => {
  const probe = (text: string) => JSON.stringify(run(text));

  it('«sono arrivati 2 cartoni di burro» non diventa 2 kg: chiede la quantità', () => {
    const [o] = run('Sono arrivati 2 cartoni di burro');
    expect(o.type).toBe('ask');
    expect(o.type === 'ask' && o.question).toMatch(/Non converto 2 cartoni di Burro: quanti kg sono arrivati\?/);
    expect(writes(run('Sono arrivati 2 cartoni di burro'))).toEqual([]);
  });

  it('«la torta di Maria è pronta», «…è stata ritirata», «annulla la prenotazione di Maria»', () => {
    expect(probe('La prenotazione di Maria è pronta')).toMatch(/"kind":"booking_ref","customer":"Maria","status":"ready"/);
    expect(probe('Maria ha ritirato la sua prenotazione')).toMatch(/"kind":"booking_ref","customer":"Maria","status":"delivered"/);
    expect(probe('Annulla la prenotazione di Maria')).toMatch(/"kind":"booking_ref","customer":"Maria","status":"cancelled"/);
    expect(probe('Conferma la prenotazione di Maria')).toMatch(/"kind":"booking_ref","customer":"Maria","status":"confirmed"/);
  });

  it('documenti già in archivio: archivia, confronta, anomalia risolta — per numero, mai corretto', () => {
    const archive = run('Archivia il DDT DDT-2026-0090');
    expect(archive[0]).toMatchObject({ type: 'write', draft: { actionId: 'documents.archive', payload: { number: 'DDT-2026-0090' } }, frame: { kind: 'direct' } });
    expect(run('Confronta la fattura FT-2026-0031 con l\'ordine')[0]).toMatchObject({ type: 'write', draft: { actionId: 'documents.match', payload: { number: 'FT-2026-0031' } } });
    expect(run('L\'anomalia del DDT DDT-2026-0090 è risolta')[0]).toMatchObject({ type: 'write', draft: { actionId: 'documents.resolve_anomaly', payload: { number: 'DDT-2026-0090' } } });
  });

  it('R3 · «applica i prezzi della fattura …» è una proposta sul documento; «fatture da verificare» legge solo le fatture', () => {
    expect(run('Applica i prezzi della fattura FT-2026-0031')[0]).toMatchObject({ type: 'write', draft: { actionId: 'documents.apply_prices', payload: { number: 'FT-2026-0031' } }, frame: { kind: 'direct' } });
    // Senza «fattura» non è questa azione: un prezzo non si cambia a parole.
    expect(JSON.stringify(run('Aggiorna i prezzi'))).not.toContain('documents.apply_prices');
    expect(run('Mostrami fatture da verificare')[0]).toMatchObject({ type: 'read', draft: { actionId: 'documents.query', payload: { documentType: 'invoice' } } });
    expect(run('Ci sono DDT da controllare?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'documents.query', payload: { documentType: 'delivery_note' } } });
    expect(run('Documenti da verificare')[0]).toMatchObject({ type: 'read', draft: { actionId: 'documents.query', payload: {} } });
  });

  it('«completa il piano di oggi» e «applica la settimana tipo» sono proposte dirette (senza «Correggi»)', () => {
    expect(run('Applica la settimana tipo')[0]).toMatchObject({ type: 'write', draft: { actionId: 'production.apply_template' }, frame: { kind: 'direct' } });
  });
});

// Dal collaudo sul telefono (2026-12-02): un prodotto non deve sparire in silenzio né diventare un altro.
describe('prodotti che il gestionale non conosce e più prodotti insieme', () => {
  const explained = (out: Outcome[]) => out.filter((o): o is Extract<Outcome, { type: 'unknown' }> => o.type === 'unknown' && o.explained === true).map((o) => o.said);

  it('«cioccolato al latte» non è «Latte intero»: la farina si registra, il cioccolato si dichiara', () => {
    const out = run('sono arrivati: 2 KG di FARINA, 3KG di CIoccolato al LATTE');
    expect(writes(out).map((w) => w.draft.payload)).toMatchObject([{ ingredientProductId: 'i-farina', receivedQty: 2, unit: 'kg' }]);
    expect(explained(out)).toEqual([expect.stringMatching(/^Non trovo «3 kg di cioccolato al latte» tra i prodotti del gestionale: non l'ho incluso\. «Latte intero» è un altro prodotto/)]);
  });

  it('l\'ordine delle righe non sposta le quantità: i 3 kg del cioccolato non diventano farina', () => {
    const out = run('sono arrivati 3 kg di cioccolato al latte e 2 kg di farina');
    expect(writes(out).map((w) => w.draft.payload)).toMatchObject([{ ingredientProductId: 'i-farina', receivedQty: 2 }]);
  });

  it('da solo non diventa una domanda sul latte né una lettura degli ordini', () => {
    for (const said of ['da ordinare: cioccolato al latte', 'quanto cioccolato al latte ho?']) {
      const out = run(said);
      expect(kinds(out)).toEqual(['unknown']);
      expect(explained(out)[0]).toMatch(/Non trovo «cioccolato al latte» tra i prodotti del gestionale\. «Latte intero» è un altro prodotto/);
    }
  });

  it('un nome del catalogo che contiene «al …» resta quello («biscotti al burro»)', () => {
    const [w] = writes(run('domani 30 biscotti al burro'));
    expect(w.draft.payload).toMatchObject({ items: [{ recipeId: 'r-biscotti-burro' }] });
    expect(run('oltre al latte ordina 5 kg di burro').some((o) => o.type === 'unknown')).toBe(false);
  });

  it('due prodotti arrivati = due arrivi, ognuno con la sua quantità', () => {
    const out = run('sono arrivati 8 kg di burro lotto L-2291/B e 6 litri di latte');
    expect(writes(out).map((w) => w.draft)).toMatchObject([
      { actionId: 'receipts.record', payload: { ingredientProductId: 'i-burro', receivedQty: 8, unit: 'kg', lotNumber: 'L-2291/B' } },
      { actionId: 'receipts.record', payload: { ingredientProductId: 'i-latte', receivedQty: 6, unit: 'l', lotNumber: null } },
    ]);
    expect(out).toHaveLength(2);
  });

  it('un prodotto senza quantità accanto viene nominato, non saltato', () => {
    const out = run('sono arrivati 8 kg di burro e il latte');
    expect(writes(out).map((w) => w.draft.payload)).toMatchObject([{ ingredientProductId: 'i-burro', receivedQty: 8 }]);
    expect(explained(out)).toEqual([expect.stringMatching(/^Per Latte intero non ho capito la quantità arrivata: non l'ho registrato\./)]);
    expect(explained(run('sono arrivati burro e latte'))).toEqual([expect.stringMatching(/dimmi quanto è arrivato di ciascuno/)]);
  });

  it('un prodotto assente dal catalogo si dichiara in ordini, arrivi e piani', () => {
    const order = run('ordina 5 kg di farina e 3 kg di nocciole');
    expect(writes(order)[0].draft.payload).toMatchObject({ lines: [{ ingredientProductId: 'i-farina', quantity: 5 }] });
    expect(explained(order)).toEqual([expect.stringMatching(/^Non trovo «3 kg di nocciole» tra i prodotti del gestionale: non l'ho incluso\./)]);
    expect(explained(run('ordina 5 kg di farina, nocciole 3 kg'))[0]).toMatch(/«nocciole 3 kg»/);
    // Senza un prodotto riconosciuto non si registra nulla su un ordine qualsiasi.
    expect(kinds(run('sono arrivati 3 kg di nocciole'))).toEqual(['unknown']);
    const plan = run('Piano di domani: Brioche 40, Bignè 30');
    expect(writes(plan)[0].draft.payload).toMatchObject({ planDate: '2026-12-03', items: [{ recipeId: 'r-brioche', requestedPieces: 40 }] });
    expect(explained(plan)[0]).toMatch(/«bignè 30»/);
    expect(explained(run('oggi 40 brioche e 30 bignè'))[0]).toMatch(/«30 bignè»/);
  });

  it('non scambia per prodotti le parole di contorno', () => {
    for (const said of [
      'Burro: ne aspettavo 10, ne sono arrivati 8, gli altri venerdì',
      'ne sono arrivati 8 kg, gli altri 2 kg venerdì',
      'Sono arrivati 8 kg di burro stamattina',
      'Oggi 40 brioche. Ieri ne abbiamo fatte 60.',
      '15 crostate domani, anzi 12',
    ]) expect(explained(run(said)), said).toEqual([]);
  });
});

describe('vendite: chiedere non è registrare (ADR 015)', () => {
  const draft = (text: string) => { const [o] = run(text); return o.type === 'read' || o.type === 'write' ? o.draft : o; };

  it('«Quanto abbiamo venduto ieri?» è una lettura del giorno, non un racconto scartato', () => {
    expect(run('Quanto abbiamo venduto ieri?')).toEqual([{ type: 'read', draft: { actionId: 'sales.summary', payload: { from: '2026-12-01', to: '2026-12-01', label: 'ieri' } } }]);
  });

  it('periodi: oggi, settimana, mese scorso, ultimi 7 giorni', () => {
    expect(draft('quanto abbiamo venduto?')).toMatchObject({ actionId: 'sales.summary', payload: { from: '2026-12-02', to: '2026-12-02', label: 'oggi' } });
    expect(draft('come sono andate le vendite questa settimana?')).toMatchObject({ actionId: 'sales.summary', payload: { from: '2026-11-30', to: '2026-12-02' } });
    expect(draft('vendite del mese scorso')).toMatchObject({ actionId: 'sales.summary', payload: { from: '2026-11-01', to: '2026-11-30' } });
    expect(draft('incasso degli ultimi 7 giorni')).toMatchObject({ actionId: 'sales.summary', payload: { from: '2026-11-26', to: '2026-12-02' } });
  });

  it('prodotti più venduti, e la domanda su un prodotto preciso', () => {
    expect(draft('quali sono i prodotti più venduti questa settimana?')).toMatchObject({ actionId: 'sales.top_products', payload: { from: '2026-11-30', to: '2026-12-02' } });
    expect(draft('cosa si vende di più?')).toMatchObject({ actionId: 'sales.top_products', payload: { label: 'oggi' } });
    expect(draft('quante brioche abbiamo venduto ieri?')).toMatchObject({ actionId: 'sales.top_products', payload: { from: '2026-12-01', to: '2026-12-01', recipeIds: ['r-brioche'] } });
  });

  it('scontrini di un giorno', () => {
    expect(draft('fammi vedere gli scontrini di ieri')).toMatchObject({ actionId: 'sales.receipts', payload: { day: '2026-12-01', label: 'ieri' } });
    expect(draft('cerca lo scontrino di oggi')).toMatchObject({ actionId: 'sales.receipts', payload: { day: '2026-12-02' } });
  });

  it('«Ho venduto 5 brioche» resta una vendita dichiarata; «Ieri abbiamo venduto 60 brioche» resta un racconto', () => {
    const [w] = writes(run('Ho venduto 5 brioche'));
    expect(w.draft.actionId).toBe('sales.record');
    expect(kinds(run('Ieri abbiamo venduto 60 brioche'))).toEqual(['ignored:history']);
  });
});

describe('R5 · «cosa manca?»: le scorte sotto soglia si chiedono con le parole di tutti i giorni', () => {
  // Difetto riprodotto dalla giornata simulata: «manca» veniva corretto in «manda» e la domanda restava senza risposta;
  // «cosa devo ordinare?» finiva sullo stato degli ordini.
  it.each(['cosa manca?', 'cosa manca', 'cosa devo ordinare?', 'cosa è sotto scorta?', 'cosa c\'è da riordinare?'])('«%s» → scorte sotto soglia', (text) => {
    const out = run(text);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'read', draft: { actionId: 'inventory.low_stock' } });
  });
  it('«cosa mi manca per domani?» resta il fabbisogno; «manda l\'ordine a Bianchi» resta un invio', () => {
    expect(run('cosa mi manca per domani?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'production.requirements' } });
    expect(kinds(run('manda l\'ordine a Bianchi'))).toEqual(['write']);
    expect(run('a che punto sono gli ordini?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'orders.status' } });
  });
});

describe('R5 · letture su costi, spesa e coda per cause', () => {
  const readOf = (text: string) => {
    const out = run(text);
    expect(out, text).toHaveLength(1);
    expect(out[0].type, text).toBe('read');
    return (out[0] as Extract<Outcome, { type: 'read' }>).draft;
  };

  it.each([
    'perché il costo della brioche è cambiato?',
    'come mai la brioche costa di più?',
    'quanto costa una porzione di brioche',
    'il costo delle brioche è aumentato?',
  ])('«%s» → costo della ricetta, nessuna proposta', (text) => {
    expect(readOf(text)).toEqual({ actionId: 'costs.recipe_change', payload: { recipeId: 'r-brioche' } });
  });

  it('senza la ricetta chiede quale: non ne sceglie una', () => {
    const out = run('perché il costo della ricetta è cambiato?');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'unknown', explained: true });
    expect((out[0] as { said: string }).said).toContain('Di quale ricetta');
  });

  it('una domanda sul costo non è mai una modifica del prezzo (che resta vietata dalla chat)', () => {
    expect(kinds(run('cambia il listino di Bianchi'))).toEqual(['forbidden:settings']);
    expect(writes(run('perché il costo della brioche è cambiato?'))).toHaveLength(0);
  });

  it.each([
    ['quanto abbiamo speso questo mese?', 1],
    ['quanto abbiamo speso il mese scorso', 2],
    ['spesa degli ultimi 6 mesi', 6],
    ['quanto spendiamo in acquisti?', 3],
    ['spesa dell\'anno', 12],
  ])('«%s» → spesa del periodo (%i mesi)', (text, months) => {
    expect(readOf(text as string)).toEqual({ actionId: 'purchases.spend', payload: { months } });
  });

  it.each([
    'cosa c\'è da decidere?',
    'cosa devo sistemare',
    'ci sono eccezioni aperte?',
    'cosa c\'è in sospeso',
    'cosa c\'è da confermare?',
  ])('«%s» → coda per cause', (text) => {
    expect(readOf(text)).toEqual({ actionId: 'queue.causes', payload: {} });
  });

  it('«documenti da confermare» resta la lettura dei documenti, «ordini in sospeso» quella degli ordini', () => {
    expect(readOf('documenti da confermare').actionId).toBe('documents.query');
    expect(run('ordini in sospeso')[0]).not.toMatchObject({ draft: { actionId: 'queue.causes' } });
  });

  it('le letture già esistenti non cambiano: giacenza, vendite, riepilogo', () => {
    expect(readOf('Quanti kg di burro mi restano?').actionId).toBe('inventory.stock');
    expect(readOf('quanto abbiamo venduto ieri?').actionId).toBe('sales.summary');
    expect(readOf('riepilogo').actionId).toBe('summary.today');
  });
});

// La domanda dell'arrivo («Quanto è arrivato?», e «Quanto registro su quest'ordine? Al massimo 8 kg.» quando l'arrivo
// supera il residuo dell'ordine): la risposta completa SOLO quella quantità, sullo stesso ordine; un'altra richiesta
// non la completa. Il pulsante della risposta pronta è `${formatQuantityFull(residuo)} ${unità}` (handlers/receipts.ts).
describe('risposta alla domanda dell\'arrivo (arrival_amount)', () => {
  const extra = {
    ...CTX,
    catalog: {
      ...CTX.catalog,
      ingredients: [
        ...CTX.catalog.ingredients,
        { id: 'i-lievito', name: 'Lievito secco', unit: 'bustina' as const, supplierId: null, unitPrice: 0.3 },
        { id: 'i-gelatina', name: 'Gelatina', unit: 'foglio' as const, supplierId: null, unitPrice: 0.1 },
      ],
    },
  };
  const asked = (ingredientId: string | null) => ({
    field: 'arrival_amount',
    frame: {
      kind: 'arrival' as const, ingredientId, supplierId: 's-bianchi', orderId: 'o-ordine', received: null, expected: null,
      lotNumber: null, expiryDate: null, restNote: null,
    },
  });
  const payloadOf = (o: Outcome | null) => (o?.type === 'write' ? { actionId: o.draft.actionId, ...(o.draft.payload as Record<string, unknown>) } : o);

  it('la quantità sola completa l\'arrivo sullo stesso ordine', () => {
    expect(payloadOf(answerPending(asked('i-burro'), '8 kg', CTX))).toMatchObject({ actionId: 'receipts.record', orderId: 'o-ordine', ingredientProductId: 'i-burro', receivedQty: 8, unit: 'kg' });
    expect(payloadOf(answerPending(asked('i-burro'), 'ne sono arrivati 8 kg di burro', CTX))).toMatchObject({ actionId: 'receipts.record', orderId: 'o-ordine', receivedQty: 8 });
  });

  it('il pulsante con il residuo si rilegge uguale: decimali, migliaia, pezzi, bustine, fogli, litri', () => {
    // Il valore del pulsante è `${answerQty(residuo)} ${unità della riga}`: «12.000» si leggerebbe 12.
    expect(answerQty(12000)).toBe('12000');
    expect(answerQty(7.5)).toBe('7,5');
    expect(answerQty(20 - 12.3)).toBe('7,7');
    const cases: [string, number, string][] = [
      ['i-burro', 7.5, 'kg'], ['i-farina', 0.0004, 'kg'], ['i-farina', 12000, 'kg'], ['i-farina', 1234.5678, 'kg'],
      ['i-uova', 30, 'pz'], ['i-lievito', 4, 'bustina'], ['i-gelatina', 6, 'foglio'], ['i-latte', 2.25, 'l'],
    ];
    for (const [ingredientId, amount, unit] of cases) {
      const value = `${answerQty(amount)} ${unit}`;
      expect(payloadOf(answerPending(asked(ingredientId), value, extra)), value).toMatchObject({ actionId: 'receipts.record', ingredientProductId: ingredientId, receivedQty: amount, unit });
    }
  });

  it('un altro prodotto o un\'altra richiesta non sono la risposta: la domanda resta, il messaggio si serve da solo', () => {
    expect(answerPending(asked('i-burro'), 'da ordinare: 2 kg di farina e 3 kg di cioccolato al latte', CTX)).toBeNull();
    expect(answerPending(asked('i-burro'), '2 kg di farina', CTX)).toBeNull();
    expect(answerPending(asked('i-burro'), 'ho contato 3 kg di burro', CTX)).toBeNull();
    expect(answerPending(asked('i-burro'), 'ordina 5 kg di burro da Bianchi', CTX)).toBeNull();
  });

  it('«senza ordine»: la merce in più va in un ricevimento senza ordine, mai sull\'ordine', () => {
    expect(payloadOf(answerPending(asked('i-farina'), '2 kg senza ordine', CTX))).toMatchObject({ actionId: 'receipts.record_without_order', orderId: null, ingredientProductId: 'i-farina', receivedQty: 2 });
    expect(payloadOf(answerPending(asked('i-farina'), 'registra 2 kg di farina senza ordine', CTX))).toMatchObject({ actionId: 'receipts.record_without_order', orderId: null, receivedQty: 2 });
    // Due quantità e «senza ordine»: non si indovina quale va dove, si richiede una alla volta (stessa domanda aperta).
    const both = answerPending(asked('i-farina'), '8 kg sull\'ordine e 2 senza ordine', CTX);
    expect(both).toMatchObject({ type: 'ask', pending: { field: 'arrival_amount', frame: { orderId: 'o-ordine', ingredientId: 'i-farina' } } });
    expect(both?.type === 'ask' && both.question).toMatch(/Una quantità alla volta/);
  });

  it('una parte sull\'ordine e «il resto senza ordine»: la quantità detta non è la merce in più, si richiede una alla volta', () => {
    for (const reply of [
      '4 kg sull\'ordine e il resto senza ordine',
      '4 kg su quest\'ordine, il resto senza ordine',
      '4 kg per l\'ordine e i restanti senza ordine',
      '4 kg, il resto senza ordine',
      '4 kg e il rimanente senza ordine',
    ]) {
      const out = answerPending(asked('i-farina'), reply, CTX);
      expect(out, reply).toMatchObject({ type: 'ask', pending: { field: 'arrival_amount', frame: { orderId: 'o-ordine', ingredientId: 'i-farina' } } });
      expect(out?.type === 'ask' && out.question, reply).toMatch(/Una quantità alla volta/);
    }
    // La merce in più detta da sola resta un ricevimento senza ordine.
    expect(payloadOf(answerPending(asked('i-farina'), '2 kg in più senza ordine', CTX))).toMatchObject({ actionId: 'receipts.record_without_order', orderId: null, receivedQty: 2 });
    expect(payloadOf(answerPending(asked('i-farina'), 'carica 2 kg senza l\'ordine', CTX))).toMatchObject({ actionId: 'receipts.record_without_order', orderId: null, receivedQty: 2 });
  });

  it('la riga del sito seguita sotto la domanda, senza quantità: lo stesso prodotto, fuori dall\'ordine', () => {
    for (const said of [
      'registra la merce in più in un ricevimento senza ordine', 'registrala in un ricevimento senza ordine', 'caricalo senza ordine',
      'registra il resto senza ordine', 'registra quello in più senza ordine',
    ]) {
      const o = answerPending(asked('i-burro'), said, CTX);
      expect(o, said).toMatchObject({
        type: 'ask', question: 'Quanti kg di Burro registro senza ordine?',
        pending: { field: 'arrival_amount', frame: { ingredientId: 'i-burro', orderId: null, received: null, withoutOrder: true } },
      });
      if (o?.type !== 'ask') return;
      expect(payloadOf(answerPending(o.pending, '3 kg', CTX)), said).toMatchObject({
        actionId: 'receipts.record_without_order', orderId: null, ingredientProductId: 'i-burro', receivedQty: 3, unit: 'kg',
      });
    }
    // Lo stesso prodotto o lo stesso fornitore della domanda, detti, non cambiano nulla.
    for (const said of ['registra il burro senza ordine', 'registra la merce di Bianchi senza ordine']) {
      expect(answerPending(asked('i-burro'), said, CTX), said).toMatchObject({
        type: 'ask', pending: { field: 'arrival_amount', frame: { ingredientId: 'i-burro', supplierId: 's-bianchi', orderId: null, withoutOrder: true } },
      });
    }
    // Decide la lettura a domanda chiusa: un altro prodotto, un nome sconosciuto (qui non c'è cioccolato a catalogo),
    // una ricetta, un altro fornitore, una domanda, «senza ordine» da solo non sono questa risposta (il messaggio si
    // serve da solo). Mai il burro indovinato.
    for (const said of [
      'registra la farina senza ordine', 'registra il cioccolato senza ordine', 'registra le brioche senza ordine',
      'registra la merce di Molino senza ordine', 'registra la merce in più in un ricevimento senza ordine?', 'senza ordine',
    ]) {
      expect(answerPending(asked('i-burro'), said, CTX), said).toBeNull();
    }
    // «cioccolato» ambiguo (due cioccolati a catalogo): si sceglie a parte, il burro non si indovina.
    const chocolates = {
      ...CTX,
      catalog: {
        ...CTX.catalog,
        ingredients: [
          ...CTX.catalog.ingredients,
          { id: 'i-ciocc-f', name: 'Cioccolato fondente', unit: 'kg' as const, supplierId: null, unitPrice: 9 },
          { id: 'i-ciocc-b', name: 'Cioccolato bianco', unit: 'kg' as const, supplierId: null, unitPrice: 10 },
        ],
      },
    };
    expect(answerPending(asked('i-burro'), 'registra il cioccolato senza ordine', chocolates)).toBeNull();
  });

  // La prova di accettazione del turno: ordine di 10 kg di burro, 6 già ricevuti, ne arrivano 7. La domanda dell'ordine
  // ha il residuo come risposta pronta (il pulsante «4 kg», valore «4 kg») e il quadro conserva i 7 kg detti.
  const overResidual = (received: { amount: number; unit: 'kg' | 'g' }, options = [{ label: '4 kg', value: '4 kg' }]) => ({
    field: 'arrival_amount', options,
    frame: {
      kind: 'arrival' as const, ingredientId: 'i-burro', supplierId: null, orderId: null, received, expected: null,
      lotNumber: null, expiryDate: null, restNote: null,
    },
  });

  it('«Quanto registro su quest\'ordine?»: «4 kg», «4 kg su quest\'ordine», «4 kg per l\'ordine», «sull\'ordine 4 kg» vanno sull\'ordine', () => {
    for (const reply of ['4 kg', '4 kg su quest\'ordine', '4 kg per l\'ordine', 'sull\'ordine 4 kg', '4 kg sull\'ordine', '4 kg nell\'ordine']) {
      expect(payloadOf(answerPending(overResidual({ amount: 7, unit: 'kg' }), reply, CTX)), reply).toMatchObject({
        actionId: 'receipts.record', orderId: null, ingredientProductId: 'i-burro', receivedQty: 4, unit: 'kg',
      });
      expect(payloadOf(answerPending(asked('i-burro'), reply, CTX)), reply).toMatchObject({ actionId: 'receipts.record', orderId: 'o-ordine', receivedQty: 4 });
    }
    // Le parole dell'ordine non aprono la porta a un'altra richiesta: ordinare o chiedere lo stato restano fuori.
    for (const reply of ['ordina 4 kg di burro da Bianchi', 'da ordinare: 4 kg di burro', 'com\'è l\'ordine di Bianchi?', 'sull\'ordine di domani mettimi 4 kg di farina']) {
      expect(answerPending(overResidual({ amount: 7, unit: 'kg' }), reply, CTX), reply).toBeNull();
    }
  });

  it('«una quantità alla volta»: l\'esempio usa il residuo effettivo dell\'ordine e la merce in più, mai un numero fisso', () => {
    const split = (pending: ReturnType<typeof overResidual>, reply = '4 kg sull\'ordine e il resto senza ordine') => {
      const out = answerPending(pending, reply, CTX);
      if (out?.type !== 'ask') throw new Error(`attesa la domanda: ${out?.type}`);
      // Nessuna proposta, la stessa domanda (stesso quadro, stesso pulsante con il residuo).
      expect(out.pending).toEqual({ field: 'arrival_amount', frame: pending.frame, options: pending.options });
      return out.question;
    };
    expect(split(overResidual({ amount: 7, unit: 'kg' }))).toBe(
      'Una quantità alla volta: quanto registro su quest\'ordine (ad esempio «4 kg»)? La merce in più scrivimela a parte, ad esempio «3 kg senza ordine».',
    );
    for (const reply of ['4 kg su quest\'ordine, il resto senza ordine', '4 kg e il rimanente senza ordine', 'sull\'ordine 4 kg e 3 kg senza ordine']) {
      expect(split(overResidual({ amount: 7, unit: 'kg' }), reply), reply).toContain('(ad esempio «4 kg»)');
    }
    // Arrivati detti in grammi: la merce in più nella stessa unità del residuo.
    expect(split(overResidual({ amount: 7000, unit: 'g' }))).toContain('ad esempio «3 kg senza ordine»');
    // Decimali: il valore del pulsante, che si rilegge uguale.
    expect(split(overResidual({ amount: 10, unit: 'kg' }, [{ label: '7,5 kg', value: '7,5 kg' }]))).toBe(
      'Una quantità alla volta: quanto registro su quest\'ordine (ad esempio «7,5 kg»)? La merce in più scrivimela a parte, ad esempio «2,5 kg senza ordine».',
    );
    // Residuo sconosciuto (nessun pulsante): nessun numero.
    expect(split(overResidual({ amount: 7, unit: 'kg' }, []))).toBe(
      'Una quantità alla volta: quanto registro sull\'ordine? La merce in più scrivimela a parte, aggiungendo «senza ordine».',
    );
  });

  it('un prodotto sconosciuto non diventa il prodotto della domanda; la domanda sull\'ordine si chiude, quella senza ordine resta', () => {
    const order = overResidual({ amount: 7, unit: 'kg' });
    for (const reply of ['3 kg di pistacchio', '3 kg di pistacchio senza ordine', 'pistacchio 3 kg', 'registra 3 kg di pistacchio']) {
      expect(answerPending(order, reply, CTX), reply).toBeNull();
      expect(leavesOrderQuestion(order, reply, CTX), reply).toBe(true);
    }
    // Merce senza ordine che non è la risposta (un altro prodotto, un nome sconosciuto senza quantità): la domanda si chiude.
    for (const reply of ['registra il pistacchio senza ordine', '2 kg di farina senza ordine', 'registra la farina senza ordine']) {
      expect(answerPending(order, reply, CTX), reply).toBeNull();
      expect(leavesOrderQuestion(order, reply, CTX), reply).toBe(true);
    }
    // Qualunque frase con un prodotto che il catalogo non conosce («Non trovo…»), anche una richiesta sugli ordini, e un
    // messaggio non capito: la domanda sull'ordine si chiude, il «3 kg» che segue non va sull'ordine.
    for (const reply of [
      'da ordinare: 3 kg di pistacchio', 'ordina 3 kg di pistacchio', 'è arrivato il pistacchio', 'sono arrivati i pistacchi',
      'pistacchio', 'registra il pistacchio', 'carica il pistacchio', 'quanto pistacchio ho?',
    ]) {
      expect(answerPending(order, reply, CTX), reply).toBeNull();
      expect(leavesOrderQuestion(order, reply, CTX), reply).toBe(true);
    }
    // Un messaggio su altro, capito, la lascia aperta (si serve da solo), e le parole di contorno non sono un prodotto.
    for (const reply of ['da ordinare: 5 kg di burro', 'com\'è l\'ordine di Bianchi?', 'quanto burro ho?', 'grazie', 'è il burro']) {
      expect(leavesOrderQuestion(order, reply, CTX), reply).toBe(false);
    }
    for (const reply of [
      'carica 4 kg', 'allora 4 kg', '4 kg giusti', 'perfetto, 4 kg', '4 kg vanno sull\'ordine', '4 kg confermo', '4 kg sicuri',
      'almeno 4 kg', '4 kg tutti sull\'ordine',
    ]) {
      expect(leavesOrderQuestion(order, reply, CTX), reply).toBe(false);
      expect(payloadOf(answerPending(order, reply, CTX)), reply).toMatchObject({ actionId: 'receipts.record', ingredientProductId: 'i-burro', receivedQty: 4 });
    }
    // «senza ordine» in uno scarto o in una domanda non è merce senza ordine: la domanda sull'ordine resta.
    for (const reply of ['butto 2 kg di farina senza ordine', 'il burro è arrivato senza ordine?', 'quanto burro ho senza ordine?']) {
      expect(answerPending(order, reply, CTX), reply).toBeNull();
      expect(leavesOrderQuestion(order, reply, CTX), reply).toBe(false);
    }
    // La domanda senza ordine non si chiude: il prodotto giusto, detto dopo, la completa.
    const loose = { field: 'arrival_amount', frame: { ...order.frame, received: null, withoutOrder: true } };
    expect(answerPending(loose, '3 kg di pistacchio', CTX)).toBeNull();
    expect(leavesOrderQuestion(loose, '3 kg di pistacchio', CTX)).toBe(false);
  });

  it('domanda senza ordine col prodotto certo: «Quanti kg di Burro registro senza ordine?»; «sull\'ordine» non si carica senza ordine', () => {
    const [asked2] = interpret('il burro è arrivato senza ordine', CTX);
    expect(asked2).toMatchObject({ type: 'ask', question: 'Quanti kg di Burro registro senza ordine?' });
    if (asked2.type !== 'ask') return;
    expect(payloadOf(answerPending(asked2.pending, '3 kg', CTX))).toMatchObject({ actionId: 'receipts.record_without_order', ingredientProductId: 'i-burro', receivedQty: 3 });
    // «4 kg sull'ordine» qui è l'arrivo sull'ordine, con il suo riepilogo: mai senza ordine.
    for (const reply of ['4 kg sull\'ordine', '4 kg per l\'ordine', 'sull\'ordine 4 kg']) {
      expect(payloadOf(answerPending(asked2.pending, reply, CTX)), reply).toMatchObject({ actionId: 'receipts.record', orderId: null, ingredientProductId: 'i-burro', receivedQty: 4 });
    }
    const both = answerPending(asked2.pending, '4 kg per l\'ordine e il resto senza ordine', CTX);
    expect(both).toMatchObject({ type: 'ask', pending: { frame: { withoutOrder: true, ingredientId: 'i-burro' } } });
    expect(both?.type === 'ask' && both.question).toBe(
      'Una quantità alla volta: quanti kg di Burro registro senza ordine? La merce dell\'ordine scrivimela a parte, aggiungendo «sull\'ordine».',
    );
  });

  it('prodotto mancante o ambiguo: si chiede quale prodotto è arrivato, e la risposta resta senza ordine', () => {
    const [site] = interpret('registra la merce in più in un ricevimento senza ordine', CTX);
    if (site.type !== 'ask') throw new Error(`attesa la domanda del prodotto: ${site.type}`);
    expect(site.question).toBe('Quale prodotto è arrivato senza ordine? Scrivimi il nome com\'è nel catalogo e la quantità.');
    expect(answerPending(site.pending, 'burro', CTX)).toMatchObject({ type: 'ask', question: 'Quanti kg di Burro registro senza ordine?' });
    expect(payloadOf(answerPending(site.pending, '3 kg di burro', CTX))).toMatchObject({ actionId: 'receipts.record_without_order', ingredientProductId: 'i-burro', receivedQty: 3 });
    // Un prodotto sconosciuto o due prodotti non sono la risposta: la domanda resta, nessun prodotto indovinato.
    for (const reply of ['3 kg di pistacchio', '2 kg di farina e 3 kg di burro', 'pistacchio']) expect(answerPending(site.pending, reply, CTX), reply).toBeNull();
    // Ambiguo: si sceglie fra quelli esistenti, sempre senza ordine (a domanda chiusa e sotto la domanda del prodotto).
    const flours = {
      ...CTX,
      catalog: { ...CTX.catalog, ingredients: [...CTX.catalog.ingredients, { id: 'i-manitoba', name: 'Farina manitoba', unit: 'kg' as const, supplierId: null, unitPrice: 1.4 }] },
    };
    const loose = (ingredientId: string, received: { amount: number; unit: string } | null) => ({ ...site.pending.frame, ingredientId, received });
    expect(interpret('registra la farina in più senza ordine', flours)).toEqual([{
      type: 'choice', notes: [], question: '«farina»: quale ingrediente intendi?',
      options: [{ label: 'Farina 00', frame: loose('i-farina', null) }, { label: 'Farina manitoba', frame: loose('i-manitoba', null) }],
    }]);
    const chocolates = {
      ...CTX,
      catalog: {
        ...CTX.catalog,
        ingredients: [
          ...CTX.catalog.ingredients,
          { id: 'i-ciocc-f', name: 'Cioccolato fondente', unit: 'kg' as const, supplierId: null, unitPrice: 9 },
          { id: 'i-ciocc-b', name: 'Cioccolato bianco', unit: 'kg' as const, supplierId: null, unitPrice: 10 },
        ],
      },
    };
    const three = answerPending(site.pending, '3 kg', chocolates);
    if (three?.type !== 'ask') throw new Error(`attesa la domanda del prodotto (3 kg): ${three?.type}`);
    const kg3 = { amount: 3, unit: 'kg' };
    for (const [pending, reply, received] of [
      [site.pending, 'cioccolato', null], [site.pending, '3 kg di cioccolato', kg3], [three.pending, 'cioccolato', kg3], [three.pending, '3 kg di cioccolato', kg3],
    ] as const) {
      expect(answerPending(pending, reply, chocolates), reply).toEqual({
        type: 'choice', notes: [], question: '«cioccolato»: quale ingrediente intendi?',
        options: [{ label: 'Cioccolato fondente', frame: loose('i-ciocc-f', received) }, { label: 'Cioccolato bianco', frame: loose('i-ciocc-b', received) }],
      });
    }
  });

  it('sotto la domanda del prodotto una richiesta per conto suo non è la risposta: nessun carico, la domanda resta', () => {
    const [site] = interpret('registra la merce in più in un ricevimento senza ordine', CTX);
    if (site.type !== 'ask') throw new Error(`attesa la domanda del prodotto: ${site.type}`);
    const three = answerPending(site.pending, '3 kg', CTX);
    if (three?.type !== 'ask') throw new Error(`attesa la domanda del prodotto (3 kg): ${three?.type}`);
    for (const pending of [site.pending, three.pending]) {
      for (const reply of ['quanto burro ho?', 'da ordinare: farina', 'ordina il burro da Bianchi', 'butta il burro', 'butto 2 kg di burro']) {
        expect(answerPending(pending, reply, CTX), reply).toBeNull();
      }
    }
    // Il nome da solo resta la risposta; il fornitore detto vale, mai quello predefinito del prodotto.
    expect(answerPending(site.pending, 'burro', CTX)).toMatchObject({ type: 'ask', question: 'Quanti kg di Burro registro senza ordine?' });
    expect(payloadOf(answerPending(three.pending, 'burro', CTX))).toMatchObject({
      actionId: 'receipts.record_without_order', orderId: null, supplierId: null, ingredientProductId: 'i-burro', receivedQty: 3,
    });
    expect(payloadOf(answerPending(three.pending, 'burro da Molino', CTX))).toMatchObject({
      actionId: 'receipts.record_without_order', orderId: null, supplierId: 's-molino', ingredientProductId: 'i-burro', receivedQty: 3,
    });
  });

  it('la domanda sull\'ordine a un fornitore: un altro fornitore detto non è la risposta', () => {
    // Il quadro fissato dalla domanda oltre il residuo: ordine, fornitore e prodotto della riga.
    const pinned = { ...overResidual({ amount: 7, unit: 'kg' }), frame: { ...overResidual({ amount: 7, unit: 'kg' }).frame, orderId: 'o-1', supplierId: 's-bianchi' } };
    for (const reply of ['4 kg sull\'ordine di Molino', '4 kg da Molino', 'sull\'ordine di Molino Verdi 4 kg']) {
      expect(answerPending(pinned, reply, CTX), reply).toBeNull();
    }
    for (const reply of ['4 kg', '4 kg sull\'ordine di Bianchi', '4 kg da Bianchi']) {
      expect(payloadOf(answerPending(pinned, reply, CTX)), reply).toMatchObject({
        actionId: 'receipts.record', orderId: 'o-1', supplierId: 's-bianchi', ingredientProductId: 'i-burro', receivedQty: 4, unit: 'kg',
      });
    }
  });

  it('un arrivo che nomina un prodotto assente dal catalogo lo dichiara, anche senza quantità; la consegna senza nome no', () => {
    const notFound = (name: string) => `Non trovo «${name}» tra i prodotti del gestionale. Se ha un altro nome riscrivimelo; se è nuovo va prima creato dal sito.`;
    for (const [said, name] of [
      ['è arrivato il pistacchio', 'pistacchio'], ['sono arrivati i pistacchi', 'pistacchi'], ['è arrivata la crema pasticcera', 'crema pasticcera'],
      ['è arrivato il pistacchio da Bianchi', 'pistacchio'],
    ] as const) {
      expect(run(said), said).toEqual([{ type: 'unknown', explained: true, unknownProduct: true, said: notFound(name) }]);
    }
    // La merce senza nome, la consegna, un prodotto del catalogo: come prima.
    for (const said of ['è arrivata la merce', 'è arrivato il corriere', 'sono arrivati i pacchi', 'è arrivato finalmente']) {
      expect(run(said)[0], said).toMatchObject({ type: 'ask', question: 'Quanto è arrivato? Scrivi la quantità ricevuta.' });
    }
    expect(run('è arrivato il burro')[0]).toMatchObject({ type: 'ask', pending: { frame: { ingredientId: 'i-burro' } } });
  });

  it('la trappola del prodotto sconosciuto: «registra il pistacchio senza ordine», «3 kg», «3 kg di burro» non finiscono sull\'ordine', () => {
    const order = overResidual({ amount: 7, unit: 'kg' });
    expect(answerPending(order, 'registra il pistacchio senza ordine', CTX)).toBeNull();
    expect(leavesOrderQuestion(order, 'registra il pistacchio senza ordine', CTX)).toBe(true);
    const [productQ] = interpret('registra il pistacchio senza ordine', CTX);
    if (productQ.type !== 'ask') throw new Error(`attesa la domanda del prodotto: ${productQ.type}`);
    const three = answerPending(productQ.pending, '3 kg', CTX);
    expect(three).toMatchObject({ type: 'ask', question: 'Quale prodotto è arrivato senza ordine (3 kg)? Scrivimi il nome com\'è nel catalogo.' });
    if (three?.type !== 'ask') return;
    expect(payloadOf(answerPending(three.pending, '3 kg di burro', CTX))).toMatchObject({ actionId: 'receipts.record_without_order', orderId: null, ingredientProductId: 'i-burro', receivedQty: 3 });
  });
});

// «senza ordine» a domanda chiusa: è una frase d'arrivo, quindi un ricevimento senza ordine (`receipts.record_without_order`,
// con il riepilogo e il pulsante di sempre). Mai una bozza d'ordine, mai un carico sull'ordine aperto, mai «burro senza
// ordine» come caratteristica del prodotto. Le altre letture di «ordine» restano quelle.
describe('merce arrivata senza ordine, a domanda chiusa', () => {
  const loose = (ingredientProductId: string | null, receivedQty: number, unit: string | null, more: Record<string, unknown> = {}) => ({
    actionId: 'receipts.record_without_order',
    payload: { orderId: null, supplierId: null, ingredientProductId, receivedQty, unit, saidExpected: null, lotNumber: null, expiryDate: null, restNote: null, ...more },
  });

  it('«registra 2 kg di farina senza ordine» e «sono arrivati 2 kg di farina senza ordine»: ricevimento senza ordine', () => {
    for (const said of ['registra 2 kg di farina senza ordine', 'sono arrivati 2 kg di farina senza ordine']) {
      const out = run(said);
      expect(kinds(out), said).toEqual(['write']);
      expect(writes(out)[0].draft, said).toEqual(loose('i-farina', 2, 'kg'));
    }
  });

  it('le altre forme della stessa frase', () => {
    for (const said of [
      'carica 2 kg di farina senza ordine', '2 kg di farina senza ordine', 'ricevuti 2 kg di farina senza ordine',
      'registra senza ordine 2 kg di farina', 'sono arrivati 2 kg di farina senza l\'ordine', 'sono arrivati 2 kg di farina, senza ordine',
      'Farina 2 kg senza ordini',
    ]) {
      const out = run(said);
      expect(kinds(out), said).toEqual(['write']);
      expect(writes(out)[0].draft, said).toEqual(loose('i-farina', 2, 'kg'));
    }
  });

  it('prodotto dal nome di una parola: «senza ordine» non è una sua caratteristica', () => {
    expect(writes(run('sono arrivati 3 kg di burro senza ordine'))[0]?.draft).toEqual(loose('i-burro', 3, 'kg'));
    expect(writes(run('registra 30 uova senza ordine'))[0]?.draft).toEqual(loose('i-uova', 30, 'pz'));
    // Una caratteristica vera resta una domanda: «burro senza glutine» non diventa «Burro».
    expect(run('ordina 3 kg di burro senza glutine')[0]).toMatchObject({ type: 'unknown', explained: true });
    expect(run('ordina 3 kg di burro senza glutine')[0]).toMatchObject({ said: expect.stringMatching(/«burro senza glutine»/) });
  });

  it('senza quantità si chiede quanto è arrivato, e la risposta resta senza ordine', () => {
    for (const said of ['il burro è arrivato senza ordine', 'burro senza ordine']) {
      const [o] = run(said);
      expect(o, said).toMatchObject({ type: 'ask', pending: { field: 'arrival_amount', frame: { kind: 'arrival', ingredientId: 'i-burro', orderId: null, withoutOrder: true } } });
      if (o.type !== 'ask') return;
      const answered = answerPending(o.pending, '3 kg', CTX);
      expect(answered?.type === 'write' && answered.draft, said).toEqual(loose('i-burro', 3, 'kg'));
    }
  });

  it('fornitore e lotto detti restano nel carico', () => {
    expect(writes(run('registra 2 kg di farina senza ordine da Molino Verdi'))[0]?.draft).toEqual(loose('i-farina', 2, 'kg', { supplierId: 's-molino' }));
    expect(writes(run('sono arrivati 2 kg di farina senza ordine lotto L-12'))[0]?.draft).toEqual(loose('i-farina', 2, 'kg', { lotNumber: 'L-12' }));
  });

  it('più prodotti e un solo «senza ordine»: tutti, o solo l\'ultimo? Non si indovina, una cosa alla volta', () => {
    for (const said of ['sono arrivati 2 kg di farina e 3 kg di burro senza ordine', '2 kg di farina e 3 kg di burro senza ordine']) {
      const out = run(said);
      expect(kinds(out), said).toEqual(['unknown']);
      expect(out[0], said).toMatchObject({ explained: true, said: expect.stringMatching(/^Una cosa alla volta/) });
    }
    // Scritti a parte, ciascuno va nel suo ricevimento senza ordine.
    const apart = run('2 kg di farina senza ordine. 3 kg di burro senza ordine');
    expect(writes(apart).map((o) => o.draft)).toEqual([loose('i-farina', 2, 'kg'), loose('i-burro', 3, 'kg')]);
  });

  it('nome ambiguo: si sceglie fra gli ingredienti esistenti, e la scelta resta senza ordine', () => {
    const two = {
      ...CTX,
      catalog: {
        ...CTX.catalog,
        ingredients: [
          ...CTX.catalog.ingredients,
          { id: 'i-ciocc-f', name: 'Cioccolato fondente', unit: 'kg' as const, supplierId: null, unitPrice: 9 },
          { id: 'i-ciocc-b', name: 'Cioccolato bianco', unit: 'kg' as const, supplierId: null, unitPrice: 10 },
        ],
      },
    };
    const [o] = interpret('registra 2 kg di cioccolato senza ordine', two);
    expect(o.type).toBe('choice');
    if (o.type !== 'choice') return;
    expect(o.options.map((x) => x.label)).toEqual(['Cioccolato fondente', 'Cioccolato bianco']);
    expect(o.options.map((x) => x.frame)).toEqual([
      expect.objectContaining({ kind: 'arrival', ingredientId: 'i-ciocc-f', orderId: null, withoutOrder: true, received: { amount: 2, unit: 'kg' } }),
      expect.objectContaining({ kind: 'arrival', ingredientId: 'i-ciocc-b', orderId: null, withoutOrder: true, received: { amount: 2, unit: 'kg' } }),
    ]);
  });

  it('senza prodotto: è comunque un arrivo senza ordine e si chiede quale prodotto, mai l\'ordine intero', () => {
    const [bare] = run('2 kg senza ordine');
    expect(bare).toMatchObject({
      type: 'ask', question: 'Quale prodotto è arrivato senza ordine (2 kg)? Scrivimi il nome com\'è nel catalogo.',
      pending: { field: 'arrival_amount', frame: { kind: 'arrival', ingredientId: null, orderId: null, withoutOrder: true, received: { amount: 2, unit: 'kg' } } },
    });
    if (bare.type !== 'ask') return;
    // Il nome da solo completa la domanda: la quantità detta prima resta, sempre senza ordine.
    expect((answerPending(bare.pending, 'burro', CTX) as Extract<Outcome, { type: 'write' }> | null)?.draft).toEqual(loose('i-burro', 2, 'kg'));
    // «tutto» parla di un ordine: senza ordine non si registra il residuo di un ordine.
    const [all] = run('è arrivato tutto senza ordine');
    expect(all).toMatchObject({ type: 'ask', pending: { field: 'arrival_amount', frame: { kind: 'arrival', orderId: null, withoutOrder: true } } });
  });

  it('«sull\'ordine» e «senza ordine» nello stesso arrivo: non si indovina quale va dove, una cosa alla volta', () => {
    for (const said of [
      'sono arrivati 8 kg di farina sull\'ordine e 2 kg senza ordine', 'sono arrivati 8 kg sull\'ordine e 2 senza ordine',
      'registra 2 kg di farina senza ordine e 3 kg di burro sull\'ordine',
    ]) {
      const out = run(said);
      expect(kinds(out), said).toEqual(['unknown']);
      expect(out[0], said).toMatchObject({ explained: true, said: expect.stringMatching(/^Una cosa alla volta/) });
    }
  });

  it('la riga del sito ricopiata a domanda chiusa: «registra la merce in più in un ricevimento senza ordine»', () => {
    // Con prodotto e quantità: il ricevimento senza ordine.
    for (const said of [
      'registra 2 kg di farina in un ricevimento senza ordine', 'registra la merce in più in un ricevimento senza ordine: 2 kg di farina',
      'carica 2 kg di farina in un ricevimento senza ordine', 'ricevimento senza ordine: 2 kg di farina',
    ]) {
      expect(writes(run(said))[0]?.draft, said).toEqual(loose('i-farina', 2, 'kg'));
    }
    // Da sola: la domanda di sempre; la risposta con il prodotto va nel ricevimento senza ordine.
    for (const said of ['registra la merce in più in un ricevimento senza ordine', 'registrala in un ricevimento senza ordine', 'carica la merce senza ordine']) {
      const [o] = run(said);
      expect(o, said).toMatchObject({ type: 'ask', pending: { field: 'arrival_amount', frame: { kind: 'arrival', ingredientId: null, orderId: null, withoutOrder: true } } });
      if (o.type !== 'ask') return;
      const answered = answerPending(o.pending, '2 kg di farina', CTX);
      expect(answered?.type === 'write' && answered.draft, said).toEqual(loose('i-farina', 2, 'kg'));
      expect(o.question, said).toBe('Quale prodotto è arrivato senza ordine? Scrivimi il nome com\'è nel catalogo e la quantità.');
      // Solo la quantità: si richiede il prodotto (domanda aperta, sempre senza ordine), mai un ordine.
      const bare = answerPending(o.pending, '2 kg', CTX);
      expect(bare, said).toMatchObject({
        type: 'ask', question: 'Quale prodotto è arrivato senza ordine (2 kg)? Scrivimi il nome com\'è nel catalogo.',
        pending: { field: 'arrival_amount', frame: { ingredientId: null, orderId: null, withoutOrder: true, received: { amount: 2, unit: 'kg' } } },
      });
      if (bare?.type !== 'ask') return;
      expect((answerPending(bare.pending, 'farina', CTX) as Extract<Outcome, { type: 'write' }> | null)?.draft, said).toEqual(loose('i-farina', 2, 'kg'));
      // Una richiesta per conto suo non è la risposta.
      expect(answerPending(o.pending, 'da ordinare: 2 kg di farina', CTX), said).toBeNull();
    }
    // «senza ordine» da solo, o in una domanda, resta lo stato degli ordini.
    for (const said of ['senza ordine', 'registra la merce in più in un ricevimento senza ordine?']) {
      expect(run(said), said).toEqual([{ type: 'read', draft: { actionId: 'orders.status', payload: { supplierId: null } } }]);
    }
  });

  it('un arrivo ancora senza prodotto prende il prodotto detto nella risposta (uno solo)', () => {
    const [o] = run('è arrivata la merce');
    expect(o).toMatchObject({ type: 'ask', pending: { field: 'arrival_amount', frame: { kind: 'arrival', ingredientId: null } } });
    if (o.type !== 'ask') return;
    expect(answerPending(o.pending, '2 kg di farina', CTX)).toMatchObject({
      type: 'write', draft: { actionId: 'receipts.record', payload: { ingredientProductId: 'i-farina', receivedQty: 2, unit: 'kg' } },
    });
    const [boxes] = run('sono arrivati 3 cartoni');
    if (boxes.type !== 'ask') throw new Error(`attesa la domanda sui cartoni: ${boxes.type}`);
    expect(answerPending(boxes.pending, '20 kg di farina', CTX)).toMatchObject({
      type: 'write', draft: { actionId: 'receipts.record', payload: { ingredientProductId: 'i-farina', receivedQty: 20, unit: 'kg' } },
    });
  });

  it('gli esempi della risposta «Una cosa alla volta», ricopiati, fanno ciò che promettono', () => {
    for (const said of ['sono arrivati 8 kg di farina sull\'ordine e 2 kg senza ordine', 'sono arrivati 5 uova sull\'ordine e 2 senza ordine']) {
      const [o] = run(said);
      if (o.type !== 'unknown') throw new Error(`atteso «Una cosa alla volta»: ${o.type}`);
      const examples = [...o.said.matchAll(/«([^»]+)»/gu)].map((m) => m[1]);
      expect(examples, said).toHaveLength(2);
      const [onOrder, loose] = examples;
      expect(writes(run(onOrder))[0]?.draft.actionId, onOrder).toBe('receipts.record');
      expect(writes(run(loose))[0]?.draft.actionId, loose).toBe('receipts.record_without_order');
    }
    expect(writes(run('2 kg di farina 00 senza ordine'))[0]?.draft).toEqual(loose('i-farina', 2, 'kg'));
    expect(writes(run('sono arrivati 8 kg di farina 00'))[0]?.draft).toMatchObject({ actionId: 'receipts.record', payload: { ingredientProductId: 'i-farina', receivedQty: 8 } });
  });

  it('le altre letture di «ordine» non cambiano', () => {
    const actionOf = (said: string) => {
      const [o] = run(said);
      return o.type === 'write' || o.type === 'read' ? o.draft.actionId : o.type;
    };
    expect(actionOf('ordina 2 kg di farina')).toBe('orders.draft_create');
    expect(actionOf('da ordinare: 2 kg di farina')).toBe('orders.draft_create');
    expect(actionOf('Prepara l\'ordine per Bianchi, 10 kg di burro')).toBe('orders.draft_create');
    // Un ordine chiesto o mosso resta agli ordini anche con «senza ordine» nella frase.
    expect(actionOf('ordina 2 kg di farina senza ordine')).toBe('orders.draft_create');
    expect(actionOf('Prepara l\'ordine per Bianchi, 10 kg di burro senza ordine')).toBe('orders.draft_create');
    expect(actionOf('invia l\'ordine a Bianchi')).toBe('orders.send');
    expect(actionOf('annulla l\'ordine di Molino')).toBe('orders.cancel');
    expect(run('com\'è l\'ordine di Molino?')[0]).toEqual({ type: 'read', draft: { actionId: 'orders.status', payload: { supplierId: 's-molino' } } });
    expect(actionOf('a che punto sono gli ordini?')).toBe('orders.status');
    expect(actionOf('cosa devo ordinare?')).toBe('inventory.low_stock');
    // Una domanda con «senza ordine» resta una domanda, non una registrazione.
    expect(run('è arrivata la farina senza ordine?')).toEqual([{ type: 'read', draft: { actionId: 'orders.status', payload: { supplierId: null } } }]);
    // L'arrivo senza «senza ordine» resta sull'ordine; il prodotto con la sola quantità resta la scelta conteggio/arrivo.
    expect(actionOf('Sono arrivati 8 kg di mandorle')).toBe('receipts.record');
    expect(actionOf('sono arrivati 2 kg di farina')).toBe('receipts.record');
    expect(actionOf('registra 2 kg di farina')).toBe('choice');
  });
});
