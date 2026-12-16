// =============================================================================
// app/(main)/settings/page.tsx
// Impostazioni organizzazione — Server Component.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { requireSession, getFiscalProfile } from '@/modules/identity/service';
import { PageHeader } from '@/components/ui/PageHeader';
import { FiscalProfileForm } from '@/components/settings/FiscalProfileForm';
import { ChannelLinkCard } from '@/components/settings/ChannelLinkCard';
import { TeamAccessCard } from '@/components/settings/TeamAccessCard';
import { getTeamOverview, type TeamOverview } from '@/modules/identity/team';
import { getLinkStatus, type LinkStatus } from '@/modules/whatsapp/link';
import { metaConfigFromEnv } from '@/modules/whatsapp/meta';
import { isChannelSessionConfigured } from '@/modules/whatsapp/session';
import { readTelegramChannel, telegramLive } from '@/modules/whatsapp/telegram';

export const metadata: Metadata = { title: 'Impostazioni' };

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
      <div className="px-6 py-4 border-b border-divider bg-bg">
        <h2 className="text-base font-bold text-ink">{title}</h2>
      </div>
      <div className="px-6 py-1 divide-y divide-divider">{children}</div>
    </div>
  );
}

function Row({ label, value, badge }: { label: string; value: string; badge?: string }) {
  return (
    <div className="flex items-center justify-between py-3.5">
      <span className="text-sm text-ink-muted">{label}</span>
      <div className="flex items-center gap-2">
        {badge && (
          <span className="px-2 py-0.5 rounded-full bg-success-light text-success-strong text-xs font-semibold">
            {badge}
          </span>
        )}
        <span className="text-sm font-medium text-ink">{value}</span>
      </div>
    </div>
  );
}

// Allineato all'enum org_role del DB: owner | baker | viewer.
const ROLE_LABELS: Record<string, string> = {
  owner:  'Titolare',
  baker:  'Responsabile laboratorio',
  viewer: 'Operatore (sola lettura)',
};

