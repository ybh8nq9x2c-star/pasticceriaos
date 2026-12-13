// Reduction System · R1 — il contratto condiviso provato sul motore reale e sul
// database locale: identità e ruoli del mittente, una sola conferma fra chat e
// sito, concorrenza sul conteggio, risposta persa e riavvio fra scrittura e
// ricevuta. Il flusso guida è il conteggio di magazzino (inventory.count →
// record_inventory_count, 089), il primo con chiave di comando ed esito persistito.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as inventory from '@/modules/inventory/service';
import { loadCatalog } from '../catalog';
import type { ActionContext } from '../contract';
import { revokeLink } from '../link';
import { applyWrite, previewWrite } from '../registry';
import { cancelFromSite, confirmFromSite, listMyProposals } from '../site';
import { addMember, body, count, createWorld, stockOf, verbId, type Member, type World } from './world';

let w: World;
let other: World;
let baker: Member;
let viewer: Member;
beforeAll(async () => {
  w = await createWorld('r1');
  other = await createWorld('r1x');
  baker = await addMember(w, 'baker');
  viewer = await addMember(w, 'viewer');
});
afterEach(() => { vi.restoreAllMocks(); });

const adjustments = (ingredientId: string) => count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', ingredientId).eq('movement_type', 'manual_adjustment'));
const lastAdjustment = async (ingredientId: string) => {
  const { data, error } = await w.db.from('inventory_movements').select('performed_by, quantity_delta, qty_before, qty_after')
    .eq('organization_id', w.orgId).eq('ingredient_product_id', ingredientId).eq('movement_type', 'manual_adjustment')
    .order('created_at', { ascending: false }).limit(1).single();
  if (error) throw new Error(error.message);
  return data as { performed_by: string; quantity_delta: number; qty_before: number; qty_after: number };
};
const lastProposal = async (userId: string) => {
  const { data, error } = await w.db.from('whatsapp_proposals').select('*').eq('organization_id', w.orgId).eq('user_id', userId)
    .order('created_at', { ascending: false }).limit(1).single();
  if (error) throw new Error(error.message);
  return data as { id: string; revision: number; status: string; request_key: string; receipt: { lines: string[] } | null; payload: Record<string, unknown> };
};
const setRole = async (userId: string, role: 'owner' | 'baker' | 'viewer') => {
  const { error } = await w.db.from('org_members').update({ role }).eq('organization_id', w.orgId).eq('user_id', userId);
  if (error) throw new Error(error.message);
};
const ctxOf = async (userId: string): Promise<ActionContext> => ({
  today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date()), now: new Date(),
  userId, organizationId: w.orgId, catalog: await loadCatalog(), source: null, requestKey: randomUUID(),
});
/** Riporta la giacenza a un valore noto prima di una prova (dal sito, come titolare). */
const setStock = (ingredientId: string, quantity: string, unit = 'kg') =>
  w.site(() => inventory.adjustStockToCount({ ingredientProductId: ingredientId, countedQuantity: quantity, unit })).catch((e: Error) => {
    if (!/già allineato/.test(e.message)) throw e;
  });

