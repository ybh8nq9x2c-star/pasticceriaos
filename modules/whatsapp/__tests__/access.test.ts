import { describe, expect, it } from 'vitest';
import { channelAccess, type ChannelAccessInput } from '../access';

const base: ChannelAccessInput = {
  role: 'owner', telegramBench: false, telegramLinkStatus: null,
  whatsappConfigured: false, linkStatus: null, displayNumber: null,
};

describe('accesso al canale sulla home', () => {
  it('niente configurato: nessun accesso mostrato', () => {
    expect(channelAccess(base)).toEqual({ kind: 'none' });
  });

  it('banco di prova Telegram: annunciato solo a chi ha collegato la PROPRIA chat', () => {
    // Dalla 095 non esiste più «la pasticceria di prova» né un mittente predisposto del titolare:
    // la chat di prova vale per la persona che l'ha collegata con il proprio account, qualunque ruolo abbia.
    const bench = { ...base, telegramBench: true };
    expect(channelAccess({ ...bench, telegramLinkStatus: 'active' })).toEqual({ kind: 'telegram_test' });
    expect(channelAccess({ ...bench, telegramLinkStatus: 'active', role: 'baker' })).toEqual({ kind: 'telegram_test' });
    expect(channelAccess({ ...bench, telegramLinkStatus: 'active', role: 'viewer' })).toEqual({ kind: 'telegram_test' });
    // Banco acceso ma chat di questa persona non collegata: nessun annuncio della chat (non è sua), ma lo stato
    // esplicito con il passo per collegarla (redesign §8). Stato non letto: niente, come prima.
    for (const status of ['none', 'pending', 'expired'] as const) {
      expect(channelAccess({ ...bench, telegramLinkStatus: status })).toEqual({ kind: 'telegram_link' });
    }
    expect(channelAccess({ ...bench, telegramLinkStatus: null })).toEqual({ kind: 'none' });
    expect(channelAccess({ ...bench, telegramLinkStatus: 'none', role: '' })).toEqual({ kind: 'none' });
    // Banco spento: un collegamento Telegram rimasto nel database non annuncia nulla.
    expect(channelAccess({ ...base, telegramBench: false, telegramLinkStatus: 'active' })).toEqual({ kind: 'none' });
    // Il collegamento Telegram di un altro non nasconde lo stato WhatsApp di questa persona.
    expect(channelAccess({ ...bench, telegramLinkStatus: 'none', whatsappConfigured: true, linkStatus: 'none', role: 'viewer' })).toEqual({ kind: 'whatsapp_link' });
  });

  it('Telegram in produzione: chi ha collegato la PROPRIA chat scrive al bot; gli altri vedono come collegarla', () => {
    const live = { ...base, telegramBot: 'BakeryOsProvaBot' };
    for (const role of ['owner', 'baker', 'viewer']) {
      expect(channelAccess({ ...live, role, telegramLinkStatus: 'active' })).toEqual({ kind: 'telegram_active', href: 'https://t.me/BakeryOsProvaBot' });
    }
    for (const status of ['none', 'pending', 'expired'] as const) {
      expect(channelAccess({ ...live, telegramLinkStatus: status })).toEqual({ kind: 'telegram_connect' });
    }
    // Stato non letto o persona senza ruolo: non si afferma nulla.
    expect(channelAccess({ ...live, telegramLinkStatus: null })).toEqual({ kind: 'none' });
    expect(channelAccess({ ...live, telegramLinkStatus: 'none', role: '' })).toEqual({ kind: 'none' });
    // Bot non attivo (configurazione assente o incompleta): un collegamento rimasto nel database non annuncia nulla.
    expect(channelAccess({ ...base, telegramBot: null, telegramLinkStatus: 'active' })).toEqual({ kind: 'none' });
    // Dove WhatsApp è configurato, chi non ha collegato Telegram vede lo stato WhatsApp.
    expect(channelAccess({ ...live, telegramLinkStatus: 'none', whatsappConfigured: true, linkStatus: 'none' })).toEqual({ kind: 'whatsapp_link' });
  });

  it('WhatsApp collegato: link al numero business, se pubblicato', () => {
    const active = { ...base, whatsappConfigured: true, linkStatus: 'active' as const };
    expect(channelAccess({ ...active, displayNumber: '+39 011 555 0100' })).toEqual({ kind: 'whatsapp_active', href: 'https://wa.me/390115550100' });
    expect(channelAccess(active)).toEqual({ kind: 'whatsapp_active', href: null });
  });

  it('WhatsApp configurato ma non collegato: l’invito a collegare il PROPRIO numero va a ogni membro', () => {
    const open = { ...base, whatsappConfigured: true, linkStatus: 'none' as const };
    expect(channelAccess(open)).toEqual({ kind: 'whatsapp_link' });
    expect(channelAccess({ ...open, linkStatus: 'expired' })).toEqual({ kind: 'whatsapp_link' });
    // ADR 015: ognuno collega il proprio numero; chi non ha un ruolo nell'organizzazione no.
    expect(channelAccess({ ...open, role: 'baker' })).toEqual({ kind: 'whatsapp_link' });
    expect(channelAccess({ ...open, role: 'viewer' })).toEqual({ kind: 'whatsapp_link' });
    expect(channelAccess({ ...open, role: '' })).toEqual({ kind: 'none' });
  });

  it('stato del collegamento non letto: non si afferma nulla', () => {
    expect(channelAccess({ ...base, whatsappConfigured: true, linkStatus: null })).toEqual({ kind: 'none' });
  });
});
