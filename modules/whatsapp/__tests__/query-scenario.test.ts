import { describe, expect, it, vi } from 'vitest';
import { fold } from '../language';
import { planScenario } from '../query-scenario';
import { scenarioReads } from '../handlers/telegram-scenario';
import { account, breakEven, economicModel, proportion, targetMargin, vary, varyProduct } from '@/modules/reporting/scenario';
import type { ReadInput } from '../query-special';
import type { ActionContext } from '../contract';
import type { PeriodResult } from '@/modules/reporting/economics';

const services = vi.hoisted(() => ({period:vi.fn(),tickets:vi.fn(),days:vi.fn(),stock:vi.fn()}));
vi.mock('@/modules/reporting/period-result', () => ({ getPeriodResult:services.period }));
vi.mock('@/modules/sales/analytics', () => ({ getSalesDaily:services.days }));
vi.mock('@/modules/sales/receipt-facts', () => ({
  getReceiptFacts:services.tickets, productStats:(rows:unknown) => rows,
}));
vi.mock('@/modules/inventory/service', () => ({ listMovements:services.stock }));
const id = 'a11594cc-fe32-4fcc-877d-f37be712059f';
const from = '2026-02-01', to = '2026-02-28';
const period = {from,to};
const prior = {from:'2026-01-01',to:'2026-01-31'};
const catalog = {
  recipes:[{id,name:'Ciambella',basePortions:1,piecesPerBatch:1}],
  ingredients:[],suppliers:[],
};
const ctx:ActionContext = {today:'2026-04-04',catalog,now:new Date('2026-04-04T11:00:00Z'),
  userId:id,organizationId:id,source:null,requestKey:'scenario'};
const result = {
  ...period,revenueCents:100003,resultCents:10000,grossCents:110001,
  foodCents:20000,wasteCents:3799,energyCents:7000,
  expenseDetails:[{label:'Imballaggi',cents:1000}],estimated:true,warnings:['Spese provvisorie.'],
} as PeriodResult;
function plan(body:string,params:Partial<ReadInput>={}) {
  return planScenario({body,t:fold(body).replace(/[^\p{L}\d]+/gu,' ').trim(),periods:[period],
    calendar:{explicit:true,periods:[period]},catalog,ingredientProductIds:[],recipeIds:[],...params});
}
function read(body:string,params:Partial<ReadInput>={}) {
  const request = plan(body,params);
  if (!request || 'ask' in request) throw new Error(JSON.stringify(request) ?? 'Nessuna lettura');
  const action = scenarioReads.find(a => a.id === request.actionId)!;
  const parsed = action.schema.parse(request.payload);
  return {request,parsed,reply:async(context=ctx) => (await action.answer(parsed as never,context) as string[]).join('\n')};
}

