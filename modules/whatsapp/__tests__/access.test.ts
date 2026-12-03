import { describe, expect, it } from 'vitest';
import { channelAccess, type ChannelAccessInput } from '../access';

const base: ChannelAccessInput = {
  organizationId: 'org-a', role: 'owner', telegramBenchOrgId: null,
  whatsappConfigured: false, linkStatus: null, displayNumber: null,
};

describe('accesso al canale sulla home', () => {
  it('niente configurato: nessun accesso mostrato', () => {
    expect(channelAccess(base)).toEqual({ kind: 'none' });
  });

  it('banco di prova Telegram: solo per la pasticceria di prova', () => {
    expect(channelAccess({ ...base, telegramBenchOrgId: 'org-a' })).toEqual({ kind: 'telegram_test' });
    expect(channelAccess({ ...base, telegramBenchOrgId: 'org-b' })).toEqual({ kind: 'none' });
    // Il mittente di prova è la chat del titolare: agli altri profili non si annuncia.
    expect(channelAccess({ ...base, telegramBenchOrgId: 'org-a', role: 'baker' })).toEqual({ kind: 'none' });
    expect(channelAccess({ ...base, telegramBenchOrgId: 'org-a', role: 'viewer', whatsappConfigured: true, linkStatus: 'none' })).toEqual({ kind: 'none' });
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
