# components/ — Agent Guide

Design system BakeryOs + componenti di dominio. **Mobile + desktop sono entrambi
first-class** (vincolo di prodotto): ogni componente deve reggere su entrambi.

## Struttura

```
ui/        Design system riutilizzabile (Button, Card, Modal, BottomSheet, DataTable,
           PageHeader, Toast, Stepper, StatusBadge, EmptyState, Skeleton…).
           ← USA QUESTI. Non reinventare bottoni/card/modali ad-hoc.
layout/    AppSidebar, AppTopbar, MobileChrome, OrgBadge, navConfig.ts
shared/    Cross-workspace: ConfirmDialog, Logo, NotificationBell, ThemeToggle, UserAvatar
marketplace/, receipts/, suppliers/   Componenti specifici di dominio (client where needed)
```

## Regole

- **Navigazione = `layout/navConfig.ts`** è l'unica fonte di verità (sidebar, topbar/
  breadcrumb, bottom-nav mobile, per entrambi i workspace). Aggiungi voci lì, non nelle pagine.
- **Icone: solo `lucide-react`** (parte del design system). Niente SVG inline ad-hoc o altre librerie.
- **Server vs client**: i componenti sono Server Component salvo necessità (`'use client'`
  solo per stato/interattività — es. `useActionState` (React 19) nelle form delle action).
- **Mobile**: `MobileChrome` + `BottomSheet` + bottom-nav sono il pattern mobile. Verifica i
  layout su viewport stretto; vedi `MOBILE_QA_CHECKLIST.md` in root.
- **Styling**: Tailwind con i token del tema (`tailwind.config.ts`). Usa classi semantiche
  esistenti (`bg-success-light`, `text-ink-muted`, …) invece di colori hardcodati.

## Anti-pattern

- ❌ Duplicare un componente `ui/` con varianti locali: estendi quello esistente via props.
- ❌ Voci di menu / rotte hardcodate fuori da `navConfig.ts`.
- ❌ Colori/spaziature magiche invece dei token Tailwind del design system.
- ❌ `'use client'` su componenti che non hanno bisogno di interattività.

> ⚠️ In `components/marketplace/` esistono file `.fuse_hidden*`: artefatti di
> filesystem, non sorgenti. Ignorali (e valuta di rimuoverli).

## Validazione

`npm run typecheck`. UI/mobile: e2e `e2e/tests/60-faseF-mobile.spec.ts` + checklist mobile.

## V7 (S3) — componenti nuovi

- `ui/SourceStamp.tsx` + `lib/source-status.ts`: **ogni sezione con dati** mostra «Dati letti alle hh:mm» o
  «Fonte non disponibile: <cosa> · tentativo delle hh:mm · Riprova» (nota vincolante 2 del firm-off S3). Le pagine
  leggono con `settleSources` e passano `sectionSource([...reads])`. Mai un vuoto che sembra vero.
- `today/ContextSwitcher.tsx`: preferenza di **vista** (cookie `bakeryos_vista_v1`, `lib/work-context.ts`), non un
  permesso. Nessuna UI di ruoli. `today/ResumeQueue.tsx`: coda dal server (ricevimenti con ultima riga, bozze di
  piano/import di tutta l'org, ADR 011) + bozze del dispositivo (vendita, carrello, chiusura banco).
- `shared/useWorkDraft.ts`: stessa interfaccia di `useDeviceDraft`, ma la bozza è sul server (piano, import);
  `DraftResumeBanner` / `DraftSavedNote` con `where="server"` dicono dove vive. Nuovi tipi di bozza server solo
  con migration (vincolo `work_drafts_kind_check`) e schema Zod in `modules/work-drafts/schemas.ts`.
- `banco/QuickSale.tsx` (vendita a tap, stesso write-path della vendita manuale) e `banco/CounterCloseForm.tsx`.
- `portal/PortalAccessProblem.tsx`: scaduto / non più attivo / non valido / disservizio (`modules/portal/access.ts`).
- Tablet 768 px: tabelle e griglie a due colonne da `md`, tre colonne solo da `xl` (Oggi titolare) o `lg` (Ricevi).

## Redesign console (dicembre 2026) — regole visive

L'unica specifica visiva corrente è [`docs/design/DESIGN_SYSTEM.md`](../docs/design/DESIGN_SYSTEM.md)
(brief e decisioni in `docs/design/DESIGN_BRIEF.md`, stato in `docs/design/DESIGN_HANDOFF.md`). In breve:

- **Colore**: `primary` è antracite (azione, link, selezione), **non** il marchio. Il marchio è `accent` e compare
  solo nel logo e nel segno della voce attiva: mai testo, dati o stati. «Da fare» usa `todo`. Focus = `focus` (blu).
- **Testo**: scala `xs` 14 / `sm` 15 / `base` 17; nelle pagine operative (`.f0b-page`) il testo di lavoro è 17 px.
  `text-micro` (12) solo per tacche `aria-hidden` dei grafici. Niente `text-[Npx]`, niente maiuscoletto.
  Numeri: `tnum` (Atkinson tabulare); `font-mono` è solo cifre tabulari, il monospazio vero resta a `code`/`kbd`.
- **Link**: in linea `.link` (sottolineato sempre); con icona figlia (`›`, chevron Lucide) niente sottolineatura a
  riposo (`.link:has(> svg)`). Mai `.link` su voci di menu, schede, pulsanti.
- **Pulsanti**: preferisci `ui/Button`. Al massimo **un pulsante pieno per modulo o riquadro**, uno per coda (la prima
  voce); gli altri contornati (`docs/design/DESIGN_SYSTEM.md` §4).
  Raggio 10 (`rounded-lg`), riquadri 12 (`rounded-xl`). Bersagli ≥ 44 px su touch: `coarse:` per alzare,
  `fine:` per stringere solo con il mouse. Etichette lunghe vanno a capo, mai fuori dal bordo: su `Button` serve
  `!whitespace-normal` (la base ha `whitespace-nowrap` e `cn` non fonde le classi in conflitto).
- **Scelte e filtri**: selezionato = `primary-light` + `ink` 700 (non pieno), `aria-pressed` se è un pulsante,
  `aria-current` se è un link nell'indirizzo. Caselle 20 px dentro una `<label>` da 44 px (`-m-3 p-3`).
- **Schede** (`WarehouseTabs`, `SalesTabs`): sottolineate; sotto `sm` vanno a capo.
- **Tabelle larghe**: dentro un contenitore `overflow-x-auto`, mai tagliate da `overflow-hidden`.
- **Controllo**: `bash scripts/e2e/local.sh design after` (schermate 375/768/1024/1440 × chiaro/scuro con contrasto,
  testo < 14 px, bersagli < 44 px, fuori bordo e testo fuori dal proprio controllo nel `report.json`;
  `DESIGN_MATRIX=full` per ogni pagina a tutte le viewport più 1024 touch); `node e2e/design/compare.mjs` per prima/dopo.

