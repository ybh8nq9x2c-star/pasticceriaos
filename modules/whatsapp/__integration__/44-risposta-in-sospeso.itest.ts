// Una domanda aperta («Quante dosi di Crostata?») prende come risposta solo ciò che risponde a LEI. Un messaggio che
// nomina un'altra ricetta è una richiesta nuova: prima diventava la risposta (11/12: «nove dosi di torta al
// cioccolato» → «Biscotti di Frolla · 9 dosi»; 6/12: «ho sfornato 2 croissant e 5 torte» → torta 2 infornate).
import { beforeAll, describe, expect, it } from 'vitest';
import { body, createWorld, titleId, verbId, type World } from './world';

let w: World;
beforeAll(async () => {
  w = await createWorld('sospeso');
  // Due ricette senza pezzi per dose: per entrambe la chat chiede «Quante dosi?».
  const { error } = await w.db.from('recipes').update({ yield_quantity: null }).eq('id', w.recipes.cornetti);
  if (error) throw new Error(error.message);
});

const cancelAll = async () => {
  await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
};

describe('domanda in sospeso e messaggio nuovo', () => {
  const booking = 'Prenota 4 brioche per Luca Prova domani alle 10';

  it('alla conferma della chiusura non resta una seconda domanda sugli avanzi', async () => {
    await cancelAll();
    const close = await w.chat.say('Chiudo il banco. Ho contato 6 brioche, ne butto 2 e ne conservo 4');
    expect(body(close)).not.toMatch(/quanti pezzi sono avanzati/iu);
    const saved = await w.chat.tap(verbId(close, 'confirm'));
    expect(body(saved)).toMatch(/contati 6 · scartati 2 · restano a banco 4/iu);
    const remaining = await w.db.from('whatsapp_proposals').select('action_id')
      .eq('organization_id', w.orgId).eq('status', 'open');
    expect(remaining.data).toEqual([]);
    const next = await w.chat.say(booking);
    expect(body(next)).toMatch(/Prenotazione di Luca Prova[\s\S]+10:00[\s\S]+4 Brioche/iu);
    expect(body(next)).not.toMatch(/avanzi|avanzati|conservi/iu);
  });

  it('una lettura lascia aperta la chiusura, una nuova prenotazione supera i vecchi pulsanti', async () => {
    await cancelAll();
    await w.chat.say('Chiusura del banco');
    expect(body(await w.chat.say('Quanto burro ho?'))).toMatch(/Burro/iu);
    const destination = await w.chat.say('3 brioche');
    const old = titleId(destination, 'Li butto');
    const next = await w.chat.say(booking);
    expect(body(next)).toMatch(/Prenotazione di Luca Prova/iu);
    const stale = await w.chat.tap(old);
    expect(body(stale)).toMatch(/superat/iu);
    const remaining = await w.db.from('whatsapp_proposals').select('action_id')
      .eq('organization_id', w.orgId).eq('status', 'open');
    expect(remaining.data).toEqual([{ action_id: 'bookings.create' }]);
  });

  it('un piano nuovo con un\'altra ricetta non risponde alla domanda aperta', async () => {
    await cancelAll();
    const q = await w.chat.say('domani 2 crostate e 3 cornetti vuoti');
    expect(body(q)).toMatch(/Crostata[\s\S]*quante dosi\?/iu);
    const next = await w.chat.say('per il piano di domani vorrei fare nove dosi di brioche');
    console.info(`\n── nuovo ──\n${body(next)}\n──`);
    expect(body(next)).not.toMatch(/Crostata · 9|Cornetti vuoti · 9/u);
    expect(body(next)).toMatch(/Brioche · 9 dos/u);
  });

  it('«ho sfornato 2 crostate e 5 cornetti» non risponde «2» alla domanda sui cornetti', async () => {
    await cancelAll();
    await w.chat.say('domani 2 crostate e 5 cornetti vuoti');
    const second = await w.chat.say('1');
    expect(body(second)).toMatch(/Cornetti vuoti[\s\S]*quante dosi\?/iu);
    const next = await w.chat.say('ho sfornato 2 crostate e 5 cornetti vuoti');
    console.info(`\n── sfornato ──\n${body(next)}\n──`);
    expect(body(next)).not.toMatch(/Cornetti vuoti · 2 dos/u);
    expect(body(next)).not.toMatch(/Piano di domani/u);
  });

  it('la risposta alla domanda resta valida: «2», «2 dosi», «2 dosi di crostata»', async () => {
    for (const reply of ['2', '2 dosi', '2 dosi di crostata']) {
      await cancelAll();
      await w.chat.say('domani 3 crostate');
      const done = await w.chat.say(reply);
      expect(body(done), reply).toMatch(/Crostata · 2 dosi/u);
    }
  });

  it('«0» toglie la ricetta chiesta e tiene le altre', async () => {
    await cancelAll();
    await w.chat.say('domani 2 crostate e 5 cornetti vuoti');
    await w.chat.say('1');
    const done = await w.chat.say('0');
    console.info(`\n── zero ──\n${body(done)}\n──`);
    expect(body(done)).toMatch(/Crostata · 1 dose/u);
    expect(body(done)).not.toMatch(/Cornetti vuoti ·/u);
  });

  it('due domande da un solo messaggio: una alla volta, la risposta va a quella mostrata', async () => {
    await cancelAll();
    const first = await w.chat.say('ho buttato della farina. ho contato il burro');
    console.info(`\n── due domande ──\n${body(first)}\n──`);
    expect(body(first)).toMatch(/Farina 00/u);
    expect(body(first)).not.toMatch(/Burro/u);
    expect(body(first)).toMatch(/Poi un'altra domanda\./u);
    const second = await w.chat.say('2 kg');
    console.info(`\n── dopo la prima ──\n${body(second)}\n──`);
    expect(body(second)).toMatch(/Farina 00[\s\S]*2\s?kg/u);
    expect(body(second)).toMatch(/Quanto Burro\?/u);
    const third = await w.chat.say('8 kg');
    expect(body(third)).toMatch(/Burro[\s\S]*8\s?kg/u);
    expect(body(third)).not.toMatch(/Farina 00/u);
  });
});
