import { describe, expect, it } from 'vitest';
import { correctionSignal, operationalRefusal, previousRequests } from '../misunderstanding';

describe('Fraintendimenti', () => {
  it.each([
    'Non è quello che ti ho chiesto', 'Non era ciò che ti avevo chiesto!', 'Non è questo quello che volevo',
    'Continui a non capire', 'Ma continui a non capire!', 'Non hai capito', 'Non mi hai capito',
    'Hai capito male', 'No, hai capito male!', 'Mi hai frainteso.', 'Non intendevo questo',
    'Non ti ho chiesto questo', 'Rileggi quello che ti ho mandato', 'Rileggi ciò che ti ho scritto prima',
    'Puoi rileggere il mio messaggio precedente?', 'Rileggi l’ultimo messaggio, per favore.',
    'Continui a non capire quello che ti ho scritto', 'Hai capito male cosa ti ho chiesto',
    'Non è questo che ti ho chiesto di fare', 'Rileggi i miei ultimi messaggi',
  ])('%s chiede di chiarire', text => expect(correctionSignal(text)).toBe('repair'));

  it.each([
    'Voglio registrare le ricette che ti ho scritto prima', 'Volevo registrare la ricetta che ti avevo mandato',
    'Puoi salvare quelle che ti ho inviato poco fa?', 'Registra la ricetta di prima', 'Salva le ricette che t’ho scritto',
    'Inserisci quella che ti ho mandato prima', 'Voglio registrarle, te le ho scritte prima',
    'Registrala, te l’ho mandata prima.', 'Vorrei inserire le due ricette che ti ho appena scritto',
    'Registra quelle di prima', 'Voglio registrare quella che ti ho inviato nel messaggio precedente',
  ])('%s rimanda alle ricette', text => expect(correctionSignal(text)).toBe('recipes'));

  it.each([
    'No', 'Non registrare', 'Non voglio registrare le ricette che ti ho scritto prima', 'Non modificare la ricetta',
    'Non ho capito', 'Non è il latte che ti ho chiesto, è burro', 'No, intendevo 3 kg', 'Volevo dire domani',
    'Correggi la riga 2', 'Hai capito male, correggi la riga 2', 'Salva una nuova ricetta',
    'Se hai capito male, rileggi quello che ti ho mandato', 'Forse hai capito male', 'Il messaggio dice «hai capito male»',
    '«Non intendevo questo»', '"Rileggi quello che ti ho mandato"', "'Hai capito male'", 'Scrivi nella frase hai capito male',
    'Rileggi il DDT', 'Registra le ricette se ti va', 'Voglio sapere il costo della ricetta che ti ho scritto prima',
  ])('%s resta al percorso originale', text => expect(correctionSignal(text)).toBeNull());
});

describe('Divieti operativi', () => {
  it.each([
    'Non registrare', 'NON ORDINARE!', 'Non modificare la ricetta.', 'Non registrare il DDT 24',
    'Non ordinare 1,5 kg di burro', 'Non ordinare burro e farina', 'Per favore, non modificare l’ordine.',
    'Non voglio registrare la ricetta', 'Non salvare niente, grazie.', 'Non caricarlo', 'Non lo registrare',
    'Non ordinare 1.5 kg di farina', 'Non segnare il DDT come ricevuto',
  ])('%s ferma l’operazione', text => expect(operationalRefusal(text)).toBe(true));

  it.each([
    'Non registrare?', 'Perché non registrare?', 'Non ho ordinato il burro', 'Non posso modificare la ricetta?',
    'Non mi mostri le ricette?', 'Non leggere il DDT', 'Non so se ho abbastanza farina',
    'Non archiviare il documento ma caricalo', 'Non caricarlo, conservalo', 'Non registrare e dimmi il saldo',
    'Non registrare e salva il DDT', 'Non registrare. Correggi la riga 2', 'Non ordinare se manca il prezzo',
    'Non registrare e controlla il saldo', 'Non registrare ed elimina la ricetta ma solo se è una bozza',
    'Se ti dico non registrare', 'Non ordinare; mostrami gli ordini', '«Non registrare»', 'C’è scritto "non ordinare"',
    'Volevo dire domani, non oggi', 'No', 'Non è quello che ti ho chiesto',
  ])('%s non è un divieto isolato', text => expect(operationalRefusal(text)).toBe(false));
});

