// =============================================================================
// lib/activation.ts — checklist di attivazione GIORNO 1 (logica pura).
// Il sistema nuovo sembra "calmo" ma è vuoto: senza soglie niente alert, senza
// prezzi niente food cost, senza mappature il POS non scala. Questa checklist
// rende visibile COSA caricare e COSA si sblocca — niente tour invadenti:
// sparisce da sola quando tutto è attivo.
// =============================================================================

export interface ActivationCounts {
  ingredients: number;
  ingredientsWithThreshold: number;
  ingredientsWithPrice: number;
  recipes: number;
  completedReceipts: number;
  completedPlans: number;
  posReady: boolean;
  posConfigured: boolean;
}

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
}

export function buildActivationTasks(c: ActivationCounts): { tasks: ActivationTask[]; pct: number } {
  const tasks: ActivationTask[] = [
    {
      key: 'ingredients',
      title: 'Carica i tuoi ingredienti',
      unlocks: 'Senza ingredienti niente ricette, ordini né magazzino.',
      href: '/ingredients/new',
      done: c.ingredients > 0,
    },
    {
      key: 'thresholds',
      title: 'Imposta le scorte minime',
      unlocks: 'Senza soglie il magazzino non ti avvisa MAI quando stai per restare senza.',
      href: '/inventory',
      done: c.ingredients > 0 && c.ingredientsWithThreshold > 0,
    },
    {
      key: 'prices',
      title: 'Metti i prezzi d’acquisto',
      unlocks: 'Senza prezzi il food cost delle ricette resta vuoto.',
      href: '/ingredients',
      done: c.ingredientsWithPrice > 0,
    },
    {
      key: 'recipes',
      title: 'Le tue ricette',
      unlocks: 'Le ricette collegano produzione, banco e costi. Hai già un ricettario? Importalo da testo, CSV o PDF e rivedi prima di salvare.',
      href: '/recipes/import',
      done: c.recipes > 0,
      choices: [
        { label: 'Ho già un ricettario', href: '/recipes/import' },
        { label: 'Parto dalla prima ricetta', href: '/recipes/new' },
      ],
    },
    {
      key: 'first-flow',
      title: 'Primo ricevimento o prima produzione',
      unlocks: 'Il primo movimento vero: da qui i numeri iniziano a contare.',
      href: '/receipts/new',
      done: c.completedReceipts > 0 || c.completedPlans > 0,
      choices: [
        { label: 'Ricevi merce', href: '/receipts/new' },
        { label: 'Pianifica la produzione', href: '/production/new' },
      ],
    },
    {
      key: 'pos',
      title: 'Collega la cassa',
      unlocks: 'Ogni scontrino entrerà da solo e scalerà il banco.',
      href: '/sales/pos',
      // Considerata "fatta" anche se hanno solo iniziato la config: non tutti hanno un POS.
      done: c.posReady || c.posConfigured,
      // UX-10: senza cassa l'attivazione deve poter arrivare al 100%.
      optional: true,
    },
  ];
  const required = tasks.filter((t) => !t.optional);
  const done = required.filter((t) => t.done).length;
  return { tasks, pct: Math.round((done / required.length) * 100) };
}
