// =============================================================================
// Mondo sintetico per i collaudi d'integrazione del canale WhatsApp.
//
// Ogni file di test crea la SUA pasticceria (titolare @example.test, fornitori,
// ingredienti, ricette, giacenze) sullo stack Supabase locale e parla con il
// motore reale (`handleInbound`) attraverso:
//   • un trasporto finto che raccoglie i messaggi in uscita e serve i media;
//   • un `fetch` finto al posto di OpenCode/MiMo, che CONTA le chiamate.
// Tutto il resto è vero: interprete, registro, servizi di dominio, RPC, RLS,
// trigger dei divieti, ledger. Rifiuta di partire se Supabase non è locale.
// =============================================================================
import { randomBytes, randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { runWithChannelClient } from '@/lib/supabase/channel-context';
import * as catalog from '@/modules/catalog/service';
import * as inventory from '@/modules/inventory/service';
import * as marketplace from '@/modules/marketplace/service';
import { setSalesRegime } from '@/modules/sales/analytics';
import { handleInbound, type EngineDeps } from '../engine';
import type { ClaudeDeps } from '../claude';
import { startLink } from '../link';
import type { Inbound, OutMessage } from '../meta';
import { runAsMember, runAsOwner } from '../session';
import { drainWebBackground, sendWebMessage, uploadWebMedia } from '../web';
import { FAILED_NOTICE } from '../web-thread';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

export function assertLocalStack(): void {
  let host = '';
  try { host = new URL(URL_).hostname; } catch { /* sotto */ }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
    throw new Error('Collaudi WhatsApp: NEXT_PUBLIC_SUPABASE_URL non è locale. Lanciali con `bash scripts/e2e/local.sh whatsapp`.');
  }
  if (!ANON || !SERVICE || !process.env.SUPABASE_JWT_SECRET) throw new Error('Collaudi WhatsApp: variabili dello stack locale mancanti.');
}

export const admin = (): SupabaseClient => createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

