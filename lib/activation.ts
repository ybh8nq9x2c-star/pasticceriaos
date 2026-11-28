// =============================================================================
// lib/activation.ts — checklist di attivazione GIORNO 1 (logica pura).
// Il sistema nuovo sembra "calmo" ma è vuoto: questa checklist rende visibile
// COSA caricare e COSA si sblocca — niente tour invadenti: sparisce da sola
// quando il percorso scelto è completo.
//
// V6 (PB-07, principio 9): il primo uso deve produrre un numero utile. Il
// titolare sceglie UNA traccia — prima ricetta, prima consegna, primo piano — e
// i contatori valgono per quella traccia, non per tutta l'organizzazione.
// Il traguardo della traccia «prima ricetta» è «so quanto costa una porzione di
// un mio prodotto» (una ricetta con costo per porzione calcolabile), non «ho
// importato le ricette». La cassa resta facoltativa in ogni traccia.
//
// La scelta della traccia vive su QUESTO dispositivo (localStorage): nessuna
// colonna esistente di `organizations` è adatta e non serve schema nuovo per
// un'abitudine di navigazione. Vedi UX_REMEDIATION_REPORT.md § V6.
// =============================================================================

export interface ActivationCounts {
  ingredients: number;
  ingredientsWithThreshold: number;
  ingredientsWithPrice: number;
  recipes: number;
  /** Ricette attive con costo per porzione calcolabile (v_recipe_costs). */
  costedRecipes: number;
  /** Prima ricetta attiva con ingredienti ma costo incompleto (per «Completa il costo»). */
  firstIncompleteRecipeId: string | null;
  suppliers: number;
  completedReceipts: number;
  completedPlans: number;
  posReady: boolean;
  posConfigured: boolean;
  /** P8 round 2: false = stato della cassa o della sua configurazione non letto. */
  posKnown?: boolean;
}

export type ActivationTrack = 'recipe' | 'delivery' | 'plan';
export const ACTIVATION_TRACKS: ActivationTrack[] = ['recipe', 'delivery', 'plan'];

export interface ActivationTask {
  key: string;
  title: string;
  /** Cosa si SBLOCCA facendolo (valore operativo, non feature). */
  unlocks: string;
  href: string;
  done: boolean;
  /** UX-10: passo facoltativo (es. cassa) — non pesa sul progresso. */
  optional?: boolean;
  /** UX-10: percorsi alternativi equivalenti (es. importa vs parti da zero). */
  choices?: { label: string; href: string }[];
  /** V6: il passo che chiude la traccia (il «numero utile»). */
  goal?: boolean;
  /** P8 round 2: la fonte del passo non ha risposto: né fatto né da fare, «non verificabile». */
  unknown?: boolean;
}

export interface ActivationTrackView {
  track: ActivationTrack;
  label: string;
  /** Il risultato concreto della traccia, in lingua di bottega. */
  goal: string;
  tasks: ActivationTask[];
  /** Passi obbligatori fatti / totali (la cassa facoltativa non conta). */
  done: number;
  total: number;
  pct: number;
  complete: boolean;
}

export const TRACK_META: Record<ActivationTrack, { label: string; goal: string }> = {
  recipe:   { label: 'Prima ricetta',   goal: 'So quanto costa una porzione di un mio prodotto' },
  delivery: { label: 'Prima consegna',  goal: 'La merce arrivata è a magazzino, con lotti e quantità' },
  plan:     { label: 'Primo piano',     goal: 'Ho prodotto e il magazzino si è scaricato da solo' },
};

const posTask = (c: ActivationCounts): ActivationTask => ({
  key: 'pos',
  title: 'Collega la cassa',
  unlocks: 'Ogni scontrino entrerà da solo e scalerà il banco.',
  href: '/sales/pos',
  // Considerata "fatta" anche se hanno solo iniziato la config: non tutti hanno un POS.
  done: c.posReady || c.posConfigured,
  // UX-10: senza cassa l'attivazione deve poter arrivare al 100%.
  optional: true,
  unknown: c.posKnown === false && !(c.posReady || c.posConfigured),
});

const recipesTask = (c: ActivationCounts, unlocks: string): ActivationTask => ({
  key: 'recipes',
  title: 'La tua prima ricetta',
  unlocks,
  href: '/recipes/import',
  done: c.recipes > 0,
  choices: [
    { label: 'Ho già un ricettario', href: '/recipes/import' },
    { label: 'Parto dalla prima ricetta', href: '/recipes/new' },
  ],
});

