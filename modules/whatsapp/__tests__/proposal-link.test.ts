import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proposalMessage } from '../render';
import { practiceLink, receiptDestination } from '../site-link';
import { readLinkedProposal } from '../site';

const db = vi.hoisted(() => ({ read: vi.fn(), session: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('../repository', () => ({ getProposal: db.read }));
vi.mock('@/modules/identity/service', () => ({ requireSession: db.session }));
vi.mock('../catalog', () => ({}));
vi.mock('../settle', () => ({ UNCERTAIN: 'Esito non verificabile' }));

const id = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const base = 'https://laboratorio.example.test';
const row = {
  id, user_id: 'persona', organization_id: 'laboratorio', kind: 'write', action_id: 'bookings.create',
  status: 'open', revision: 3, expires_at: '2099-01-01T10:00:00Z', link_id: 'telegram',
  payload: { title: 'Ritiro di Luca', lines: ['4 brioche'], notes: ['Domani alle 10'], confirmLabel: 'Crea prenotazione' },
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', base + '/');
  db.session.mockResolvedValue({ userId: 'persona', organizationId: 'laboratorio', role: 'baker' });
  db.read.mockResolvedValue(row);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe('Telegram e sito condividono la stessa proposta', () => {
  const args = { proposalId: id, revision: 3, ...row.payload, canFix: true, actionId: row.action_id };
  it('solo id e revisione nel link. I pulsanti restano gli stessi', () => {
    const tg = proposalMessage({ ...args, channel: 'telegram' });
    const web = proposalMessage({ ...args, channel: 'web' });
    expect(tg.body).toBe(web.body + '\nApri lo stesso riepilogo nell’app · ' + base + '/activity?coda=oggi&proposta=' + id + '&revisione=3');
    expect({ ...tg, body: '' }).toEqual({ ...web, body: '' });
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    expect(proposalMessage({ ...args, channel: 'telegram' })).toEqual(web);
  });
  it('foto originale da archiviare e pratica già aperta hanno conferme diverse', () => {
    const media = { ...args, channel: 'telegram' as const, hasSource: true };
    const archive = proposalMessage({ ...media, actionId: 'documents.archive_source' });
    expect(archive.body).toContain('Conferma qui');
    expect(archive.body).not.toContain('/activity');
    expect(proposalMessage({ ...media, actionId: 'receipts.practice' }).body).toContain('/activity');
  });
  it('legge riepilogo, note e revisione di adesso, anche dopo un cambio di ruolo', async () => {
    expect(await readLinkedProposal(id, '3')).toMatchObject({ kind: 'open', proposal: row.payload, changed: false, canWrite: true });
    db.session.mockResolvedValueOnce({ userId: 'persona', organizationId: 'laboratorio', role: 'viewer' });
    expect(await readLinkedProposal(id, '2')).toMatchObject({ kind: 'open', proposal: { revision: 3 }, changed: true, canWrite: false });
  });
  it('parametri ripetuti o malformati non avviano una ricerca', async () => {
    for (const bad of [null, 'oggi', [id], id + '?stato=applied']) {
      expect(await readLinkedProposal(bad, '3')).toMatchObject({ kind: 'notice' });
      expect(await readLinkedProposal(id, bad)).toMatchObject({ kind: 'notice' });
    }
    expect(db.read).not.toHaveBeenCalled();
  });
  it('una proposta altrui o di un’altra azienda equivale a una riga assente, anche dopo la conferma', async () => {
    db.read.mockResolvedValueOnce(null);
    const missing = await readLinkedProposal(id, '3');
    for (const patch of [{ user_id: 'collega' }, { organization_id: 'altro' }, { kind: 'choice' }]) {
      db.read.mockResolvedValueOnce({ ...row, ...patch, status: 'applied', receipt: { lines: ['Privato'] } });
      expect(await readLinkedProposal(id, '3')).toEqual(missing);
    }
  });
  it('un guasto di lettura non viene scambiato per una riga assente', async () => {
    db.read.mockRejectedValueOnce(new Error('errore di lettura'));
    await expect(readLinkedProposal(id, '3')).rejects.toThrow('errore di lettura');
  });
  it('distingue ricevuta, operazione da verificare, scadenza, correzione e revoca', async () => {
    db.read.mockResolvedValueOnce({ ...row, status: 'applied', receipt: { lines: ['Ritiro di Luca confermato'] } });
    expect(await readLinkedProposal(id, '2')).toMatchObject({ kind: 'receipt', lines: expect.arrayContaining(['Ritiro di Luca confermato']) });
    db.read.mockResolvedValueOnce({ ...row, status: 'applying', expires_at: '2000-01-01' });
    expect(await readLinkedProposal(id, '3')).toMatchObject({ kind: 'open', proposal: { status: 'applying' } });
    for (const patch of [{ expires_at: '2000-01-01' }, { pending: { field: 'fix' } }, { status: 'revoked' }, { status: 'cancelled' }]) {
      db.read.mockResolvedValueOnce({ ...row, ...patch });
      expect(await readLinkedProposal(id, '3')).toMatchObject({ kind: 'notice' });
    }
    db.read.mockResolvedValueOnce({ ...row, status: 'failed', error: 'Esito non verificato' });
    expect(await readLinkedProposal(id, '3')).toEqual({ kind: 'notice', lines: ['Esito non verificabile'] });
  });
});

describe('destinazioni nel riepilogo e nella ricevuta', () => {
  it('sceglie il singolo DDT anche in un ricevimento con più pratiche', () => {
    const url = practiceLink(id, documentId);
    const href = '/receipts/' + id + '?ddt=' + documentId + '#pratica-in-chat';
    expect(url).toBe(base + href);
    expect(receiptDestination('Pratica chiusa. ' + url)).toMatchObject({ prefix: 'Pratica chiusa.', href });
  });
  it('apre solo rotte interne note e conserva i parametri delle pesate', () => {
    for (const path of ['/documents/' + id, '/customers/' + id, '/customers/quotes/' + id, '/sales/new?ordine=' + id, '/production/' + id,
      '/production?registra=1&recipe=' + id + '&dosi=3.5&ottenuti=70&invio=' + documentId + '#registra']) {
      expect(receiptDestination(base + path)?.href).toBe(path);
      expect(receiptDestination(base + path + '&extra=1')).toBeNull();
    }
    for (const path of ['//example.org/customers/' + id, '/documents/../' + id, '/admin/' + id, '/receipts/' + id + '#altro']) {
      expect(receiptDestination(base + path)).toBeNull();
    }
  });
});
