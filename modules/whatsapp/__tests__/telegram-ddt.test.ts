import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TelegramButton } from '@/modules/agent-capture/telegram';
import type { OutButton, OutMessage } from '../meta';
import { buttonId } from '../render';
import { practiceLink, siteLink } from '../site-link';
import { createTelegramTransport, telegramButtons, telegramHtml } from '../telegram';

const id = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const base = 'https://laboratorio.example.test';
const button = (verb: string, title: string) => ({ id: buttonId(id, 999999, verb), title });
const actions = [button('confirm', 'Registra carico'), button('fix', 'Correggi'), button('cancel', 'Annulla')];
const items = button('items:0', 'Vedi prodotti');
const prices = button('prices:0', 'Vedi prezzi');
const overview = button('overview', 'Torna al riepilogo');
const card = (buttons: OutButton[], body = 'DDT 87') => ({ type: 'buttons' as const, body, buttons });

async function deliver(message: OutMessage) {
  const sent: { html: string; rows?: TelegramButton[][] }[] = [];
  const channel = createTelegramTransport({
    sendHtml: async (_, html, rows) => { sent.push({ html, rows }); return true; },
    download: async () => null,
  }, 42);
  expect(await channel.send({ phone: null, userId: 'telegram:42' }, message)).toBe(true);
  return sent;
}

afterEach(() => vi.unstubAllEnvs());

describe('DDT in Telegram', () => {
  it('affianca i dettagli e lascia la conferma da sola, senza perdere le altre azioni', () => {
    const buttons = [...actions, items, prices];
    const rows = telegramButtons(card(buttons));
    expect(rows.map(row => row.map(b => b.text))).toEqual([
      ['Vedi prodotti', 'Vedi prezzi'], ['Registra carico'], ['Correggi', 'Annulla'],
    ]);
    expect(rows.flat().map(b => b.callback_data).sort()).toEqual(buttons.map(b => b.id).sort());
    expect(telegramButtons(card([items, prices])).map(row => row.map(b => b.text))).toEqual([['Vedi prodotti', 'Vedi prezzi']]);
    expect(telegramButtons(card([actions[0], actions[2], prices])).map(row => row.map(b => b.text)))
      .toEqual([['Vedi prezzi'], ['Registra carico'], ['Annulla']]);
  });

  it('mantiene i due versi di lettura e il ritorno al riepilogo anche alla pagina 999', () => {
    const previous = button('items:997', 'Indietro');
    const next = button('items:999', 'Avanti');
    const rows = telegramButtons(card([previous, next, overview]));
    expect(rows.map(row => row.map(b => b.callback_data))).toEqual([[previous.id, next.id], [overview.id]]);
    for (const b of [...rows.flat(), ...telegramButtons(card([button('prices:999', 'Avanti'), overview])).flat()]) {
      expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64);
    }
    expect(telegramButtons(card([overview]))).toEqual([[{ text: overview.title, callback_data: overview.id }]]);
  });

  it('tiene testo e pulsanti insieme fino a 3900 caratteri e conserva tutto il testo oltre la soglia', async () => {
    const body = 'a'.repeat(3900);
    for (const buttons of [[...actions, items, prices], [button('prices:998', 'Indietro'), overview], [overview]]) {
      const sent = await deliver(card(buttons, body));
      expect(sent).toHaveLength(1);
      expect(sent[0].html).toBe(body);
      expect(sent[0].rows?.flat()).toHaveLength(buttons.length);
    }
    const long = 'a'.repeat(4100);
    const sent = await deliver(card([...actions, items, prices], long));
    expect(sent.slice(0, -1).map(m => m.html).join('')).toBe(long);
    expect(sent.at(-1)?.rows?.flat()).toHaveLength(5);
  });

  it('conserva la tastiera delle fatture e la soglia di 1000 caratteri degli altri messaggi', async () => {
    const buttons = [...actions, button('rows:0', 'Vedi prodotti')];
    const sent = await deliver(card(buttons, 'a'.repeat(1001)));
    expect(sent).toHaveLength(2);
    expect(sent[1].rows?.map(row => row.map(b => b.callback_data))).toEqual(buttons.map(b => [b.id]));
  });

  it('mostra il testo dei soli collegamenti generati per il DDT e protegge le cifre e i nomi del documento', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', base + '/');
    const proposal = siteLink('/activity?coda=oggi&proposta=' + id + '&revisione=999999')!;
    const receipt = practiceLink(id, documentId);
    const plainReceipt = practiceLink(id);
    const document = siteLink('/documents/' + documentId);
    const body = [
      '*DDT <87> & farina*', 'Apri il riepilogo nell’app · ' + proposal,
      'Apri il ricevimento · ' + receipt, 'Apri il ricevimento · ' + plainReceipt, 'Apri il DDT · ' + document,
    ];
    expect(telegramHtml(body.join('\n')).split('\n')).toEqual([
      '<b>DDT &lt;87&gt; &amp; farina</b>',
      '<a href="' + proposal.replaceAll('&', '&amp;') + '">Apri il riepilogo nell’app</a>',
      '<a href="' + receipt + '">Apri il ricevimento</a>',
      '<a href="' + plainReceipt + '">Apri il ricevimento</a>',
      '<a href="' + document + '">Apri il DDT</a>',
    ]);
  });

  it('lascia in chiaro domini estranei, parametri aggiunti, percorsi impropri e righe diverse', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', base);
    const route = '/documents/' + documentId;
    const proposal = siteLink('/activity?coda=oggi&proposta=' + id + '&revisione=1')!;
    const lines = [
      'Apri il DDT · ' + base + '.altro.test' + route, 'Apri il DDT · ' + base + '@altro.test' + route,
      'Apri il DDT · ' + base + route + '"><a href="x">', 'Apri il DDT · ' + base + route + '?extra',
      'Apri il DDT · ' + base + '/altro/..' + route, 'Apri il DDT · ' + base + '/documents/87',
      'Apri il DDT · ' + practiceLink(id), 'Apri il ricevimento · ' + base + route, 'Apri il DDT · ' + proposal,
      'Apri il riepilogo nell’app · ' + proposal + '&altro=1', 'Apri lo stesso riepilogo nell’app · ' + proposal,
      'Nota · Apri il DDT · ' + base + route, 'Apri il DDT · ' + base + route + ' · altro',
    ];
    for (const line of lines) expect(telegramHtml(line)).not.toContain('<a ');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    expect(telegramHtml('Apri il DDT · ' + base + route)).toBe('Apri il DDT · ' + base + route);
  });
});
