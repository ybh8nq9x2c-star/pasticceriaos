# Design System — BakeryOS Console

Unica specifica visiva corrente. Fonte dei valori: `app/globals.css` (variabili) e `tailwind.config.ts`
(nomi delle classi). Le pagine usano solo i nomi qui sotto; niente esadecimali nelle pagine.
Direzione e motivazioni: [`DESIGN_BRIEF.md`](DESIGN_BRIEF.md).

## 1. Colore

Tre famiglie che non si mescolano: **neutri** (superfici, testo, azioni), **marchio** (solo segni non
informativi), **stati** (sempre accompagnati da testo).

| Token (classe) | Chiaro | Scuro | Uso |
|---|---|---|---|
| `bg` | `#F5F5F3` | `#111214` | fondo pagina |
| `surface` / `surface-2` | `#FFFFFF` | `#17181B` / `#1C1D20` | sidebar, riquadri, righe |
| `surface-offset` | `#EFEFEC` | `#24262A` | hover, campi spenti, fondi secondari |
| `border` / `divider` | `#E3E3DF` / `#ECECE8` | `#2E3035` / `#26282C` | bordi 1 px, separatori di riga |
| `ink` | `#1D2024` | `#ECEDEE` | testo |
| `ink-muted` | `#5B6068` | `#A6ABB3` | testo secondario informativo (≥ 4,5:1 su tutte le superfici) |
| `ink-faint` | `#A1A5AB` | `#4A4E55` | **solo** decorazione (icone `aria-hidden`, separatori) |
| `primary` | `#1D2024` | `#ECEDEE` | azione principale, link, selezione. È antracite: **non è il marchio** |
| `primary-light` / `primary-soft` | `#ECECE9` / ink 28% | `#2A2C31` / ink 30% | fondo e bordo dell'elemento selezionato |
| `accent` | `#A0521C` | `#E0A46E` | marchio: logo, segno della voce attiva. **Mai testo, mai dati, mai stati** |
| `focus` | `#2563EB` | `#79A8FF` | anello di focus 2 px, scostamento 2 px |

### Stati (testo + colore, mai solo colore)

| Stato | Etichetta | Testo (`-strong`) chiaro/scuro | Fondo (`-light`) | Pallino |
|---|---|---|---|---|
| `success` | Registrato, Completato | `#2E6B2F` / `#9AD9A5` | `#EDF6EC` / `#18291B` | pieno |
| `info` | Atteso | `#1E40AF` / `#A9C7FF` | `#EEF3FF` / `#17233D` | pieno |
| `warning` | Da verificare, parziale, fonte non disponibile | `#8A4B08` / `#F7C77E` | `#FFF6E5` / `#2E2512` | pieno |
| `danger` | Errore, bloccante, sotto zero che ferma | `#B42318` / `#FF8A80` | `#FEF1F0` / `#331816` | pieno |
| `todo` | Da fare | `ink` | — | pieno `ink` |

Decisioni sostituite: il marrone `#92400E` non è più primary; `info` non coincide più con il primary;
la voce attiva non usa più il fondo crema (`bg-primary-light` era `#FEF3C7`); niente intestazioni crema
(`.cream-heading` diventa neutra).

## 2. Tipografia

Atkinson Hyperlegible self-hosted. **Pesi reali: 400 e 700.** `font-medium` (500) rende 400 e
`font-semibold` (600) rende 700: nessuno stato o selezione può dipendere da `font-medium`. Cifre
tabulari native (`tabular-nums`): '1111' e '0000' hanno la stessa larghezza a 400 e 700. Lo zero
barrato è un glifo del font (leggibilità), non un difetto.

| Classe | Dimensione / interlinea | Uso |
|---|---|---|
| `text-micro` | 12 / 16 | **solo** tacche ridondanti dei grafici (`aria-hidden`, la tabella equivalente porta il dato) |
| `text-xs` | 14 / 20 | metadati brevi nel chrome (badge, contatori nei pallini da 20 px) |
| `text-sm` | 15 / 22 | testo secondario, navigazione, celle dense |
| `text-base` / `text-md` | 17 / 26 | testo operativo |
| `text-lg` | 19 / 28 | titolo di riquadro |
| `text-xl` | 21 / 28 | titolo di sezione |
| `text-2xl` | 24 / 32 | titolo di pagina (telefono) |
| `text-3xl` | 30 / 38 | titolo di pagina (desktop), numero principale |

Pagine operative (`.f0b-page`, ora anche dettaglio documento e ricevimento): `text-xs` → 15 px,
`text-sm` → 17 px. Nessun titolo operativo in maiuscolo; badge in tondo. Numeri: `tnum` o `font-mono`
(che ora è Atkinson con cifre tabulari); unità subito dopo, `text-ink-muted`, mai a capo da sola.
`code`/`kbd` restano monospazio.