export default async function SettingsPage() {
  const session = await requireSession();
  const fiscal = await getFiscalProfile();
  const roleLabel = ROLE_LABELS[session.role] ?? session.role;
  // Lo stato del collegamento non deve mai impedire di aprire le Impostazioni.
  const noLink: LinkStatus = { status: 'none', displayHint: null, verifiedAt: null, codeExpiresAt: null, lastSeenAt: null };
  const whatsapp: LinkStatus = await getLinkStatus('whatsapp').catch(() => noLink);
  const whatsappConfigured = metaConfigFromEnv() !== null && isChannelSessionConfigured();
  // Telegram: produzione (bot pubblico) o banco di prova locale, deciso solo dall'ambiente (modules/whatsapp/telegram.ts).
  const telegramChannel = readTelegramChannel(process.env);
  const telegramBench = telegramChannel.state === 'bench';
  const telegram: LinkStatus = telegramLive(telegramChannel) ? await getLinkStatus('telegram').catch(() => noLink) : noLink;
  // Configurazione incompleta: lo si dice senza dettagli. I nomi di ciò che manca sono nei log del server
  // (route del webhook): il titolare di una pasticceria non gestisce il server e non deve vederli.
  const telegramProblem = telegramChannel.state === 'incomplete'
    ? 'Telegram non è ancora pronto: la configurazione del server è incompleta e i messaggi al bot non vengono elaborati.'
    : null;
  // Persone e accessi: solo il titolare (lo ricontrolla il database). Un errore non blocca le Impostazioni.
  const team: TeamOverview | null = session.role === 'owner' ? await getTeamOverview().catch(() => null) : null;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto space-y-6">
      <PageHeader title="Impostazioni" subtitle="Account e organizzazione" />

      {/* Account */}
      <SectionCard title="Account">
        <Row label="Email" value={session.email} />
        <Row label="Ruolo" value={roleLabel} badge="Attivo" />
      </SectionCard>

      {/* Organizzazione */}
      <SectionCard title="Organizzazione">
        <Row label="Nome" value={session.organizationName} />
        <Row label="ID organizzazione" value={session.organizationId.slice(0, 8) + '…'} />
      </SectionCard>

      {session.role === 'owner' && <SectionCard title="Gestione economica">
        <Link href="/settings/costi" className="inline-flex min-h-11 items-center font-semibold link">Costi mensili</Link>
      </SectionCard>}

      {/* Dati fiscali (profilo P.IVA introdotto in onboarding, completabile qui) */}
      <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
        <div className="px-6 py-4 border-b border-divider bg-bg">
          <h2 className="text-base font-bold text-ink">Dati fiscali</h2>
        </div>
        <FiscalProfileForm initial={fiscal} canEdit={session.role === 'owner'} />
      </div>

      {/* Persone e accessi: inviti, ruoli, rimozioni (solo titolare) */}
      {session.role === 'owner' && (
        <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
          <div className="px-6 py-4 border-b border-divider bg-bg">
            <h2 className="text-base font-bold text-ink">Persone e accessi</h2>
          </div>
          {team
            ? <TeamAccessCard overview={team} />
            : <p className="px-6 py-5 text-sm text-ink-muted" data-testid="team-unavailable">Non riesco a leggere le persone della pasticceria in questo momento. Riprova fra poco.</p>}
        </div>
      )}

      {/* WhatsApp: ognuno collega il PROPRIO numero da qui, mai dalla chat */}
      <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
        <div className="px-6 py-4 border-b border-divider bg-bg">
          <h2 className="text-base font-bold text-ink">WhatsApp</h2>
        </div>
        <ChannelLinkCard
          channel="whatsapp"
          initial={whatsapp}
          configured={whatsappConfigured}
          businessNumber={process.env.WHATSAPP_DISPLAY_NUMBER?.trim() || null}
        />
      </div>

      {/* Telegram: ognuno collega la PROPRIA chat privata da qui (produzione o banco di prova locale) */}
      <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
        <div className="px-6 py-4 border-b border-divider bg-bg">
          <h2 className="text-base font-bold text-ink">{telegramBench ? 'Telegram di prova (solo in locale)' : 'Telegram'}</h2>
        </div>
        <ChannelLinkCard
          channel="telegram"
          initial={telegram}
          configured={telegramLive(telegramChannel)}
          bench={telegramBench}
          botUsername={telegramChannel.state === 'production' ? telegramChannel.config.botUsername : null}
          problem={telegramProblem}
        />
      </div>

      {/* Soglie stock */}
      <SectionCard title="Soglie magazzino">
        <div className="py-4 space-y-2">
          <p className="text-sm text-ink-muted">
            Dopo il primo movimento, apri la scheda in <Link className="link" href="/ingredients">Ingredienti</Link>
            {' '}e imposta la «Soglia minima» nella sezione Riordino. Con zero disattivi l’avviso.
          </p>
          <p className="text-sm text-ink-muted">
            Quando la giacenza scende sotto la soglia, controlla il
            {' '}<Link className="link" href="/inventory?vista=riordino">riordino in Magazzino</Link>.
            Se il saldo è negativo, verifica prima la quantità.
          </p>
        </div>
      </SectionCard>

      {/* Canale invio ordini */}
      <SectionCard title="Invio ordini ai fornitori">
        <div className="py-4 space-y-2">
          <p className="text-sm text-ink-muted">
            <span className="font-medium text-ink">Fornitori collegati (marketplace):</span>{' '}
            gli ordini creati dal Marketplace arrivano direttamente nel workspace del fornitore,
            che ne aggiorna lo stato fino alla consegna.
          </p>
          <p className="text-sm text-ink-muted">
            <span className="font-medium text-ink">Fornitori solo-email:</span>{' '}
            {process.env.ORDER_DISPATCH_WEBHOOK_URL
              ? 'l\'invio email automatico è configurato; l\'esito viene registrato nello storico stato di ogni ordine.'
              : 'l\'invio email automatico non è configurato: segnando un ordine come "inviato" la trasmissione resta manuale e lo storico stato lo riporta esplicitamente.'}
          </p>
        </div>
      </SectionCard>

      {/* Cassa / POS */}
      <SectionCard title="Cassa (POS)">
        <div className="py-4 space-y-2">
          <p className="text-sm text-ink-muted">
            Collega i prodotti del registratore di cassa alle ricette: ogni scontrino emesso scarica
            automaticamente il magazzino in base alla distinta base.
          </p>
          <Link href="/sales/pos" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">
            Gestisci mappature POS →
          </Link>
        </div>
      </SectionCard>
    </div>
  );
}