describe('identità e ruoli del mittente', () => {
  it('il collaboratore lavora con la PROPRIA identità: il movimento porta il suo nome, non quello del titolare', async () => {
    const out = await baker.chat.say('ho contato 9 kg di mandorle');
    expect(body(out)).toMatch(/Conteggio di Mandorle/);
    const receipt = await baker.chat.tap(verbId(out, 'confirm'));
    expect(body(receipt)).toMatch(/conteggio salvato/);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(9);
    const movement = await lastAdjustment(w.ingredients.mandorle);
    expect(movement.performed_by).toBe(baker.userId);
    expect(movement.performed_by).not.toBe(w.ownerId);
    expect(Number(movement.qty_before)).toBe(5);
    expect(Number(movement.qty_after)).toBe(9);
  });

  it('il viewer consulta senza conferme e non scrive: nessuna proposta, nessun effetto', async () => {
    const read = await viewer.chat.say('quanto burro abbiamo?');
    expect(body(read)).toMatch(/12\s?kg/);
    expect(read.every((m) => m.type === 'text')).toBe(true);
    const before = await count(w, 'whatsapp_proposals', (q) => q.eq('user_id', viewer.userId));
    const write = await viewer.chat.say('ho contato 3 kg di burro');
    expect(body(write)).toMatch(/sola lettura/);
    expect(write.every((m) => m.type === 'text')).toBe(true);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('user_id', viewer.userId))).toBe(before);
    expect(await stockOf(w, w.ingredients.burro)).toBe(12);
  });

  it('viewer con chiamata diretta al gestore e al servizio: il ruolo dichiarato non conta, decide il database', async () => {
    const c = await viewer.channel(() => ctxOf(viewer.userId));
    // Anche mentendo sul ruolo al registro, la scrittura gira con la SUA identità e il database la respinge.
    const prepared = await viewer.channel(() => previewWrite('inventory.count', { ingredientProductId: w.ingredients.burro, name: 'Burro', countedQuantity: 1, unit: 'kg' }, 'owner', c));
    expect(prepared.result.kind).toBe('ready');
    await expect(viewer.channel(() => applyWrite('inventory.count', (prepared.result as { resolved: unknown }).resolved, 'owner', c))).rejects.toThrow();
    await expect(viewer.channel(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.burro, countedQuantity: '1', unit: 'kg' }))).rejects.toThrow();
    await expect(viewer.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.burro, countedQuantity: '1', unit: 'kg' }))).rejects.toThrow();
    expect(await stockOf(w, w.ingredients.burro)).toBe(12);
  });

  it('un\'altra organizzazione non vede e non conferma la proposta, né dalla chat né dal sito', async () => {
    const out = await w.chat.say('ho contato 4 litri di latte');
    const proposal = await lastProposal(w.ownerId);
    expect(body(await other.chat.tap(verbId(out, 'confirm')))).toMatch(/non è valido/);
    await expect(other.site(() => confirmFromSite(proposal.id, proposal.revision))).rejects.toThrow(/non trovat/i);
    expect((await other.site(() => listMyProposals())).map((p) => p.id)).not.toContain(proposal.id);
    // Neppure un collega della stessa pasticceria conferma la proposta di un altro.
    await expect(baker.site(() => confirmFromSite(proposal.id, proposal.revision))).rejects.toThrow(/non trovat/i);
    expect(await stockOf(w, w.ingredients.latte)).toBe(10);
    await w.chat.tap(verbId(out, 'cancel'));
  });
});

