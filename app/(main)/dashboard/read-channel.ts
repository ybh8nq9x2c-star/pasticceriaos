import { cache } from 'react';
import { channelAccess, type ChannelAccess } from '@/modules/whatsapp/access';
import { getLinkStatus } from '@/modules/whatsapp/link';
import { metaConfigFromEnv } from '@/modules/whatsapp/meta';
import { isChannelSessionConfigured } from '@/modules/whatsapp/session';
import { readTelegramBenchConfig } from '@/modules/whatsapp/telegram';

/**
 * Stato del canale per la home. Lo stato del collegamento si chiede al DB solo
 * se WhatsApp è configurato in questo ambiente; qualunque errore diventa
 * «niente da mostrare»: il canale non è mai un requisito della home.
 * `cache`: layout (sidebar, menu «Altro») e home la chiedono nella stessa richiesta: una sola lettura.
 */
export const readChannel = cache(async function readChannel(_organizationId: string, role: string): Promise<ChannelAccess> {
  const telegramBench = isChannelSessionConfigured() && readTelegramBenchConfig(process.env) !== null;
  const whatsappConfigured = metaConfigFromEnv() !== null && isChannelSessionConfigured();
  const telegramLinkStatus = telegramBench ? await getLinkStatus('telegram').then((s) => s.status).catch(() => null) : null;
  const needsStatus = whatsappConfigured && telegramLinkStatus !== 'active';
  const linkStatus = needsStatus ? await getLinkStatus('whatsapp').then((s) => s.status).catch(() => null) : null;
  return channelAccess({
    role, telegramBench, telegramLinkStatus, whatsappConfigured, linkStatus,
    displayNumber: process.env.WHATSAPP_DISPLAY_NUMBER?.trim() || null,
  });
});
