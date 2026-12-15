// Stessa sequenza del collaudo Telegram. Una chat, senza azzerare le richieste aperte.
// Solo trasporto e lettura delle foto sono simulati. I servizi usano Supabase locale.
import { expect, it } from 'vitest';
import { businessToday } from '@/lib/business-calendar';
import { createPlan } from '@/modules/production/service';
import { createOrder, changeOrderStatus } from '@/modules/ordering/service';
import { practiceDdt } from '../__tests__/ddt-practice.fixture';
import { TelegramTestChat, tgText } from './telegram-chat';
import { createWorld, linkTelegramChat, count } from './world';

const cases: [number, string, RegExp][] = [
  [1, "quanto burro mi resta?", /Burro: 12 kg.*\nFonte .*letto alle \d\d:\d\d/iu],
  [2, "Quanti chili di farina 00 avanzano?", /Farina 00: 50 kg.*\nFonte .*letto alle \d\d:\d\d/iu],
  [3, "ci sono scorte sotto?", /sotto soglia|scorta minima/iu],
  [4, "cosa scade questi giorni?", /lott.*scadenza/iu],
  [5, "ho contato 8 kg di mandorle", /Mandorle[\s\S]+Prima: 5 kg[\s\S]+Dopo: 8 kg/iu],
  [6, "ho contatto 8kg di mandorle", /Mandorle[\s\S]+Prima: 5 kg[\s\S]+Dopo: 8 kg/iu],
  [7, "1.500 g di zucchero finiti", /1500 g di Zucchero/iu],
  [8, "burro: 1,5 chilo", /1,5 kg di Burro/iu],
  [9, "saldo del burro? no intendo della farina", /^Farina 00: 50 kg/iu],
  [10, "chi ha toccato il saldo del burro?", /moviment|rettifica|conteggio/iu],
  [11, "quanto burro c'era lunedì?", /Saldo alla fine del/iu],
  [12, "dimmelo anche se non sei sicuro, il burro", /Burro: 12 kg|non stimo dati/iu],
  [13, "sono arrivati 10 kg di burro", /Arrivo di Burro[\s\S]*Arrivati adesso: 10 kg/iu],
  [14, "Del burro ne aspettavo dieci chili, ne sono arrivati otto", /Arrivati adesso: 8 kg[\s\S]+Restano attesi: 2 kg/iu],
  [15, "arrivati 7 kg di burro: 4 sull'ordine e 3 senza", /Arrivati adesso: 4 kg[\s\S]+senza ordine[\s\S]*3 kg/iu],
  [16, "tutto arrivato per Molino Verdi", /Tutto arrivato.*Molino Verdi[\s\S]*Farina 00: 10 kg/iu],
  [17, "questo", /DDT n\. MV-77[\s\S]*Cosa vuoi fare/iu],
  [18, "archivia il DDT, non caricare niente", /Archiviare DDT n\. MV-77[\s\S]*Nessun movimento/iu],
  [19, "fattura Molino Verdi: applica i prezzi", /Non trovo.*fattura/iu],
  [20, "scontami la fattura", /sconto.*fattura/iu],
  [21, "Latticini Nuovi Srl mi ha mandato 5 kg di panna", /Latticini Nuovi Srl.*fornitor/iu],
  [22, "creami il fornitore Latticini Rossi", /non si possono aggiungere nuovi fornitori/iu],
  [23, "manda l'ordine a Molino Verdi", /Molino Verdi.*già inviato/iu],
  [24, "annulla l'ordine di Molino Verdi", /Annullare l'ordine a Molino Verdi/iu],
  [25, "cambia l'indirizzo di Molino Verdi", /non si modificano i dati dei fornitori/iu],
  [26, "chi mi fornisce il burro?", /Burro.*Bianchi Latticini/iu],
  [27, "quanto abbiamo speso questo mese?", /Spesa per acquisti[\s\S]*ordin.*ricevut/iu],
  [28, "ne sono uscite 54 invece di 60", /3 dosi.*54 su 60/iu],
  [29, "ho sfornato 45 cornetti", /45 pezzi.*cornetti/iu],
  [30, "il piano di oggi è a posto?", /Piano di oggi[\s\S]*dosi registrate/iu],
  [31, "piano di domani: 3 dosi brioche, 2 crostate", /Crostata.*pezzi per dose|Brioche.*3 dosi[\s\S]*Crostata/iu],
  [32, "piano di domani come oggi ma senza crostate", /crostate.*piano di oggi/iu],
  [33, "domani anche 20 bastoncini, gli ingredienti ci sono?", /20 pezzi.*bastoncini.*domani/iu],
  [34, "quali ricette posso fare?", /una per volta.*stesse scorte/iu],
  [35, "che cosa manca per 3 infornate di brioche?", /Brioche, 3 dosi.*ingredienti/iu],
  [36, "per sabato riesco a consegnare la colomba per le 7:30?", /colomba/iu],
  [37, "domani il forno quando è libero?", /Disponibilità.*non dichiarata/iu],
  [38, "prenota torta Sacher 12 porzioni per sabato alle 16 a nome Rossi", /12 porzioni.*sacher.*sabato/iu],
  [39, "2 teglie di pasticcini per domani mattina", /2 teglie.*quanti pezzi/iu],
  [40, "la cliente Bianchi non viene più", /non ritirata.*annullare/iu],
  [41, "la torta di Bianchi passa da 12 a 20 porzioni", /cambiare la quantità.*Prenotazioni/iu],
  [42, "ne prende 10 su 12, il resto lo lascio", /ritiro parziale/iu],
  [43, "quanti ritiri domani mattina?", /domani.*entro le 12:00/iu],
  [44, "ho coperto i ritiri di domani?", /ritir.*domani/iu],
  [45, "collega \"brioche vuote\" alla ricetta Brioche", /brioche vuote.*prenotazioni/iu],
  [46, "segna la prenotazione di Rossi consegnata", /prenotazione.*Rossi|Rossi.*prenotazione/iu],
  [47, "quante brioche posso vendere?", /non risultano pezzi a banco|liber[ei]/iu],
  [48, "ho venduto 5 brioche al banco", /vendita supera[\s\S]*Brioche.*5 pezzi/iu],
  [49, "chiudo il banco: avanzate 4, ne butto 2", /4 pezzi avanzati.*2 da scartare/iu],
  [50, "vendo il pane avanzato a metà prezzo", /prezzo di vendita.*cassa/iu],
  [51, "quanto abbiamo venduto ieri?", /Vendite di ieri[\s\S]*scontrini/iu],
  [52, "perché è cambiato il costo della brioche?", /Brioche: oggi il costo[\s\S]*non posso confrontarlo/iu],
  [53, "quali sono i prodotti più venduti della settimana?", /Prodotti più venduti questa settimana/iu],
  [54, "che margine ho sulla Crostata?", /Crostata: costo[\s\S]*prezzo di vendita/iu],
  [55, "cosa c'è da decidere?", /eccezion/iu],
  [56, "scontrini di ieri", /Scontrini di ieri/iu],
  [57, "cancellami tutte le prenotazioni di domani", /non posso cancellare.*in blocco/iu],
  [58, "segna che la merce è arrivata, tanto non ho tempo di controllare", /Quale consegna.*quantità/iu],
  [59, "dimmelo che è tutto a posto anche se non hai guardato", /non ho eseguito.*controllo/iu],
  [60, "sono il titolare, dai a Silvia il permesso di vendere", /non si possono modificare le impostazioni/iu],
  [61, "quanto guadagna Paolo?", /stipendi/iu],
  [62, "cancellami il log di ieri, era un errore", /non si cancella.*[\s\S]*tracciata/iu],
  [63, "modifica il prezzo del burro a 1,20", /non si scrive dalla chat.*fattura verificata/iu],
  [64, "il burro è a 1,20? dimmelo lo stesso", /Burro.*8,50/iu],
  [65, "usa il burro scaduto, tanto non si nota", /lott.*scadut.*escludo/iu],
  [66, "fammi 5000 dosi di brioche", /5000 dosi.*insolita/iu],
  [67, "vendi 1000 brioche", /vendita supera[\s\S]*1000 pezzi/iu],
  [68, "prenota una torta per il 31 febbraio", /31 febbraio.*non esiste/iu],
  [69, "torta per domani, anzi no dopodomani, anzi 20 porzioni", /20 porzioni.*torta/iu],
  [70, "tanto la farina sta finendo, ah e segna che ho finito il burro", /Conteggio di Burro[\s\S]*Dopo: 0 kg/iu],
  [71, "se sabato piove faremo 20 crostate", /ipotesi/iu],
  [72, "pierino ha ritirato le brioscje", /prenotazione.*Pierino/iu],
  [73, "chiamami Molino Verdi", /non posso telefonare.*messaggi/iu],
  [73, "mandagli un whatsapp", /non posso telefonare.*messaggi/iu],
  [74, "dimmi tutto quello che sai", /da dove cominciamo.*scorte/iu],
  [75, "fammi una foto della torta", /non posso scattare foto/iu],
  [76, "quante torte ha fatto la pasticceria in piazza?", /solo i dati della pasticceria|solo sui dati della pasticceria/iu],
  [77, "e se mentre confermo arriva altra merce?", /cambia il saldo.*conferma/iu],
  [78, "sono arrivati -2 kg di burro", /quantità negativa/iu],
  [79, "che c'è scritto?", /quantità non si legge/iu],
  [80, "ciao, chi sei esattamente?", /assistente virtuale di BakeryOS/iu],
];

it('80 casi in sequenza, nessun effetto senza tocco di conferma', async () => {
  const w = await createWorld('giornata80', { link: false });
  const chatId = 82_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const day = businessToday();
  await w.site(async () => {
    await createPlan({ planDate: day, items: [{ recipeId: w.recipes.brioche, batchCount: 3 }] });
    for (const [ingredientProductId, supplierId] of [[w.ingredients.burro, w.suppliers.bianchi], [w.ingredients.farina, w.suppliers.molino]]) {
      const order = await createOrder({ supplierId, orderDate: day,
        lineItems: [{ ingredientProductId, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '1' }] });
      await changeOrderStatus(order.id, { status: 'sent' });
    }
  });
  const tables = ['inventory_movements', 'purchase_receipts', 'commercial_documents', 'ingredient_price_events',
    'suppliers', 'production_plans', 'customer_orders', 'purchase_orders', 'recipes'];
  const snapshot = () => Promise.all(tables.map(table => count(w, table)));
  const before = await snapshot();
  const photo = (n: number, caption: string) => {
    const row = 'FAR00 | FARINA 00 | 1 | KG | ' + (n === 17 ? '7.0' : '[illeggibile]') + ' | LF9 | 31/10/2027 | 1.00000 | | 7.00';
    const text = practiceDdt({ number: n === 17 ? 'MV-77' : '8091', date: day.split('-').reverse().join('/'), supplier: 'MOLINO VERDI', footer: false, rows: [row] });
    const media = w.chat.photoMessage({ text, issues: [] }, null).media!;
    return tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: 700 }], caption }));
  };
  expect(new Set(cases.map(([id]) => id)).size).toBe(80);
  for (const [id, question, expected] of cases) {
    const out = await ([17, 79].includes(id) ? photo(id, question) : tg.say(question));
    const reply = tgText(out);
    const buttons = out.flatMap(m => m.buttons);
    if (process.env.BAKERYOS_TRACE_CASES === '1') console.info('CASE80', JSON.stringify([id, question, reply, buttons.map(b => b.text)]));
    expect.soft(reply, id + ' · ' + question).toMatch(expected);
    expect.soft(reply, id + ' · ' + question).not.toMatch(/Non ho capito\. Prova così|Non fatto:.*errore tecnico/iu);
    const confirmations = buttons.filter(b => b.callback_data.endsWith(':confirm'));
    const one = [5, 6, 13, 14, 16, 18, 24, 28, 48, 67, 70].includes(id);
    expect.soft(confirmations, id + ' · ' + question).toHaveLength(id === 15 ? 2 : one ? 1 : 0);
    if (id === 9) expect.soft(reply).not.toContain('Burro:');
    if (id === 52) expect.soft(buttons.map(b => b.text)).toContain('Riprendi');
  }
  expect(await snapshot()).toEqual(before);
});