describe('una proposta, una conferma: chat e sito sulla stessa riga', () => {
  it('la proposta aperta in chat si vede sul sito nello stesso stato; confermata dal sito, il pulsante in chat è consumato', async () => {
    await setStock(w.ingredients.zucchero, '20');
    const before = await adjustments(w.ingredients.zucchero);
    const out = await w.chat.say('ho contato 18 kg di zucchero');
    const listed = await w.site(() => listMyProposals());
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ actionId: 'inventory.count', status: 'open', title: 'Conteggio di Zucchero' });
    // Gli stessi valori del riepilogo in chat.
    for (const line of listed[0].lines) expect(body(out)).toContain(line);
    expect(await baker.site(() => listMyProposals())).toEqual([]);

    const done = await w.site(() => confirmFromSite(listed[0].id, listed[0].revision));
    expect(done.outcome).toBe('applied');
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(18);
    expect(await adjustments(w.ingredients.zucchero)).toBe(before + 1);
    expect(await w.site(() => listMyProposals())).toEqual([]);

    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/Già fatto, non lo ripeto/);
    expect(body(tapped)).toMatch(/conteggio salvato/);
    expect(await adjustments(w.ingredients.zucchero)).toBe(before + 1);
  });

  it('confermata in chat, il sito trova l\'esito già scritto e non ripete', async () => {
    const before = await adjustments(w.ingredients.zucchero);
    const out = await w.chat.say('ho contato 17 kg di zucchero');
    const proposal = await lastProposal(w.ownerId);
    await w.chat.tap(verbId(out, 'confirm'));
    const again = await w.site(() => confirmFromSite(proposal.id, proposal.revision));
    expect(again).toMatchObject({ outcome: 'closed' });
    expect((again as { message: string }).message).toMatch(/Già fatto/);
    expect(await adjustments(w.ingredients.zucchero)).toBe(before + 1);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(17);
  });

  it('tap in chat e conferma sul sito nello stesso istante, più un doppio tap: un solo movimento', async () => {
    const before = await adjustments(w.ingredients.zucchero);
    const out = await w.chat.say('ho contato 16 kg di zucchero');
    const proposal = await lastProposal(w.ownerId);
    const confirmId = verbId(out, 'confirm');
    const [a, b, c] = await Promise.all([
      w.chat.tap(confirmId),
      w.site(() => confirmFromSite(proposal.id, proposal.revision)),
      w.chat.tap(confirmId),
    ]);
    expect(await adjustments(w.ingredients.zucchero)).toBe(before + 1);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(16);
    const applied = [/conteggio salvato\.\nPrima/.test(body(a)) && !/Già fatto/.test(body(a)), b.outcome === 'applied', /conteggio salvato\.\nPrima/.test(body(c)) && !/Già fatto/.test(body(c))];
    expect(applied.filter(Boolean)).toHaveLength(1);
    expect((await lastProposal(w.ownerId)).status).toBe('applied');
  });

  it('annullata dal sito: il pulsante in chat non applica più nulla', async () => {
    const out = await w.chat.say('ho contato 2 kg di zucchero');
    const proposal = await lastProposal(w.ownerId);
    expect(await w.site(() => cancelFromSite(proposal.id, proposal.revision))).toMatchObject({ outcome: 'closed' });
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/annullata/);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(16);
  });

  it('un collega cambia il saldo dopo il riepilogo: dal sito nulla si applica, arriva il riepilogo aggiornato e il vecchio pulsante in chat non vale più', async () => {
    await setStock(w.ingredients.farina, '50');
    const out = await w.chat.say('ho contato 40 kg di farina');
    const proposal = await lastProposal(w.ownerId);
    await baker.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.farina, countedQuantity: '45', unit: 'kg' }));

    const changed = await w.site(() => confirmFromSite(proposal.id, proposal.revision));
    expect(changed.outcome).toBe('changed');
    expect(await stockOf(w, w.ingredients.farina)).toBe(45);
    const next = (changed as { proposal: { id: string; revision: number; lines: string[] } }).proposal;
    expect(next.id).toBe(proposal.id);
    expect(next.revision).toBe(proposal.revision + 1);
    expect(next.lines.join('\n')).toMatch(/45/);

    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/superato/);
    expect(await stockOf(w, w.ingredients.farina)).toBe(45);
    // La revisione vecchia non passa neppure dal sito: torna il riepilogo corrente.
    expect((await w.site(() => confirmFromSite(proposal.id, proposal.revision))).outcome).toBe('changed');
    expect((await w.site(() => confirmFromSite(next.id, next.revision))).outcome).toBe('applied');
    expect(await stockOf(w, w.ingredients.farina)).toBe(40);
  });
});

