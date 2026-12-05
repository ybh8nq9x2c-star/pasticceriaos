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
  // Le due letture partono insieme (prima WhatsApp aspettava Telegram: un giro di rete in più sul
  // layout di ogni pagina). Quella di WhatsApp si usa solo se serve, come prima.
  const [telegramLinkStatus, whatsappStatus] = await Promise.all([
    telegramLive(telegram) ? getLinkStatus('telegram').then((s) => s.status).catch(() => null) : null,
    whatsappConfigured ? getLinkStatus('whatsapp').then((s) => s.status).catch(() => null) : null,
  ]);
  const needsStatus = whatsappConfigured && telegramLinkStatus !== 'active';
  const linkStatus = needsStatus ? whatsappStatus : null;
  return channelAccess({
    role, telegramBench, telegramBot, telegramLinkStatus, whatsappConfigured, linkStatus,
    displayNumber: process.env.WHATSAPP_DISPLAY_NUMBER?.trim() || null,
  });
});
