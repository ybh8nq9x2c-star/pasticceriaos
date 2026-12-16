// =============================================================================
// app/(main)/layout.tsx
// Layout condiviso per tutte le pagine autenticate.
// Legge la sessione server-side e inietta orgName/email nella sidebar.
// =============================================================================

import { Suspense } from 'react';
import { requireCustomerSession } from '@/modules/identity/workspace';
import { NoticeProvider } from '@/components/shared/NoticeProvider';
import { getStockAlertKeys } from '@/modules/inventory/service';
import { countUnreadActivity } from '@/modules/activity/service';
import type { ChannelAccess } from '@/modules/whatsapp/access';
import { readChannel } from './dashboard/read-channel';
import { myOpenWork } from '@/modules/whatsapp/work-service';
import { ReadyProvider } from '@/components/today/ReadyBadge';
import { AppSidebar } from '@/components/layout/AppSidebar';
import { AppTopbar } from '@/components/layout/AppTopbar';
import { MobileChrome } from '@/components/layout/MobileChrome';
import { ToastProvider } from '@/components/ui/Toast';
import { FlashToast } from '@/components/ui/FlashToast';

export default async function MainLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Authoritative customer-workspace guard: redirects suppliers to /supplier and
  // unauthenticated users to /login BEFORE any customer data is rendered.
  const session = await requireCustomerSession();

  // Conteggi del chrome (scorte basse, avvisi non letti del feed «Attività», UX-21) e stato del
  // canale (redesign §8): best-effort e IN PARALLELO; se una lettura fallisce il layout non si
  // ferma e il canale semplicemente non si mostra (mai un falso «non collegato»: vedi access.ts).
  const [alerts, unread, channelRead, work] = await Promise.allSettled([
    getStockAlertKeys(),
    countUnreadActivity(),
    readChannel(session.orgId, session.role),
    session.role === 'viewer' ? 0 : myOpenWork().then(w => w.ready),
  ]);
  const stockKeys = alerts.status === 'fulfilled' ? alerts.value : null;
  const lowStockCount = stockKeys?.length ?? 0;
  const activityUnread = unread.status === 'fulfilled' ? unread.value : 0;
  const channel: ChannelAccess = channelRead.status === 'fulfilled' ? channelRead.value : { kind: 'none' };

  return (
    <ReadyProvider key={`${session.orgId}:${session.userId}:${session.role}`} count={work.status === 'fulfilled' ? work.value : null}>
      <NoticeProvider scope={`${session.orgId}:${session.userId}`} stockKeys={stockKeys}
        unread={unread.status === 'fulfilled' ? unread.value : null}>
        <div className="flex min-h-screen bg-bg">
          <AppSidebar
            orgName={session.organizationName}
            userEmail={session.email}
            lowStockCount={lowStockCount}
            channel={channel}
          />
          <main className="flex-1 flex flex-col min-h-screen overflow-y-auto min-w-0">
            <AppTopbar activityUnread={activityUnread} canCreateOrder={session.role !== 'viewer'} />
            <MobileChrome
              variant="customer"
              orgName={session.organizationName}
              userEmail={session.email}
              lowStockCount={lowStockCount}
              activityUnread={activityUnread}
              channel={channel}
            />
            <ToastProvider>
              {/* Feedback "Salvato" post-redirect (creazione ingrediente/ricetta/…) */}
              <Suspense fallback={null}>
                <FlashToast />
              </Suspense>
              <div className="flex-1 pb-[calc(var(--tabbar-h,56px)+2.5rem)] lg:pb-0">
                {children}
              </div>
            </ToastProvider>
          </main>
        </div>
      </NoticeProvider>
    </ReadyProvider>
  );
}