describe('Scenari sul conto economico', () => {
  it('accetta solo letture del titolare e rifiuta campi estranei o voci duplicate', () => {
    for (const action of scenarioReads) {
      expect(action.kind).toBe('read');
      expect(action.roles).toEqual(['owner']);
    }
    const change = {field:'waste',amount:{bp:-3500}};
    const model = {mode:'changes',changes:[change],alternatives:false};
    expect(economicModel.safeParse(model).success).toBe(true);
    expect(economicModel.safeParse({...model,changes:[change,change]}).success).toBe(false);
    expect(scenarioReads[0].schema.safeParse({period,model,organizationId:id}).success).toBe(false);
    expect(scenarioReads[0].schema.safeParse({period,model:{...model,save:true}}).success).toBe(false);
  });
  it('separa valore mancante, zero ed eccesso rispetto alla voce', () => {
    expect(() => account({...result,revenueCents:null})).toThrow();
    expect(() => account({...result,foodCents:null}).amount('food')).toThrow();
    expect(() => vary(account(result),[{field:'energy',amount:{cents:-7001}}])).toThrow();
    expect(vary(account({...result,energyCents:0}),[{field:'energy',amount:{bp:-3200}}]).difference).toBe(0);
    expect(() => targetMargin(account({...result,revenueCents:0,resultCents:-12}),1200)).toThrow();
  });
  it('arrotonda il risparmio necessario in alto e lo spazio di spesa in basso', () => {
    expect(targetMargin(account(result),1350)).toEqual({required:13501,saving:3501,room:0});
    expect(targetMargin(account(result),920)).toEqual({required:9201,saving:0,room:799});
    expect(proportion(90_000_000_001,90_000_000_001,90_000_000_000,'up')).toBe(90_000_000_003);
  });
  it('calcola il pareggio senza ipotizzare un’aliquota IVA', () => {
    expect(breakEven(account({...result,revenueCents:100000}),['food'],113000))
      .toMatchObject({revenue:87500,gross:98875,variable:20000,fixed:70000});
    expect(() => breakEven(account({...result,revenueCents:20000,resultCents:0}),['food'],null)).toThrow();
  });
  it('calcola tutte le variazioni dalla stessa base senza mutarla', () => {
    const first = account(result);
    expect(vary(first,[{field:'net',amount:{bp:-300}},{field:'food',amount:{bp:2000}},{field:'waste',amount:{bp:-5000}}]))
      .toMatchObject({revenue:97003,costs:92103,difference:-5100,result:4900});
    expect(first.result).toBe(10000);
  });
  it('rende espliciti variazione, ipotesi e limite', async () => {
    services.period.mockResolvedValue(result);
    const text = await read('Se riducessi del 12,5% la spesa elettrica a febbraio, quanto resterebbe?').reply();
    expect(text).toContain('108,75 €');
    expect(text).toContain('+8,75 €');
    expect(text).toContain('-12,5%');
    expect(text).toContain('Spese provvisorie.');
    expect(await read('Se aumentasse il costo delle materie prime del 7%, quanto avrei?').reply()).toContain('86,00 €');
    expect(await read('Se dimezzo gli scarti?').reply()).toContain('119,00 €');
    expect(await read('Se avessi voluto un margine operativo del 17%, di quanto dovevo ridurre i costi?').reply()).toContain('70,01 €');
    expect(await read('Di quanto cresce al massimo la spesa per ingredienti prima di scendere sotto il 9% di margine operativo?').reply()).toContain('9,99 €');
    expect(await read('Gli scarti sono già inclusi? Se li sottraessi ancora?').reply()).toContain('62,01 €');
    expect(await read('Bastava eliminare gli scarti e azzerare la bolletta elettrica per il pareggio?').reply()).toContain('207,99 €');
    expect(await read('Se ottenessi 45 euro di risparmio sulla luce oppure il recupero del 100% degli scarti, cosa conviene?').reply()).toContain('7,01 € di vantaggio');
  });
  it('distingue le bollette dalla sola luce e il prezzo dai volumi', () => {
    expect(read('Se le bollette calassero del 9%?').request.metrics).toEqual(['energy','utilities']);
    expect(read('Quanto devo tagliare per raggiungere il margine operativo del 16%?').parsed.model)
      .toEqual({mode:'target',target:1600});
    expect(read('Se vendo il 5% di ciambelle in meno?',{recipeIds:[id]}).parsed.model).toEqual({recipeId:id,volumeBp:-500});
    expect(read('Se il prezzo della ciambella salisse del 15%?',{recipeIds:[id]}).parsed.model).toEqual({recipeId:id,price:{bp:1500}});
  });
  it('conserva solo le voci e il periodo per il pareggio successivo', () => {
    const {request} = read('Se avessi perso il 7% dei ricavi netti e risparmiato il 9% su materie e imballi, quale risultato avrei?');
    expect(request.metrics).toEqual(['net','food','packaging']);
    const previous = {topic:'economy',periods:[period],metrics:request.metrics!} as const;
    expect(read('Di quanto calano i ricavi prima del pareggio con quelle stesse due voci proporzionali?',{previous:{...previous,periods:[period]}}).parsed.model)
      .toEqual({mode:'breakEven',proportional:['food','packaging'],gross:false});
    expect(plan('Qual è il pareggio con quelle stesse voci?')).toHaveProperty('ask');
  });
  it('confronta il risparmio mensile senza estendere un mese incompleto', async () => {
    services.period.mockResolvedValue(result);
    const a = read('Se avessi ridotto del 6% gli ingredienti del venduto e del 18% gli scarti, quanto avrei risparmiato? Raggiungo mille euro al mese?');
    expect(await a.reply()).toMatch(/1\.?000,00 € non raggiunto/u);
    services.period.mockResolvedValue({...result,to:'2026-02-14'});
    expect(await a.reply()).toContain('servono mesi completi');
  });
  it('non cambia le date nelle proiezioni per giornata con vendite', async () => {
    const first = {from:'2026-02-01',to:'2026-02-02'};
    const second = {from:'2026-01-01',to:'2026-01-02'};
    const sale = (day:string,netAmount:number) => ({day,receipts:netAmount ? 1 : 0,reversedReceipts:0,netAmount});
    services.period.mockResolvedValueOnce({...result,...first,grossCents:700,revenueCents:639})
      .mockResolvedValueOnce({...result,...second,grossCents:850,revenueCents:813});
    services.days.mockResolvedValueOnce([sale(first.from,7),sale(first.to,0)])
      .mockResolvedValueOnce([sale(second.from,5),sale(second.to,3.5)]);
    const a = read('Se avessimo aperto tanti giorni quanti a gennaio, a media netta invariata?',{periods:[first,second]});
    expect(await a.reply()).toContain('+4,65 €');
  });
  it('si ferma prima dei servizi se il periodo è futuro', async () => {
    services.period.mockClear();
    await expect(read('Se diminuisco del 20% gli scarti?').reply({...ctx,today:prior.to})).rejects.toThrow();
    expect(services.period).not.toHaveBeenCalled();
  });
  it('non trasforma una richiesta ordinaria o operativa in uno scenario', () => {
    for (const t of ['Quanto costa oggi il latte?', 'Quanto è aumentato il costo delle materie da settembre a ottobre?',
      'Modifica il prezzo del dolce di 20 centesimi', 'Se tolgo gli aperti quale percentuale ottengo?',
      'Se preparo due dosi cosa rimane?', 'Di quanto è aumentato il risultato operativo?'])
      expect(plan(t)).toBeUndefined();
    expect(plan('Se non riduco del 10% gli scarti?')).toHaveProperty('ask');
    expect(plan('Se non alzassi il prezzo della ciambella del 20%?',{recipeIds:[id]})).toHaveProperty('ask');
    expect(plan('Se riduco gli scarti del 25% e aumento i costi per ingredienti?')).toHaveProperty('ask');
    expect(plan('Se riduco gli scarti di marroni del 20%?')).toHaveProperty('ask');
    expect(plan('Se riduco gli scarti del 120%?')).toHaveProperty('ask');
    expect(plan('Se aumentano le materie prime del 22%?',{periods:[]})).toHaveProperty('ask');
  });
});

