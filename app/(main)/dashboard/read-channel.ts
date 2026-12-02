import { channelAccess, type ChannelAccess } from '@/modules/whatsapp/access';
import { getLinkStatus } from '@/modules/whatsapp/link';
import { metaConfigFromEnv } from '@/modules/whatsapp/meta';
import { isChannelSessionConfigured } from '@/modules/whatsapp/session';
import { readTelegramBenchConfig } from '@/modules/whatsapp/telegram';

/**
 * Stato del canale per la home. Lo stato del collegamento si chiede al DB solo
 * se WhatsApp è configurato in questo ambiente; qualunque errore diventa
 * «niente da mostrare»: il canale non è mai un requisito della home.
 */
export async function readChannel(organizationId: string, role: string): Promise<ChannelAccess> {
  const telegramBenchOrgId = readTelegramBenchConfig(process.env)?.organizationId ?? null;
  const whatsappConfigured = metaConfigFromEnv() !== null && isChannelSessionConfigured();
  const needsStatus = whatsappConfigured && telegramBenchOrgId !== organizationId;
  const linkStatus = needsStatus ? await getLinkStatus().then((s) => s.status).catch(() => null) : null;
  return channelAccess({
    organizationId, role, telegramBenchOrgId, whatsappConfigured, linkStatus,
    displayNumber: process.env.WHATSAPP_DISPLAY_NUMBER?.trim() || null,
  });
}
