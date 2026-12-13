import { z } from 'zod';

// Allegato II, reg. (UE) 1169/2011. Il fornitore indica la specie, non una generica voce "glutine".
export const ALLERGENS = [
  { code: 'wheat', label: 'Grano (frumento)', group: 'Cereali contenenti glutine' },
  { code: 'spelt', label: 'Farro (grano)', group: 'Cereali contenenti glutine' },
  { code: 'khorasan', label: 'Grano khorasan', group: 'Cereali contenenti glutine' },
  { code: 'rye', label: 'Segale', group: 'Cereali contenenti glutine' },
  { code: 'barley', label: 'Orzo', group: 'Cereali contenenti glutine' },
  { code: 'oats', label: 'Avena', group: 'Cereali contenenti glutine' },
  { code: 'triticale', label: 'Triticale (grano e segale)', group: 'Cereali contenenti glutine' },
  { code: 'almond', label: 'Mandorle', group: 'Frutta a guscio' },
  { code: 'hazelnut', label: 'Nocciole', group: 'Frutta a guscio' },
  { code: 'walnut', label: 'Noci', group: 'Frutta a guscio' },
  { code: 'cashew', label: 'Anacardi', group: 'Frutta a guscio' },
  { code: 'pecan', label: 'Noci di pecan', group: 'Frutta a guscio' },
  { code: 'brazil', label: 'Noci del Brasile', group: 'Frutta a guscio' },
  { code: 'pistachio', label: 'Pistacchi', group: 'Frutta a guscio' },
  { code: 'macadamia', label: 'Noci di macadamia', group: 'Frutta a guscio' },
  { code: 'crustacean', label: 'Crostacei', group: 'Altri allergeni' },
  { code: 'egg', label: 'Uova', group: 'Altri allergeni' },
  { code: 'fish', label: 'Pesce', group: 'Altri allergeni' },
  { code: 'peanut', label: 'Arachidi', group: 'Altri allergeni' },
  { code: 'soy', label: 'Soia', group: 'Altri allergeni' },
  { code: 'milk', label: 'Latte', group: 'Altri allergeni' },
  { code: 'celery', label: 'Sedano', group: 'Altri allergeni' },
  { code: 'mustard', label: 'Senape', group: 'Altri allergeni' },
  { code: 'sesame', label: 'Sesamo', group: 'Altri allergeni' },
  { code: 'sulphite', label: 'Anidride solforosa e solfiti', group: 'Altri allergeni' },
  { code: 'lupin', label: 'Lupini', group: 'Altri allergeni' },
  { code: 'mollusc', label: 'Molluschi', group: 'Altri allergeni' },
] as const;

export type Declaration = {
  source: string; composition: string; contains: string[]; traces: string[];
  reviewedAt: string | null; revision: string; stale: boolean;
};
export type RecipeReview = {
  expiryDays: number | null; traces: string[]; reviewedAt: string | null; revision: string; stale: boolean;
};

export type LotLabel = {
  id: string; recipeId: string; name: string; lot: string; producedOn: string;
  expiresOn: string | null; kind: 'base' | 'finished'; contains: string[]; traces: string[];
  issues: string[]; ingredients: { name: string; composition: string; contains: string[]; traces: string[] }[];
};
const validCodes = new Set<string>(ALLERGENS.map(a => a.code));
const codeList = z.array(z.string().refine(code => validCodes.has(code), 'Allergene sconosciuto.'))
  .max(ALLERGENS.length).refine(a => new Set(a).size === a.length, 'Allergene ripetuto.');
const reviewFields = {
  id: z.string().uuid(),
  revision: z.string().regex(/^(?:new|[a-f0-9-]{36}):[a-f0-9]{32}$/, 'Ricarica la scheda prima di salvarla.'),
  reviewed: z.literal('on', { errorMap: () => ({ message: 'Conferma di aver verificato i dati.' }) }),
  traces: codeList,
};
export const declarationSchema = z.object({
  ...reviewFields, source: z.string().trim().min(1).max(200), composition: z.string().trim().min(1).max(1000),
  contains: codeList,
}).refine(row => !row.contains.some(code => row.traces.includes(code)),
  'Lo stesso allergene non può essere sia presente sia indicato come possibile traccia.');
export const recipeReviewSchema = z.object({
  ...reviewFields,
  expiryDays: z.string().regex(/^\d{1,4}$/, 'Indica i giorni alla scadenza.').pipe(z.coerce.number().int().min(0).max(3650)),
});
const node = z.object({
  id: z.string().uuid(), name: z.string().min(1), kind: z.enum(['ingredient', 'recipe', 'lot', 'issue']),
  source: z.string().nullable().optional(), composition: z.string().nullable().optional(),
  contains: codeList.optional(), traces: codeList.optional(), issue: z.string().optional(),
  revision: z.string().uuid().optional(),
});
export type AllergenIssue = { id: string; kind: 'ingredient' | 'recipe' | 'lot' | 'issue'; message: string };
export function allergenSummary(raw: unknown) {
  const present = new Set<string>();
  const possible = new Set<string>();
  const included = new Set<string>();
  const ingredients: LotLabel['ingredients'] = [];
  const problems: AllergenIssue[] = [];
  const names = (codes: Set<string>) => ALLERGENS.filter(a => codes.has(a.code)).map(a => a.label);
  const items = z.array(node).parse(raw);
  for (const row of items) {
    if (row.kind === 'lot') continue;
    if (row.kind === 'issue' || row.issue || !row.traces || !row.revision ||
      (row.kind === 'ingredient' && (!row.contains || !row.composition?.trim() || !row.source?.trim()))) {
      problems.push({ id: row.id, kind: row.kind, message: row.name + ' · ' + (row.issue || 'scheda da verificare') });
      continue;
    }
    for (const code of row.traces) possible.add(code);
    if (row.kind === 'ingredient') {
      const current = new Set(row.contains);
      for (const code of current) present.add(code);
      // Lo stesso articolo può entrare direttamente e attraverso una base.
      const key = row.id + ':' + row.revision;
      if (included.has(key)) continue;
      included.add(key);
      ingredients.push({ name: row.name, composition: row.composition!, contains: names(current),
        traces: names(new Set(row.traces.filter(c => !current.has(c)))) });
    }
  }
  for (const code of present) possible.delete(code);
  const issues = [...new Set(problems.map(p => p.message))];
  if (!items.some(n => n.kind === 'recipe')) issues.push('Verifica di laboratorio mancante.');
  if (!ingredients.length) issues.push('Composizione non disponibile.');
  return { contains: names(present), traces: names(possible), issues, problems, ingredients };
}

export function printAllowed(label: LotLabel, today: string) {
  return label.issues.length === 0 && label.ingredients.length > 0 && !!label.expiresOn &&
    label.expiresOn >= today && label.producedOn <= today;
}
