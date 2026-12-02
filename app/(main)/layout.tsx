// =============================================================================
// app/(main)/layout.tsx
// Layout condiviso per tutte le pagine autenticate.
// Legge la sessione server-side e inietta orgName/email nella sidebar.
// =============================================================================

import { Suspense } from 'react';
import { requireCustomerSession } from '@/modules/identity/workspace';
import { getLowStockAlerts } from '@/modules/inventory/service';
import { countUnreadActivity } from '@/modules/activity/service';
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

  // Conteggi del chrome (scorte basse, avvisi non letti del feed «Attività», UX-21): best-effort e
  // IN PARALLELO. Erano due attese in fila prima di ogni pagina; se una fallisce il layout non si ferma.
  const [alerts, unread] = await Promise.allSettled([getLowStockAlerts(), countUnreadActivity()]);
  const lowStockCount = alerts.status === 'fulfilled' ? alerts.value.length : 0;
  const activityUnread = unread.status === 'fulfilled' ? unread.value : 0;

  return (
    <div className="flex min-h-screen bg-bg">
      <AppSidebar
        orgName={session.organizationName}
        userEmail={session.email}
        lowStockCount={lowStockCount}
      />
      <main className="flex-1 flex flex-col min-h-screen overflow-y-auto min-w-0">
        <AppTopbar lowStockCount={lowStockCount} activityUnread={activityUnread} />
        <MobileChrome
          variant="customer"
          orgName={session.organizationName}
          userEmail={session.email}
          lowStockCount={lowStockCount}
          activityUnread={activityUnread}
        />
        <ToastProvider>
          {/* Feedback "Salvato" post-redirect (creazione ingrediente/ricetta/…) */}
          <Suspense fallback={null}>
            <FlashToast />
          </Suspense>
          <div className="flex-1 pb-24 lg:pb-0">
            {children}
          </div>
        </ToastProvider>
      </main>
    </div>
  );
}