describe('concorrenza sul conteggio: saldo visto e scrittura nella stessa transazione', () => {
  it('due conteggi partiti dallo stesso saldo: ne passa uno, l\'altro è respinto senza applicare un delta cieco', async () => {
    await setStock(w.ingredients.burro, '12');
    const before = await adjustments(w.ingredients.burro);
    const results = await Promise.allSettled([
      w.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.burro, countedQuantity: '10', unit: 'kg', expectedQuantity: '12' })),
      baker.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.burro, countedQuantity: '11', unit: 'kg', expectedQuantity: '12' })),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const ko = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(ko).toHaveLength(1);
    expect(String(ko[0].reason.message)).toMatch(/è cambiato mentre contavi/);
    expect(await adjustments(w.ingredients.burro)).toBe(before + 1);
    expect([10, 11]).toContain(await stockOf(w, w.ingredients.burro));
  });

  it('saldo cambiato fra la rilettura della conferma e la scrittura: «Non fatto», mai il vecchio delta', async () => {
    await setStock(w.ingredients.burro, '12');
    const c = await w.channel(() => ctxOf(w.ownerId));
    const prepared = await w.channel(() => previewWrite('inventory.count', { ingredientProductId: w.ingredients.burro, name: 'Burro', countedQuantity: 9, unit: 'kg' }, 'owner', c));
    await baker.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.burro, countedQuantity: '11.5', unit: 'kg' }));
    await expect(w.channel(() => applyWrite('inventory.count', (prepared.result as { resolved: unknown }).resolved, 'owner', c))).rejects.toThrow(/è cambiato mentre contavi/);
    expect(await stockOf(w, w.ingredients.burro)).toBe(11.5);
  });

  it('stessa chiave di comando con contenuto diverso: rifiutata, il primo esito resta', async () => {
    await setStock(w.ingredients.burro, '12');
    const had = await adjustments(w.ingredients.burro);
    const requestKey = randomUUID();
    const first = await w.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.burro, countedQuantity: '8', unit: 'kg', requestKey }));
    const replay = await w.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.burro, countedQuantity: '8', unit: 'kg', requestKey }));
    expect(first.replayed).toBe(false);
    expect(replay).toMatchObject({ replayed: true, previousQuantity: first.previousQuantity, newQuantity: first.newQuantity, delta: first.delta });
    await expect(w.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.burro, countedQuantity: '7', unit: 'kg', requestKey }))).rejects.toThrow(/già stata registrata con dati diversi/);
    expect(await adjustments(w.ingredients.burro)).toBe(had + 1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(8);
  });
});