describe('Scenari su singoli articoli', () => {
  it('modifica pezzi e prezzo teorico, senza usare il listino attuale', async () => {
    services.tickets.mockResolvedValue({tickets:[{quantity:22,grossCents:7700,unit:'pz'}],caveats:[]});
    const p = read('Se la ciambella fosse costata al pubblico 1,20 euro in più e avessi venduto il 15% di pezzi in meno?',{recipeIds:[id]});
    const answer = await p.reply();
    expect(answer).toContain('19 pezzi, lordo simulato 89,30 €');
    expect(answer).toContain('+12,30 €');
    expect(answer).toContain('almeno 17 pezzi');
    expect(await read('Se alzassi la ciambella di 25 cent, quanto varrebbe in più?',{recipeIds:[id]}).reply()).toContain('+5,50 €');
    expect(varyProduct(7700,22,{recipeId:id,volumeBp:-10000})).toMatchObject({pieces:0,simulated:0});
    // 3 pezzi a 1,01 €, prezzo +15% e volume doppio. Arrotondare sul primo volume perderebbe un centesimo.
    expect(varyProduct(303,3,{recipeId:id,volumeBp:10000,price:{bp:1500}})).toMatchObject({pieces:6,simulated:697});
    expect(plan('Con quel nuovo prezzo, quanti pezzi avrei dovuto vendere?',{recipeIds:[id]})).toHaveProperty('ask');
  });
  it('rifiuta le porzioni o ricette non disponibili, senza simulare vendite nulle', async () => {
    services.tickets.mockResolvedValue({tickets:[{quantity:22,grossCents:7700,unit:'porzioni'}],caveats:[]});
    const request = read('Se alzassi la ciambella di 8 centesimi?',{recipeIds:[id]});
    expect(await request.reply()).toContain('pezzi interi');
    await expect(request.reply({...ctx,catalog:{...catalog,recipes:[]}})).rejects.toThrow();
  });
  it('per un semilavorato riduce solo il peso verificato', async () => {
    const productId = 'c378e2ac-aa1e-4be7-96f6-a3a1c3fb9ee6';
    const custom = {...catalog,recipes:[{...catalog.recipes[0],preparation:{productId,unit:'kg' as const}}]};
    services.stock.mockResolvedValue([{movementType:'waste',unit:'kg',ingredientProductId:productId,quantityDelta:-1.375}]);
    const q = read('Quanti kg sono avanzati? Quanto avrei risparmiato riducendo quella perdita del 20%?',{recipeIds:[id],catalog:custom});
    const answer = await q.reply({...ctx,catalog:custom});
    expect(answer).toContain('0,275 kg');
    expect(answer).toContain('Manca il costo storico');
  });
});