/** PNG 1×1 valido, diverso per ogni `seed` (sha256 diverso = foto diversa). */
export function png(seed: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const pixel = Buffer.from([0, seed & 255, (seed >> 8) & 255, (seed >> 16) & 255]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(pixel)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** PDF minimo con testo estraibile (una riga per elemento), per provare il percorso senza AI. */
export function pdf(lines: string[]): Buffer {
  const esc = (t: string) => t.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = `BT /F1 11 Tf 40 800 Td 14 TL\n${lines.map((l) => `(${esc(l)}) Tj T*`).join('\n')}\nET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export type MimoScript =
  | { text: string; issues?: { where: string; kind: 'inaudibile' | 'illeggibile' | 'associazione_incerta' | 'fonte_tagliata'; zone?: 'tabella' | 'intestazione' | 'piede' | 'fuori_dal_documento' }[]; status?: 'leggibile' | 'parziale' | 'senza_contenuto_leggibile' }
  | { fail: 'timeout' | 'http' | 'troncata' | 'non_json' };

export type Buttons = Extract<OutMessage, { type: 'buttons' }>;

/** Una chat WhatsApp finta: un mittente, i suoi messaggi, le risposte ricevute. */
export class Chat {
  readonly outbox: OutMessage[] = [];
  readonly media = new Map<string, { bytes: Buffer; mime: string }>();
  readonly mimoQueue: MimoScript[] = [];
  mimoCalls = 0;
  /** Claude per il canale (frasi libere, foto): assente = spento, come in produzione senza variabili. */
  claude: ClaudeDeps | undefined = undefined;
  /** Solo banco di misura (scripts/channel-ai): MiMo vero al posto di quello finto. Mai nei collaudi. */
  mimoReal: EngineDeps['mimo'] | undefined = undefined;
  /** Se impostata, la lettura finta aspetta questa promessa: serve a provare ciò che arriva MENTRE una foto è in lettura. */
  mimoGate: Promise<void> | null = null;
  mediaDownloads = 0;
  /** true = WhatsApp «perde» le risposte (send fallisce). */
  dropReplies = false;
  /** I collaudi mandano molti messaggi in pochi secondi: il limite si prova a parte. */
  ratePerMinute = 100_000;
  /** Soglia oltre la quale una conferma ferma si considera interrotta (default del motore: 45 s). */
  interruptedAfterMs: number | undefined = undefined;
  /** Orologio del canale per la prova (`deps.now`): null = l'ora vera. Solo il motore lo vede, non il database né i token. */
  clock: (() => Date) | null = null;
  private seq = 0;

  constructor(readonly sender: { phone: string | null; userId: string | null }, readonly phoneNumberId = '100000000000001') {}

  deps(): EngineDeps {
    return {
      now: () => this.clock?.() ?? new Date(),
      ratePerMinute: this.ratePerMinute,
      interruptedAfterMs: this.interruptedAfterMs,
      ...(this.claude ? { claude: this.claude } : {}),
      transport: {
        send: async (_to, message) => {
          if (this.dropReplies) return false;
          this.outbox.push(message);
          return true;
        },
        media: async (id) => {
          this.mediaDownloads++;
          return this.media.get(id) ?? null;
        },
      },
      mimo: this.mimoReal ?? {
        baseUrl: 'http://mimo.invalid/v1', apiKey: 'sintetica', timeoutMs: 5_000, audioFormat: 'ogg', sessionId: 'collaudo',
        fetch: (async () => {
          this.mimoCalls++;
          if (this.mimoGate) await this.mimoGate;
          const next = this.mimoQueue.shift();
          if (!next) return new Response('nessuna risposta preparata', { status: 500 });
          if ('fail' in next) {
            if (next.fail === 'timeout') { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
            if (next.fail === 'http') return new Response('errore', { status: 503 });
            if (next.fail === 'non_json') return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Ecco la trascrizione: 40 brioche' } }] });
            return Response.json({ choices: [{ finish_reason: 'length', message: { content: '{"text":"DDT n. 1\\nBurro 10' } }], usage: { prompt_tokens: 900, completion_tokens: 8000 } });
          }
          const content = JSON.stringify({ text: next.text, issues: next.issues ?? [], status: next.status ?? ((next.issues ?? []).length > 0 ? 'parziale' : 'leggibile') });
          return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 1200, completion_tokens: 80 } });
        }) as typeof fetch,
      },
    };
  }

  private inbound(part: Partial<Inbound>): Inbound {
    return {
      wamid: `wamid.${randomUUID()}`, phone: this.sender.phone, userId: this.sender.userId, phoneNumberId: this.phoneNumberId,
      profileName: 'Titolare Sintetico', kind: 'text', text: null, buttonId: null, media: null, rawType: 'text', ...part,
    };
  }

  /** Consegna un messaggio (anche una riconsegna dello stesso) e restituisce le risposte di quel turno. */
  async deliver(message: Inbound): Promise<OutMessage[]> {
    const from = this.outbox.length;
    await handleInbound(message, this.deps());
    return this.outbox.slice(from);
  }

  textMessage(body: string): Inbound { return this.inbound({ kind: 'text', text: body, rawType: 'text' }); }
  buttonMessage(id: string): Inbound { return this.inbound({ kind: 'button', buttonId: id, rawType: 'interactive' }); }
  voiceMessage(script: MimoScript | null, bytes: Buffer = randomBytes(64)): Inbound {
    const id = `media-${++this.seq}-${randomUUID()}`;
    this.media.set(id, { bytes, mime: 'audio/ogg' });
    if (script) this.mimoQueue.push(script);
    return this.inbound({ kind: 'audio', rawType: 'audio', media: { id, mime: 'audio/ogg', sha256: null, caption: null, filename: null } });
  }
  photoMessage(script: MimoScript | null, caption: string | null = null, bytes: Buffer = png(++this.seq + Math.floor(Math.random() * 1e6))): Inbound {
    const id = `media-${++this.seq}-${randomUUID()}`;
    this.media.set(id, { bytes, mime: 'image/png' });
    if (script) this.mimoQueue.push(script);
    return this.inbound({ kind: 'image', rawType: 'image', media: { id, mime: 'image/png', sha256: null, caption, filename: null } });
  }

  pdfMessage(bytes: Buffer, caption: string | null = null): Inbound {
    const id = `media-${++this.seq}-${randomUUID()}`;
    this.media.set(id, { bytes, mime: 'application/pdf' });
    return this.inbound({ kind: 'document', rawType: 'document', media: { id, mime: 'application/pdf', sha256: null, caption, filename: 'documento.pdf' } });
  }

  say(body: string) { return this.deliver(this.textMessage(body)); }
  tap(id: string) { return this.deliver(this.buttonMessage(id)); }
  voice(script: MimoScript | null, bytes?: Buffer) { return this.deliver(this.voiceMessage(script, bytes)); }
  photo(script: MimoScript | null, caption: string | null = null, bytes?: Buffer) { return this.deliver(this.photoMessage(script, caption, bytes)); }
}

export const body = (messages: OutMessage[]) => messages.map((m) => m.body).join('\n---\n');
export const buttonsOf = (messages: OutMessage[]): Buttons => {
  const found = [...messages].reverse().find((m): m is Buttons => m.type === 'buttons');
  if (!found) throw new Error(`Nessun messaggio con pulsanti in: ${body(messages)}`);
  return found;
};
export const verbId = (messages: OutMessage[], verb: 'confirm' | 'fix' | 'cancel') => {
  const b = buttonsOf(messages).buttons.find((x) => x.id.endsWith(`:${verb}`));
  if (!b) throw new Error(`Nessun pulsante «${verb}» in: ${body(messages)}`);
  return b.id;
};
export const titleId = (messages: OutMessage[], title: string) => {
  const b = buttonsOf(messages).buttons.find((x) => x.title.toLowerCase().includes(title.toLowerCase()));
  if (!b) throw new Error(`Nessun pulsante «${title}» in: ${body(messages)} [${buttonsOf(messages).buttons.map((x) => x.title).join(' | ')}]`);
  return b.id;
};

/**
 * `CHANNEL_UNDER_TEST=web`: le chat del mondo parlano con il motore attraverso l'adattatore del SITO (`web.ts`)
 * invece che da WhatsApp. Stessi collaudi, stesse attese: è la prova di parità riga per riga del registro.
 * Le prove che riguardano solo un canale (collegamento con il codice, riconsegne di Meta, risposte perse) non
 * hanno senso qui e si eseguono solo sul loro canale.
 */
export const WEB_UNDER_TEST = process.env.CHANNEL_UNDER_TEST === 'web';

/** Un vocale Ogg/Opus sintetico e valido (12 secondi dichiarati), con dentro i byte dati: passa la validazione del sito. */
export function oggVoice(payload: Buffer): Buffer {
  const page = (flags: number, granule: bigint, sequence: number, body: Buffer) => {
    const head = Buffer.alloc(27 + 1);
    head.write('OggS', 0, 'ascii'); head[5] = flags;
    head.writeBigInt64LE(granule, 6); head.writeUInt32LE(7, 14); head.writeUInt32LE(sequence, 18);
    head[26] = 1; head[27] = body.length;
    return Buffer.concat([head, body]);
  };
  const opusHead = Buffer.alloc(19); opusHead.write('OpusHead', 0, 'ascii'); opusHead[8] = 1; opusHead[9] = 1; opusHead.writeUInt16LE(312, 10);
  return Buffer.concat([page(2, BigInt(0), 0, opusHead), page(0, BigInt(0), 1, Buffer.from('OpusTags')), page(4, BigInt(312 + 48_000 * 12), 2, payload.subarray(0, 200))]);
}

/** La stessa chat finta, ma dal pannello del sito: ogni messaggio passa da `sendWebMessage` / `uploadWebMedia`. */
export class WebChat extends Chat {
  private readonly sent = new Map<string, string>();
  private readonly delivered = new Set<string>();
  constructor(private readonly userId: string, private readonly site: <T>(fn: () => Promise<T>) => Promise<T>) {
    super({ phone: null, userId: `web:${userId}` }, 'web');
  }

  override async deliver(message: Inbound): Promise<OutMessage[]> {
    const clientId = this.sent.get(message.wamid) ?? randomUUID();
    this.sent.set(message.wamid, clientId);
    const engine = this.deps();
    const deps = { mimo: engine.mimo, claude: this.claude, ratePerMinute: this.ratePerMinute, interruptedAfterMs: this.interruptedAfterMs };
    await this.site(async () => {
      if (message.kind === 'text') return sendWebMessage({ kind: 'text', clientId, text: message.text ?? '' }, deps);
      if (message.kind === 'button') return sendWebMessage({ kind: 'button', clientId, buttonId: message.buttonId ?? '' }, deps);
      const stored = this.media.get(message.media!.id)!;
      const bytes = message.kind === 'audio' ? oggVoice(stored.bytes) : stored.bytes;
      const form = new FormData();
      form.set('file', new File([new Uint8Array(bytes)], message.media!.filename ?? (message.kind === 'audio' ? 'vocale.ogg' : message.kind === 'document' ? 'documento.pdf' : 'foto.png'), { type: stored.mime }));
      form.set('clientId', clientId);
      if (message.media!.caption) form.set('caption', message.media!.caption);
      return uploadWebMedia(form, deps);
    });
    await drainWebBackground();
    const { data, error } = await admin().from('whatsapp_events').select('reply, status').eq('wamid', `web:${this.userId}:${clientId}`).maybeSingle();
    if (error) throw new Error(error.message);
    const row = data as { reply: OutMessage[] | null; status: string } | null;
    // Un'elaborazione fallita non lascia una risposta sull'evento: il pannello la dichiara con questa frase.
    const reply = (row?.reply ?? (row?.status === 'failed' ? [{ type: 'text', body: FAILED_NOTICE }] : [])) as OutMessage[];
    // Fra due invii simultanei può essere il secondo ad acquisire l'evento. Il primo può
    // rileggere il thread ancora in lavorazione. Consegna una sola volta la risposta pronta,
    // a prescindere dall'ordine in cui sono partite le richieste.
    if (!reply.length || this.delivered.has(clientId)) return [];
    this.delivered.add(clientId);
    this.outbox.push(...reply);
    return reply;
  }
}

export interface World {
  tag: string;
  orgId: string;
  ownerId: string;
  email: string;
  chat: Chat;
  db: SupabaseClient;
  /** Esegue `fn` con i servizi di dominio come farebbe il SITO (sessione del titolare, nessun claim di canale). */
  site<T>(fn: () => Promise<T>): Promise<T>;
  /** Esegue `fn` come il CANALE (JWT con claim whatsapp): serve a provare i divieti con chiamate dirette. */
  channel<T>(fn: () => Promise<T>): Promise<T>;
  suppliers: Record<'bianchi' | 'molino' | 'rossiA' | 'rossiB', string>;
  ingredients: Record<'burro' | 'farina' | 'mandorle' | 'latte' | 'zucchero', string>;
  recipes: Record<'brioche' | 'cornetti' | 'crostata', string>;
}

async function ownerSession(email: string, password: string): Promise<SupabaseClient> {
  const client = createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`login sintetico fallito: ${error.message}`);
  return client;
}

export interface WorldOptions {
  link?: boolean;
  stock?: boolean;
  /** Pasticceria appena nata: solo i fornitori in anagrafica, nessun ingrediente, nessuna ricetta, nessuna giacenza. */
  emptyCatalog?: boolean;
  /** Identità fissa (banco di prova Telegram): di norma email, password e nome sono casuali. */
  identity?: { email: string; password: string; orgName: string; slug: string };
}

export async function createWorld(tag: string, options: WorldOptions = {}): Promise<World> {
  assertLocalStack();
  const db = admin();
  const suffix = randomBytes(4).toString('hex');
  const email = options.identity?.email ?? `wa.${tag}.${suffix}@example.test`;
  const password = options.identity?.password ?? randomBytes(12).toString('hex');
  if (!email.endsWith('@example.test')) throw new Error('Solo identità sintetiche @example.test.');
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`utente sintetico: ${created.error?.message}`);
  const ownerId = created.data.user.id;
  const session = await ownerSession(email, password);
  const org = await session.rpc('create_organization', {
    p_name: options.identity?.orgName ?? `Pasticceria ${tag} ${suffix}`, p_slug: options.identity?.slug ?? `wa-${tag}-${suffix}`, p_city: 'Torino', p_account_type: 'customer',
  });
  if (org.error) throw new Error(`create_organization: ${org.error.message}`);
  const orgId = (org.data as { organization_id: string }[])[0].organization_id;

  // Il «sito»: stessi servizi, client con la sessione vera del titolare (senza claim di canale).
  const site = <T,>(fn: () => Promise<T>) => runWithChannelClient({ client: session, channel: 'whatsapp' }, fn);
  const channel = <T,>(fn: () => Promise<T>) => runAsOwner({ userId: ownerId, email }, fn);

  const world = await site(async () => {
    const supplier = async (name: string, mail: string) => (await catalog.createSupplier({ name, email: mail })).id;
    const suppliers = {
      bianchi: await supplier('Bianchi Latticini', `bianchi.${suffix}@example.test`),
      molino: await supplier('Molino Verdi', `molino.${suffix}@example.test`),
      rossiA: await supplier('Rossi Angelo', `rossi.a.${suffix}@example.test`),
      rossiB: await supplier('Rossi Bruno', `rossi.b.${suffix}@example.test`),
    };
    if (options.emptyCatalog) return { suppliers, ingredients: {} as World['ingredients'], recipes: {} as World['recipes'] };
    const ingredient = async (name: string, unit: string, supplierId: string | null, unitPrice: string) =>
      (await catalog.createIngredient({ name, unit, supplierId, unitPrice })).id;
    const ingredients = {
      burro: await ingredient('Burro', 'kg', suppliers.bianchi, '8.5'),
      farina: await ingredient('Farina 00', 'kg', suppliers.molino, '0.9'),
      mandorle: await ingredient('Mandorle', 'kg', null, '12'),
      latte: await ingredient('Latte intero', 'l', suppliers.bianchi, '1.1'),
      zucchero: await ingredient('Zucchero', 'kg', suppliers.molino, '1.2'),
    };
    const recipe = async (name: string, basePortions: number, lines: [string, string, string][]) =>
      (await catalog.createRecipe({ name, basePortions, ingredients: lines.map(([ingredientProductId, quantity, unit], i) => ({ ingredientProductId, quantity, unit, sortOrder: i })) })).id;
    const recipes = {
      brioche: await recipe('Brioche', 20, [[ingredients.farina, '1', 'kg'], [ingredients.burro, '0.5', 'kg']]),
      cornetti: await recipe('Cornetti vuoti', 12, [[ingredients.farina, '0.6', 'kg'], [ingredients.burro, '0.3', 'kg']]),
      crostata: await recipe('Crostata', 8, [[ingredients.farina, '0.4', 'kg'], [ingredients.zucchero, '0.2', 'kg']]),
    };
    if (options.stock !== false) {
      for (const [id, qty] of [[ingredients.burro, '12'], [ingredients.farina, '50'], [ingredients.mandorle, '5'], [ingredients.zucchero, '20'], [ingredients.latte, '10']] as const) {
        await inventory.adjustStockToCount({ ingredientProductId: id, countedQuantity: qty, unit: id === ingredients.latte ? 'l' : 'kg' });
      }
    }
    return { suppliers, ingredients, recipes };
  });
  // Pezzi per infornata dichiarati SOLO dove servono (la crostata resta senza resa in pezzi).
  for (const [id, pieces] of options.emptyCatalog ? [] : [[world.recipes.brioche, 20], [world.recipes.cornetti, 12]] as const) {
    const { error } = await db.from('recipes').update({ yield_quantity: pieces, yield_unit: 'pz' }).eq('id', id);
    if (error) throw new Error(`resa ricetta: ${error.message}`);
  }

  const chat = WEB_UNDER_TEST ? new WebChat(ownerId, site) : new Chat({ phone: `39333${Math.floor(1000000 + Math.random() * 8999999)}`, userId: `IT.${randomBytes(8).toString('hex')}` });
  const result: World = { tag, orgId, ownerId, email, chat, db, site, channel, ...world };
  if (options.link !== false && !WEB_UNDER_TEST) await linkChat(result, chat);
  return result;
}

export interface LinkedSupplier {
  /** Riga in anagrafica della pasticceria (creata dal collegamento, come dal sito). */
  supplierId: string;
  supplierOrgId: string;
  connectionId: string;
  name: string;
  items: Record<string, string>;
  /** Esegue `fn` come il FORNITORE sul suo BakeryOs (sessione vera, nessun claim di canale). */
  as<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Un fornitore con account BakeryOs, catalogo pubblicato e collegamento attivo
 * con la pasticceria del mondo: tutto con i servizi del sito (chiave generata dal
 * fornitore, collegamento fatto dal titolare DAL SITO, mai dal canale).
 */
export async function connectSupplierOrg(world: World, name: string, catalogItems: { name: string; unit: string; unitPrice: string | null }[]): Promise<LinkedSupplier> {
  assertLocalStack();
  const suffix = randomBytes(4).toString('hex');
  const email = `fornitore.${world.tag}.${suffix}@example.test`;
  const password = randomBytes(12).toString('hex');
  const created = await world.db.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`fornitore sintetico: ${created.error?.message}`);
  const session = await ownerSession(email, password);
  const org = await session.rpc('create_organization', { p_name: name, p_slug: `wa-forn-${suffix}`, p_city: 'Cuneo', p_account_type: 'supplier' });
  if (org.error) throw new Error(`create_organization fornitore: ${org.error.message}`);
  const supplierOrgId = (org.data as { organization_id: string }[])[0].organization_id;
  const as = <T,>(fn: () => Promise<T>) => runWithChannelClient({ client: session, channel: 'whatsapp' }, fn);

  const key = await as(async () => {
    for (const item of catalogItems) await marketplace.upsertCatalogItem({ name: item.name, unit: item.unit, unitPrice: item.unitPrice ?? undefined });
    return (await marketplace.generateSupplierKey({ label: 'collaudo' })).plaintext;
  });
  const connectionId = await world.site(() => marketplace.connectSupplier({ key }));
  const row = await world.db.from('suppliers').select('id').eq('organization_id', world.orgId).eq('supplier_org_id', supplierOrgId).single();
  if (row.error) throw new Error(`anagrafica del fornitore collegato: ${row.error.message}`);
  const listed = await world.db.from('supplier_catalog_items').select('id, name').eq('supplier_org_id', supplierOrgId);
  if (listed.error) throw new Error(`catalogo del fornitore: ${listed.error.message}`);
  return {
    supplierId: (row.data as { id: string }).id, supplierOrgId, connectionId, name, as,
    items: Object.fromEntries((listed.data as { id: string; name: string }[]).map((i) => [i.name, i.id])),
  };
}

/**
 * Collegamento Telegram del TITOLARE del mondo, creato dalla PREPARAZIONE del test
 * (scorciatoia per i collaudi che non riguardano il collegamento). Il percorso vero,
 * con il codice generato dalla propria sessione, è `linkTelegramWithCode` e sta nei
 * test 09 e 18. Identità `telegram:<chat>`, canale 'telegram'.
 */
export async function linkTelegramChat(world: Pick<World, 'db' | 'orgId' | 'ownerId'>, chatId: number): Promise<string> {
  const { data, error } = await world.db.from('whatsapp_links').insert({
    organization_id: world.orgId, user_id: world.ownerId, status: 'active', wa_user_id: `telegram:${chatId}`,
    channel: 'telegram', phone_number_id: 'telegram', display_hint: 'Telegram di prova', verified_at: new Date().toISOString(),
  }).select('id').single();
  if (error) throw new Error(`collegamento Telegram: ${error.message}`);
  return (data as { id: string }).id;
}

/** Collegamento reale: codice generato dal «sito» da chi collega il PROPRIO numero, scritto in chat. */
export async function linkChat(world: Pick<World, 'site'>, chat: Chat): Promise<OutMessage[]> {
  const { code } = await world.site(() => startLink());
  return chat.say(`COLLEGA ${code.slice(0, 4)} ${code.slice(4)}`);
}

export interface Member {
  userId: string;
  email: string;
  role: 'baker' | 'viewer';
  chat: Chat;
  /** Esegue `fn` come questa persona sul SITO (sessione vera, nessun claim di canale). */
  site<T>(fn: () => Promise<T>): Promise<T>;
  /** Esegue `fn` come questa persona dal CANALE. */
  channel<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Un collaboratore sintetico della pasticceria del mondo, con la sua identità e la
 * sua chat. L'appartenenza la crea la PREPARAZIONE dell'ambiente (come un invito
 * accettato); il numero lo collega lui, dal sito, con la sua sessione.
 */
export async function addMember(world: World, role: 'baker' | 'viewer', options: { link?: boolean; identity?: { email: string; password: string } } = {}): Promise<Member> {
  assertLocalStack();
  const suffix = randomBytes(4).toString('hex');
  const email = options.identity?.email ?? `wa.${role}.${world.tag}.${suffix}@example.test`;
  const password = options.identity?.password ?? randomBytes(12).toString('hex');
  if (!email.endsWith('@example.test')) throw new Error('Solo identità sintetiche @example.test.');
  const created = await world.db.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`collaboratore sintetico: ${created.error?.message}`);
  const userId = created.data.user.id;
  const joined = await world.db.from('org_members').insert({ organization_id: world.orgId, user_id: userId, role });
  if (joined.error) throw new Error(`org_members: ${joined.error.message}`);
  const session = await ownerSession(email, password);
  const site = <T,>(fn: () => Promise<T>) => runWithChannelClient({ client: session, channel: 'whatsapp' }, fn);
  const channel = <T,>(fn: () => Promise<T>) => runAsMember({ userId, email }, fn);
  const chat = WEB_UNDER_TEST ? new WebChat(userId, site) : new Chat({ phone: `39334${Math.floor(1000000 + Math.random() * 8999999)}`, userId: `IT.${randomBytes(8).toString('hex')}` });
  if (options.link !== false && !WEB_UNDER_TEST) await linkChat({ site }, chat);
  return { userId, email, role, chat, site, channel };
}

export interface Person {
  userId: string;
  email: string;
  /** Esegue `fn` come questa persona sul SITO (sessione vera). */
  site<T>(fn: () => Promise<T>): Promise<T>;
}

/** Una persona sintetica con il proprio account e NESSUNA organizzazione: chi riceve un invito. */
export async function createPerson(db: SupabaseClient, tag: string, options: { emailConfirmed?: boolean } = {}): Promise<Person> {
  assertLocalStack();
  const email = `wa.persona.${tag}.${randomBytes(4).toString('hex')}@example.test`;
  const password = randomBytes(12).toString('hex');
  const created = await db.auth.admin.createUser({ email, password, email_confirm: options.emailConfirmed !== false });
  if (created.error || !created.data.user) throw new Error(`persona sintetica: ${created.error?.message}`);
  const session = await ownerSession(email, password);
  return { userId: created.data.user.id, email, site: <T,>(fn: () => Promise<T>) => runWithChannelClient({ client: session, channel: 'whatsapp' }, fn) };
}

/** Simula la prima ricevuta verificata della cassa prima di attivare il regime POS dal sito. */
export async function activateTestPos(world: World) {
  assertLocalStack();
  const { error } = await world.db.from('pos_configs').insert({
    organization_id: world.orgId, provider: 'mipos', store_id: 'STORE-' + world.orgId, is_active: true, verified_at: new Date().toISOString(),
  });
  if (error) throw error;
  await world.site(() => setSalesRegime('pos'));
}

// ── Letture di controllo (service role, sempre filtrate per organizzazione) ──
// Simula il passaggio da domani a oggi per il piano e i ritiri del solo tenant
// sintetico. Le RPC lavorano così sulla data reale di Roma anche al cambio d'ora.
export async function startProductionDay(world: World, planId: string, from: string) {
  assertLocalStack();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
  const plan = await world.db.from('production_plans').update({ plan_date: today })
    .eq('organization_id', world.orgId).eq('id', planId).eq('plan_date', from).select('id').single();
  if (plan.error) throw new Error(plan.error.message);
  const orders = await world.db.from('customer_orders').update({ pickup_date: today })
    .eq('organization_id', world.orgId).eq('pickup_date', from);
  if (orders.error) throw new Error(orders.error.message);
}

export async function stockOf(world: World, ingredientId: string): Promise<number | null> {
  const { data, error } = await world.db.from('inventory_levels').select('current_quantity').eq('organization_id', world.orgId).eq('ingredient_product_id', ingredientId).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? Number((data as { current_quantity: number }).current_quantity) : null;
}

export async function count(world: World, table: string, filter: (q: any) => any = (q) => q): Promise<number> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const { count: n, error } = await filter(world.db.from(table).select('id', { count: 'exact', head: true }).eq('organization_id', world.orgId));
  if (error) throw new Error(`${table}: ${error.message}`);
  return n ?? 0;
}

export async function aiCalls(world: World): Promise<number> {
  return count(world, 'whatsapp_ai_calls');
}