**Dimensione del testo del browser.** I valori in px sopra valgono con il testo del browser a 16 px (il
predefinito). Nel codice la scala, il corpo e le regole di `.f0b-page` sono in `rem` (17 px = `1.0625rem`):
chi sceglie un testo più grande nelle impostazioni del browser lo ottiene in tutte le pagine. Niente
`font-size` in px per testo che si legge; restano in px solo le iniziali dell'avatar e il marchio, che
riempiono un riquadro fisso. Una griglia
a una colonna è `grid-cols-1`, non la traccia `auto`, che con il testo grande si allarga oltre lo schermo. I punti di rottura del layout restano in px: con il testo molto grande la
colonna non si restringe come con lo zoom (verifica in `reports/design/README.md`).

**Testo molto grande (`bigtext:`).** Variante Tailwind `@media (max-width: 19.5em)`: nelle media query `em` è
il testo del browser, quindi scatta quando lo schermo è stretto *rispetto al testo* (375 px con il testo da
20 px in su; a 16 px mai su schermi da 320 px in su, quindi l'aspetto normale non cambia). Sotto `bigtext:`:
pulsanti e badge vanno a capo dentro sé stessi e non superano il contenitore (il pulsante cresce in altezza,
almeno 44 px); le righe titolo + badge vanno a capo. La barra in basso ha una soglia sua, `tabwrap:`
(`@media (max-width: 22.25em)`: 356 px a 16 px, 375 px da 17 px in su): sotto, le colonne uguali diventano voci
larghe quanto la loro etichetta intera (icona accanto al testo), che vanno a capo su più righe. A 16 px su 320 px
la barra è quindi su due righe (su `3182f86` era una riga con «Produzione» e «Magazzino» tagliate); da 360 px in su a 16 px resta una riga da
56 px. Le etichette della barra sono `text-xs` in rem (14 px a 16 px) e crescono col testo, senza tetto.
L'altezza vera della riga delle voci è in `--tabbar-h`
(56 px di partenza, aggiornata da `MobileChrome`): le barre appiccicate sopra la barra usano
`bottom-[calc(var(--tabbar-h,56px)+env(safe-area-inset-bottom))]` e il fondo delle pagine
`pb-[calc(var(--tabbar-h,56px)+2.5rem)]`, mai 56 px scritti a mano. Un `min-w-[12rem]` in una riga che va a capo
è `min-w-[min(12rem,100%)]`. Prova: `e2e/design/bigtext.cjs` (separata dallo zoom, che resta in `zoom.cjs`).

## 3. Spazio, raggi, ombre

| Token | Valore |
|---|---|
| Spaziatura | scala Tailwind 4 px; riquadro `p-4` telefono, `p-5` da `sm`; fra sezioni `space-y-6` |
| Raggi | `sm` 6 · `md` 8 · `lg` 10 (pulsanti, campi) · `xl` 12 (riquadri, dialoghi) · `2xl` 14 (non usato dalle pagine) · `full` (pillole, pallini) |
| Ombre | `sm` quasi nulla (riquadri si reggono sul bordo) · `md` menu · `lg` dialoghi |

## 4. Componenti

| Componente | Regola |
|---|---|
| `Button` primary | pieno antracite, testo bianco; **al massimo uno per modulo o riquadro** (l'azione che chiude quel modulo). Nelle code (CauseQueue «Eccezioni, per causa», «Cose da fare oggi») **al massimo uno per coda**: pieno la prima voce, le altre contornate; su Oggi, se c'è il blocco «piano fermo»/«Prepara il piano», il pieno è solo quello. Da confermare mostra due code, quindi due pieni. **Elenchi di card ripetute** (ordini al telefono): l'azione di ogni card è contornata; il pieno resta all'azione della pagina. **Ricerca e moduli accessori** di una pagina elenco («Cerca», «Collega» con chiave): contornati |
| `Button` secondary | contorno `border`, testo `ink` |
| `Button` ghost | testo `ink-muted`, hover `surface-offset` |
| `Button` danger | pieno `danger` solo per l'effetto distruttivo confermato |
| Link (`.link`) | testo `primary`, grassetto, sottolineatura 1 px sempre visibile; mai su voci di navigazione, schede, pulsanti. Un link da solo (in una cella, in fondo a una riga, «← Indietro») è un bersaglio come un pulsante: `inline-flex items-center coarse:min-h-[44px]` (44 px su touch). Solo il link dentro una frase resta alto quanto la riga |
| Link con icona (`.link` + `<svg>` figlio) | «Apri il piano ›», «Dettaglio ›», righe con chevron: niente sottolineatura a riposo (l'icona è l'affordance), sottolineata in hover. Regola CSS unica `.link:has(> svg)` |
| Riga-link con importo | testo `ink` + chevron, nessuna sottolineatura: il numero non si sottolinea mai |
| Altezze | `sm` 32 · `md` 40 · `lg` 44; su touch (`coarse:`) minimo 44. Variante `fine:` (mouse) per stringere solo dove su touch si resta a 44 (barre del grafico vendite) |
| Etichette lunghe nei pulsanti a tutta larghezza | vanno a capo (`!whitespace-normal`: la base di `Button` ha `whitespace-nowrap` e `cn` non fonde le classi; altezza ≥ 44) invece di uscire dal bordo |
| `Badge` | tondo, `text-xs` grassetto, fondo `-light` + testo `-strong` |
| `PageHeader` | titolo `text-2xl`/`3xl`, sottotitolo `ink-muted`, azioni a destra; nessun riquadro colorato |
| `Card` | `surface-2`, bordo 1 px, raggio `xl`, ombra `sm` |
| Schede (`WarehouseTabs`, `SalesTabs`) | sottolineate: attiva = testo `ink` 700 + barra 2 px `ink`; contatore come badge `warning`. Sotto `sm` le schede vanno a capo (tutte visibili, nessuna tagliata); da `sm` una riga |
| Contatori nel chrome | pallino 20 px, `text-xs` 700; il numero è ripetuto nel nome accessibile |
| Canale (`ChannelChip`) | home: riga discreta sotto il titolo; sidebar: sopra l'organizzazione; telefono: nel menu «Altro». Stesse parole ovunque (`channelCopy`). Niente banner |
| `SourceStamp` | `text-sm` `ink-muted`; giù = `warning-strong` + «Riprova» |
| `QuantityFact` | numero 700 tabulare, unità `ink-muted`, stato testuale con pallino |
| Sidebar | `surface`, voci `text-sm` 40 px (44 px su touch, es. tablet 1024 orizzontale; logo 44×44); attiva = `primary-light` + testo `ink` 700 + icona `accent` |
| Topbar | 56 px su `bg`; percorso a sinistra; «Nuovo ordine» **secondario** (contorno), 40 px, 44 su touch |
| Filtri a pillola | `rounded-full`, bordo `border`; attivo = fondo `primary-light` + testo `ink` 700 (mai solo colore); `aria-pressed` se è un pulsante, `aria-current` se è un link nell'indirizzo (Documenti); ≥ 44 px su touch |
| Casella di spunta | quadrato 20 px (`h-5 w-5`, `accent-primary`) dentro una `<label>` che porta il bersaglio a 44 px (`-m-3 p-3`); mai `<label>` annidate |
| Campi (`input`, `select`, `textarea`) | altezza minima 44 px, testo ≥ `text-sm` (17 px nella pagina), bordo `border`, fuoco = anello `focus-ring`; segnaposto `ink-muted` con opacità 1 (regola globale `::placeholder`, contrasto ≥ 4,5:1) |
| Tabelle | sempre dentro un contenitore `overflow-x-auto` (la tabella scorre, la pagina no); intestazioni `text-xs` 700 `ink-muted` ammesse perché ripetono il nome della colonna, il dato nelle celle resta ≥ 14 px |
| Pannello di autenticazione | accesso e registrazione (`app/(auth)/layout.tsx`): da `lg` pannello sinistro neutro (`surface` + bordo, icone `ink-muted`), modulo a destra su `bg`; nessuna illustrazione, marchio solo nel logo; un solo pulsante pieno |
| Focus | `outline: 2px solid var(--color-focus)`, `outline-offset: 2px` su ogni elemento interattivo |
| Disabled | opacità 50%, nessun puntatore; loading = spinner + `aria-busy` |
| Motion | 160 ms; `prefers-reduced-motion` azzera animazioni e transizioni |

## 5. Layout e responsive

| Larghezza | Struttura |
|---|---|
| < 768 | barra superiore + bottom nav (Oggi · Produzione · Banco · Magazzino · Altro); una colonna |
| 768–1023 | come telefono, griglie a due colonne da `md` |
| 1024–1279 | sidebar a icone 68 px + topbar |
| ≥ 1280 | sidebar 240 px con etichette |

Contenuto: `max-w-6xl` per Oggi, `max-w-5xl` per liste e analisi, dettagli a due colonne da `lg`.

## 6. Stati di pagina

| Stato | Resa |
|---|---|
| Dati presenti | fatto principale in alto, poi eccezioni e azione, poi storico (`details`) |
| Vuoto reale | frase che dice cosa manca + un'azione (`EmptyState`) |
| Caricamento | `Skeleton` con le dimensioni del contenuto |
| Fonte non disponibile | `SourceStamp` `unavailable` + frase «Non posso dire…»; **mai** zero o vuoto |
| Dati parziali | `SourceStamp` `partial` + nota «Dato non definitivo» (`warning`) |
| Sola lettura | azioni di scrittura assenti, testo che lo dice dove serve |
| Errore e recupero | messaggio vicino al comando, dati inseriti conservati, «Riprova» |