describe('risposta persa e riavvio fra scrittura e ricevuta', () => {
  it('conferma dal sito senza risposta e prima verifica interrotta, la proposta resta recuperabile', async () => {
    await setStock(w.ingredients.mandorle, '10');
    const before = await adjustments(w.ingredients.mandorle);
    await w.chat.say('ho contato 8 kg di mandorle');
    const p = await lastProposal(w.ownerId);
    const real = inventory.adjustStockToCount;
    vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async input => {
      await real(input);
      throw new Error('risposta persa');
    }).mockRejectedValueOnce(new Error('rete assente'));
    const check = () => w.site(() => confirmFromSite(p.id, p.revision));
    expect((await check()).outcome).toBe('pending');
    expect((await check()).outcome).toBe('pending');
    expect((await check()).outcome).toBe('applied');
    expect(await adjustments(w.ingredients.mandorle)).toBe(before + 1);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(8);
  });

  it('la scrittura è avvenuta ma la risposta si è persa: al messaggio successivo l\'esito è verificato, un solo movimento', async () => {
    await setStock(w.ingredients.mandorle, '9');
    const before = await adjustments(w.ingredients.mandorle);
    const out = await w.chat.say('ho contato 6 kg di mandorle');
    const real = inventory.adjustStockToCount;
    const spy = vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async (input) => {
      await real(input);
      throw new Error('connessione chiusa prima della risposta');
    });
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/Non ho ancora la conferma dell'esito/);
    expect(body(tapped)).not.toMatch(/conteggio salvato|connessione chiusa/);
    expect(await adjustments(w.ingredients.mandorle)).toBe(before + 1);
    expect((await lastProposal(w.ownerId)).status).toBe('applying');
    // Sul sito la stessa proposta è una conferma senza esito, non una proposta da rifare.
    expect((await w.site(() => listMyProposals()))[0]).toMatchObject({ status: 'applying' });

    const next = await w.chat.say('quanto latte abbiamo?');
    expect(body(next)).toMatch(/è registrata, una volta sola/);
    expect(body(next)).toMatch(/Mandorle: conteggio salvato/);
    expect(body(next)).toMatch(/Latte/);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(await adjustments(w.ingredients.mandorle)).toBe(before + 1);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(6);
    expect((await lastProposal(w.ownerId)).status).toBe('applied');
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto, non lo ripeto/);
    expect(await adjustments(w.ingredients.mandorle)).toBe(before + 1);
  });

  it('interruzione PRIMA della scrittura: il recupero la esegue una volta, con la stessa chiave', async () => {
    const before = await adjustments(w.ingredients.mandorle);
    const out = await w.chat.say('ho contato 7 kg di mandorle');
    vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Non ho ancora la conferma dell'esito/);
    expect(await adjustments(w.ingredients.mandorle)).toBe(before);
    // Il secondo tap non applica alla cieca: prima il recupero verifica, poi il pulsante trova l'esito.
    const again = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(again)).toMatch(/è registrata, una volta sola/);
    expect(await adjustments(w.ingredients.mandorle)).toBe(before + 1);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(7);
    const proposal = await lastProposal(w.ownerId);
    const { data } = await w.db.from('command_keys').select('request_key').eq('organization_id', w.orgId).eq('request_key', proposal.request_key);
    expect(data).toHaveLength(1);
  });

  it('riavvio fra commit e ricevuta: la proposta resta «in applicazione», il SITO ne verifica l\'esito senza un secondo effetto', async () => {
    const out = await w.chat.say('ho contato 5 kg di mandorle');
    await w.chat.tap(verbId(out, 'confirm'));
    const before = await adjustments(w.ingredients.mandorle);
    const applied = await lastProposal(w.ownerId);
    // Come se il processo si fosse fermato dopo il commit del dominio e prima di salvare la ricevuta.
    const past = new Date(Date.now() - 120_000).toISOString();
    const rewind = await w.db.from('whatsapp_proposals').update({ status: 'applying', receipt: null, applied_at: null, updated_at: past }).eq('id', applied.id);
    expect(rewind.error).toBeNull();

    const listed = await w.site(() => listMyProposals());
    expect(listed.find((p) => p.id === applied.id)).toMatchObject({ status: 'applying' });
    const recovered = await w.site(() => confirmFromSite(applied.id, applied.revision));
    expect(recovered.outcome).toBe('applied');
    expect((recovered as { lines: string[] }).lines.join('\n')).toMatch(/una volta sola/);
    expect(await adjustments(w.ingredients.mandorle)).toBe(before);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(5);
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto, non lo ripeto/);
  });

  it('stesso riavvio, recupero dalla CHAT al messaggio successivo', async () => {
    const out = await w.chat.say('ho contato 4 kg di mandorle');
    await w.chat.tap(verbId(out, 'confirm'));
    const before = await adjustments(w.ingredients.mandorle);
    const applied = await lastProposal(w.ownerId);
    await w.db.from('whatsapp_proposals').update({ status: 'applying', receipt: null, applied_at: null, updated_at: new Date(Date.now() - 120_000).toISOString() }).eq('id', applied.id);
    const next = await w.chat.say('quanto burro abbiamo?');
    expect(body(next)).toMatch(/è registrata, una volta sola/);
    expect(await adjustments(w.ingredients.mandorle)).toBe(before);
    expect((await lastProposal(w.ownerId)).status).toBe('applied');
  });

  it('un\'azione senza chiave di comando rimasta a metà: esito incerto detto una volta, nessuna ripetizione', async () => {
    await setStock(w.ingredients.latte, '10', 'l');
    const out = await w.chat.say('butto 1 litro di latte scaduto');
    const proposal = await lastProposal(w.ownerId);
    expect(proposal.status).toBe('open');
    await w.db.from('whatsapp_proposals').update({ status: 'applying', updated_at: new Date(Date.now() - 120_000).toISOString() }).eq('id', proposal.id);
    const next = await w.chat.say('quanto burro abbiamo?');
    expect(body(next)).toMatch(/non ho la conferma dell'esito/);
    expect(body(next)).toMatch(/non la ripeto da solo/);
    expect(await stockOf(w, w.ingredients.latte)).toBe(10);
    expect((await lastProposal(w.ownerId)).status).toBe('failed');
    // Detto una volta: il messaggio dopo non lo ripete.
    expect(body(await w.chat.say('quanto burro abbiamo?'))).not.toMatch(/non ho la conferma/);
    const again = body(await w.chat.tap(verbId(out, 'confirm')));
    expect(again).toMatch(/non ho la certezza dell'esito/);
    expect(again).not.toMatch(/non è andata a buon fine|riscrivimi/);
  });
});

