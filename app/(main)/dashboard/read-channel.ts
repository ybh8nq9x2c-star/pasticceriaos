import { cache } from 'react';
import { channelAccess, type ChannelAccess } from '@/modules/whatsapp/access';
import { getLinkStatus } from '@/modules/whatsapp/link';
import { metaConfigFromEnv } from '@/modules/whatsapp/meta';
import { isChannelSessionConfigured } from '@/modules/whatsapp/session';
import { readTelegramChannel, telegramLive } from '@/modules/whatsapp/telegram';

/**
 * Stato del canale per la home. Lo stato del collegamento si chiede al DB solo
 * se il canale è attivo in questo ambiente; qualunque errore diventa
 * «niente da mostrare»: il canale non è mai un requisito della home.
 * `cache`: layout (sidebar, menu «Altro») e home la chiedono nella stessa richiesta: una sola lettura.
 */
export const readChannel = cache(async function readChannel(_organizationId: string, role: string): Promise<ChannelAccess> {
  const telegram = readTelegramChannel(process.env);
  const telegramBench = telegram.state === 'bench';
  const telegramBot = telegram.state === 'production' ? telegram.config.botUsername : null;
  const whatsappConfigured = metaConfigFromEnv() !== null && isChannelSessionConfigured();
  const telegramLinkStatus = telegramLive(telegram) ? await getLinkStatus('telegram').then((s) => s.status).catch(() => null) : null;
  const needsStatus = whatsappConfigured && telegramLinkStatus !== 'active';
  const linkStatus = needsStatus ? await getLinkStatus('whatsapp').then((s) => s.status).catch(() => null) : null;
  return channelAccess({
    role, telegramBench, telegramBot, telegramLinkStatus, whatsappConfigured, linkStatus,
    displayNumber: process.env.WHATSAPP_DISPLAY_NUMBER?.trim() || null,
  });
});