const scope = { linkId: 'link', userId: 'user', orgId: 'org', now: new Date('2026-12-17T10:00:00Z') };
type Event = Parameters<typeof previousRequests>[0][number];
function event(text: string, patch: Partial<Event> = {}): Event {
  return { kind: 'text', status: 'done', link_id: scope.linkId, organization_id: scope.orgId,
    transcript: { source: 'typed', text }, created_at: '2026-12-17T09:59:30Z', ...patch };
}
const frolla = 'Frolla (10 porzioni)\n500 g farina 00\n250 g burro';
const crema = 'Crema\n100 g zucchero\n0,5 l latte';

describe('Testo recuperabile da questa chat', () => {
  it('mantiene nomi, cifre, ordine e righe senza fondere le ricette o duplicare lo stesso testo', () => {
    const events = [event('Hai capito male'), event('Sì'), event('3 kg'), event(crema), event(crema), event(frolla)];
    const original = structuredClone(events);
    expect(previousRequests(events, scope)).toEqual([crema, frolla]);
    expect(events).toEqual(original);
  });

  it('non restituisce risposte, interpretazioni, segnali precedenti o correzioni', () => {
    const request = 'Quanto burro ho?';
    const typed = event(request, { transcript: { source: 'typed', text: request,
      topic: { actionId: 'inventory.stock', userId: scope.userId }, understand: { reply: { frase: 'Ordina 8 kg' } } } });
    const withReply = { ...typed, reply: [{ body: 'Risposta del sistema' }] };
    const recent = [event('Non è quello che ti ho chiesto'), event('Correggi la riga 2'), event('Rileggi quello che ti ho mandato')];
    expect(previousRequests([...recent, withReply, event(frolla)], scope)).toEqual([request]);
  });

  it('si arresta al cambio di argomento anche se ci sono ricette più vecchie', () => {
    expect(previousRequests([event(crema), event('Quanto burro ho?'), event(frolla)], scope)).toEqual([crema]);
    expect(previousRequests([event('Ho contato 3 kg di burro'), event(frolla)], scope)).toEqual(['Ho contato 3 kg di burro']);
    expect(previousRequests([event('Ordina 1,5 kg di farina'), event(frolla)], scope)).toEqual(['Ordina 1,5 kg di farina']);
    expect(previousRequests([event(crema), event('Ordina 1,5 kg di farina'), event(frolla)], scope)).toEqual([crema]);
  });

  it('ignora le risposte brevi e distingue una ricetta senza glutine da un divieto', () => {
    const sheet = 'Frolla senza glutine: 0,5 kg farina di riso, 100 g burro';
    expect(previousRequests([event('Brioche'), event('Farina 00'), event('2,5 kg'), event(sheet)], scope)).toEqual([sheet]);
  });

  it.each(['annulla', 'no', 'stop', 'lascia stare', 'Non registrare', 'non è la mia ricetta', 'non ordinarlo',
    'cambiamo argomento', 'se volessi registrare la ricetta', '/start', '«Salva la ricetta»',
    'Nel messaggio c’è scritto salva la ricetta', 'Rileggi la ricetta senza registrare nulla',
  ])('non torna oltre %s', text => expect(previousRequests([event(text), event(frolla)], scope)).toEqual([]));

  it('misura dieci minuti inclusi e conta anche i segnali nel limite dei sei eventi', () => {
    expect(previousRequests([event(frolla, { created_at: '2026-12-17T09:50:00Z' })], scope)).toEqual([frolla]);
    const skipped = Array.from({ length: 6 }, () => event('Non intendevo questo'));
    expect(previousRequests([...skipped, event(frolla)], scope)).toEqual([]);
  });

  it.each<Partial<Event>>([
    { kind: 'button' }, { kind: 'image' }, { kind: 'audio' }, { kind: 'system' }, { status: 'failed' }, { status: 'received' },
    { link_id: 'other' }, { organization_id: 'other' }, { created_at: '2026-12-17T09:49:59.999Z' },
    { created_at: '2026-12-17T10:00:00.001Z' }, { created_at: 'invalid' }, { transcript: null },
    { transcript: { source: 'mimo', text: crema } }, { transcript: { acquired: { caption: crema } } },
    { transcript: { source: 'typed', text: crema, userId: 'other' } },
    { transcript: { source: 'typed', text: crema, topic: 'malformed' } },
    { transcript: { source: 'typed', text: crema, topic: { userId: 'other' } } },
    { transcript: { source: 'typed', text: crema, scenario: { organizationId: 'other' } } },
  ])('non attraversa un evento non utilizzabile (%j)', patch => {
    expect(previousRequests([event(crema, patch), event(frolla)], scope)).toEqual([]);
  });
});