describe('proposta vecchia dopo cambio di ruolo o revoca', () => {
  it('declassato a sola lettura dopo il riepilogo: il pulsante non applica nulla', async () => {
    await setStock(w.ingredients.farina, '40');
    const out = await baker.chat.say('ho contato 30 kg di farina');
    await setRole(baker.userId, 'viewer');
    try {
      expect(body(await baker.chat.tap(verbId(out, 'confirm')))).toMatch(/sola lettura/);
      expect(await stockOf(w, w.ingredients.farina)).toBe(40);
      // Neppure dal sito.
      const proposal = await lastProposal(baker.userId);
      expect((await baker.site(() => confirmFromSite(proposal.id, proposal.revision))).outcome).toBe('closed');
      expect(await stockOf(w, w.ingredients.farina)).toBe(40);
    } finally { await setRole(baker.userId, 'baker'); }
  });

  it('declassato mentre una conferma era rimasta a metà: il recupero non usa i permessi di prima', async () => {
    const out = await baker.chat.say('ho contato 31 kg di farina');
    vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    expect(body(await baker.chat.tap(verbId(out, 'confirm')))).toMatch(/Non ho ancora la conferma/);
    await setRole(baker.userId, 'viewer');
    try {
      const next = await baker.chat.say('quanta farina abbiamo?');
      expect(body(next)).toMatch(/non risulta registrata/);
      expect(body(next)).toMatch(/sola lettura/);
      expect(await stockOf(w, w.ingredients.farina)).toBe(40);
      expect((await lastProposal(baker.userId)).status).toBe('failed');
    } finally { await setRole(baker.userId, 'baker'); }
  });

  it('numero scollegato dal collaboratore: la proposta è revocata, in chat e sul sito', async () => {
    const out = await baker.chat.say('ho contato 32 kg di farina');
    const proposal = await lastProposal(baker.userId);
    await baker.site(() => revokeLink());
    expect((await lastProposal(baker.userId)).status).toBe('revoked');
    await baker.chat.tap(verbId(out, 'confirm'));
    const fromSite = await baker.site(() => confirmFromSite(proposal.id, proposal.revision));
    expect(fromSite).toMatchObject({ outcome: 'closed' });
    expect((fromSite as { message: string }).message).toMatch(/revocato/);
    expect(await stockOf(w, w.ingredients.farina)).toBe(40);
    // Il titolare resta collegato: la revoca riguarda solo il numero di chi l'ha chiesta.
    expect(body(await w.chat.say('quanta farina abbiamo?'))).toMatch(/40\s?kg/);
  });

  it('non più membro: il numero smette di valere', async () => {
    const gone = await addMember(w, 'baker');
    const out = await gone.chat.say('ho contato 33 kg di farina');
    const removed = await w.db.from('org_members').delete().eq('organization_id', w.orgId).eq('user_id', gone.userId);
    expect(removed.error).toBeNull();
    expect(body(await gone.chat.tap(verbId(out, 'confirm')))).toMatch(/non fai più parte/);
    expect(await stockOf(w, w.ingredients.farina)).toBe(40);
  });
});
