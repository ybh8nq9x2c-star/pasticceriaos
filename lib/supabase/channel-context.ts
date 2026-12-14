// =============================================================================
// lib/supabase/channel-context.ts
// Contesto di esecuzione dei canali SENZA cookie (oggi: WhatsApp, ADR 014).
//
// Un webhook non ha la sessione del browser. Il canale, dopo aver verificato il
// mittente, costruisce un client Supabase che agisce CON L'IDENTITÀ DEL TITOLARE
// (JWT a vita breve, vedi modules/whatsapp/session.ts) e lo mette qui per la
// durata dell'operazione. `createClient()` di ./server lo restituisce al posto
// del client a cookie: così service e repository esistenti girano invariati, con
// la stessa RLS e le stesse RPC del sito. Fuori da `runWithChannelClient` il
// comportamento di `createClient()` non cambia.
// =============================================================================
import { AsyncLocalStorage } from 'node:async_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';

interface ChannelStore {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: SupabaseClient<any, any, any>;
  channel: 'whatsapp';
  /** Superficie verificata dal server e firmata nel JWT dell'agente. */
  surface?: 'web' | 'telegram' | 'whatsapp';
}

const storage = new AsyncLocalStorage<ChannelStore>();

export function currentChannelStore(): ChannelStore | undefined {
  return storage.getStore();
}

export function runWithChannelClient<T>(store: ChannelStore, fn: () => Promise<T>): Promise<T> {
  return storage.run(store, fn);
}