const ingredientsTask = (c: ActivationCounts, unlocks: string): ActivationTask => ({
  key: 'ingredients',
  title: 'Carica i tuoi ingredienti',
  unlocks,
  href: '/ingredients/new',
  done: c.ingredients > 0,
});

function tasksFor(track: ActivationTrack, c: ActivationCounts): ActivationTask[] {
  switch (track) {
    case 'recipe':
      // L'import crea gli ingredienti che mancano: niente passo «ingredienti» a parte.
      return [
        recipesTask(
          c,
          'Hai già un ricettario? Importalo da testo, CSV o PDF e rivedi prima di salvare. Gli ingredienti nuovi si creano da soli.',
        ),
        {
          key: 'first-cost',
          title: 'Sai quanto costa una porzione',
          unlocks:
            'Ti chiediamo solo i prezzi che mancano e il prezzo di vendita: vedi costo a porzione e margine stimato sugli ingredienti.',
          href: c.firstIncompleteRecipeId ? `/recipes/${c.firstIncompleteRecipeId}/costo` : '/recipes',
          done: c.costedRecipes > 0,
          goal: true,
        },
        posTask(c),
      ];
    case 'delivery':
      return [
        {
          key: 'supplier',
          title: 'Aggiungi il fornitore',
          unlocks: 'Con il fornitore la consegna si collega all’ordine e al DDT.',
          href: '/suppliers/new',
          done: c.suppliers > 0,
        },
        ingredientsTask(c, 'Gli ingredienti sono le righe che ricevi: senza, il DDT non ha dove entrare.'),
        {
          key: 'first-receipt',
          title: 'Ricevi la prima consegna',
          unlocks: 'Il primo carico vero: da qui le scorte di magazzino iniziano a contare.',
          href: '/receipts/new',
          done: c.completedReceipts > 0,
          goal: true,
        },
        {
          key: 'thresholds',
          title: 'Imposta le scorte minime',
          unlocks: 'Senza soglie il magazzino non ti avvisa quando stai per restare senza.',
          href: '/inventory',
          done: c.ingredients > 0 && c.ingredientsWithThreshold > 0,
          optional: true,
        },
        posTask(c),
      ];
    case 'plan':
      return [
        recipesTask(c, 'Il piano produce ricette: importa il ricettario o crea la prima ricetta.'),
        {
          key: 'first-plan',
          title: 'Completa il primo piano di produzione',
          unlocks: 'Confermi cosa hai prodotto: il magazzino scala gli ingredienti e mette i pezzi a banco.',
          href: '/production/new',
          done: c.completedPlans > 0,
          goal: true,
        },
        posTask(c),
      ];
  }
}

export function buildActivationTrack(c: ActivationCounts, track: ActivationTrack): ActivationTrackView {
  const tasks = tasksFor(track, c);
  const required = tasks.filter((t) => !t.optional);
  const done = required.filter((t) => t.done).length;
  const pct = required.length === 0 ? 100 : Math.round((done / required.length) * 100);
  return {
    track,
    label: TRACK_META[track].label,
    goal: TRACK_META[track].goal,
    tasks,
    done,
    total: required.length,
    pct,
    complete: pct >= 100,
  };
}

export function buildActivationTracks(c: ActivationCounts): Record<ActivationTrack, ActivationTrackView> {
  return {
    recipe: buildActivationTrack(c, 'recipe'),
    delivery: buildActivationTrack(c, 'delivery'),
    plan: buildActivationTrack(c, 'plan'),
  };
}

/**
 * La card si mostra? Con una traccia scelta: finché quella traccia non è
 * completa. Senza scelta: finché nessuna traccia è completa (un'organizzazione
 * che ha già ottenuto un primo risultato non riceve la checklist da capo).
 */
export function shouldShowActivation(
  tracks: Record<ActivationTrack, ActivationTrackView>,
  chosen: ActivationTrack | null,
): boolean {
  if (chosen) return !tracks[chosen].complete;
  return !ACTIVATION_TRACKS.some((t) => tracks[t].complete);
}

// ── Persistenza della scelta, su questo dispositivo ─────────────────────────

export function activationTrackStorageKey(orgId: string): string {
  return `bakeryos:activation-track:v1:${orgId}`;
}

export function parseActivationTrack(raw: string | null | undefined): ActivationTrack | null {
  return raw === 'recipe' || raw === 'delivery' || raw === 'plan' ? raw : null;
}
