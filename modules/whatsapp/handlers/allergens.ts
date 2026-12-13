// Stesso servizio di Produzione. L'anteprima della ricetta non sostituisce mai la scheda di un lotto.
import { z } from 'zod';
import { ALLERGENS, printAllowed, type LotLabel } from '@/modules/production/allergens';
import { getDeclaration, getRecipeAllergens, recentLotLabels, searchLotLabels } from '@/modules/production/allergen-service';
import { READERS, type ReadAction } from '../contract';
import { siteLink } from '../site-link';

const schema = z.object({
  recipeId: z.string().uuid().optional(),
  ingredientProductId: z.string().uuid().optional(),
  lot: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,64}$/).optional(),
  today: z.boolean().optional(),
  label: z.boolean().optional(),
}).strict().refine(q => q.ingredientProductId
  ? !q.recipeId && !q.lot && !q.today && !q.label
  : !!(q.recipeId || q.lot || q.today || q.label));

const date = (day: string) => day.split('-').reverse().join('/');
const link = (path: string, label: string) => [label, siteLink(path)].filter(Boolean).join(' · ');
const register = () => link('/production#etichette', 'Produzione › Etichette di laboratorio');
const oneLine = (s: string) => s.replace(/\s+/gu, ' ').trim();

function findings({ contains, traces, issues }: Pick<LotLabel, 'contains' | 'traces' | 'issues'>) {
  const lines: string[] = [];
  if (issues.length) {
    lines.push('Dati incompleti. Verifica gli allergeni con il laboratorio.');
    lines.push(...issues.slice(0, 3).map(issue => '• ' + oneLine(issue)));
    if (issues.length > 3) lines.push(`Altre verifiche in sospeso · ${issues.length - 3}`);
  }
  if (contains.length) lines.push('Contiene ' + contains.join(', '));
  if (traces.length) lines.push('Può contenere tracce di ' + traces.join(', '));
  if (!lines.length) lines.push('Le schede non riportano allergeni o tracce. Questo dato non certifica l’assenza di allergeni.');
  return lines;
}

// Il riepilogo completo resta in testa anche quando l’elenco delle fonti non entra in un messaggio.
function ingredientLine(item: LotLabel['ingredients'][number], composition: boolean) {
  const facts = [oneLine(item.name), composition && oneLine(item.composition),
    item.contains.length && 'contiene ' + item.contains.join(', '),
    item.traces.length && 'possibili tracce di ' + item.traces.join(', ')];
  return '• ' + facts.filter(Boolean).join(' · ');
}

function sources(ingredients: LotLabel['ingredients']) {
  const values = ingredients.filter(i => i.contains.length || i.traces.length).map(i => ingredientLine(i, false));
  return values.length && values.join('\n').length <= 1200 ? ['Dalle schede degli ingredienti', ...values] : [];
}

const names = new Map<string, string>(ALLERGENS.map(a => [a.code, a.label]));

async function ingredient(id: string, name: string) {
  const sheet = await getDeclaration(id);
  const path = link(`/ingredients/${id}#allergeni`, 'Ingredienti › Allergeni e composizione');
  if (!sheet?.reviewedAt || sheet.stale || !sheet.source.trim() || !sheet.composition.trim()
    || [...sheet.contains, ...sheet.traces].some(code => !names.has(code))) {
    return [name, sheet?.stale ? 'La scheda del fornitore è da aggiornare.' : 'Manca una scheda del fornitore verificata.',
      'Verifica gli allergeni con il laboratorio.', path];
  }
  return [
    `${name} · Scheda del fornitore`,
    ...findings({ contains: sheet.contains.map(c => names.get(c)!), traces: sheet.traces.map(c => names.get(c)!), issues: [] }),
    'Composizione · ' + oneLine(sheet.composition),
    'Fonte · ' + oneLine(sheet.source), path,
  ];
}

function lotLines(lot: LotLabel, today: string, detail: boolean) {
  const allowed = printAllowed(lot, today);
  const expiry = !lot.expiresOn ? 'Scadenza da verificare'
    : lot.expiresOn < today ? 'Lotto scaduto il ' + date(lot.expiresOn)
      : 'Scadenza ' + date(lot.expiresOn);
  const lines = [
    `${oneLine(lot.name)} · ${lot.kind === 'base' ? 'Semilavorato' : 'Prodotto finito'} · Lotto ${lot.lot}`,
    `Produzione ${date(lot.producedOn)} · ${expiry}`,
    ...findings(lot),
  ];
  if (detail && lot.ingredients.length) {
    // Niente ingredienti tagliati a metà. Per le ricette lunghe resta la composizione sulla scheda del lotto.
    const composition = lot.ingredients.map(i => ingredientLine(i, true)).join('\n');
    if (composition.length <= 1600) lines.push(lot.issues.length ? 'Composizione parziale' : 'Composizione', composition);
    else lines.push('Per la composizione leggi la scheda del lotto in Produzione.');
  }
  if (allowed) {
    lines.push(link(`/production?lotto=${encodeURIComponent(lot.lot)}#etichette`, 'Produzione › Stampa etichetta per uso interno'));
  } else {
    lines.push('Stampa bloccata. Verifica il lotto con il laboratorio.');
  }
  return lines;
}

export const allergens: ReadAction<z.infer<typeof schema>> = {
  id: 'production.allergens', kind: 'read', domain: 'produzione', roles: READERS, schema,
  effects: 'Consulta le schede degli ingredienti, la ricetta attuale o i lotti registrati. La stampa si avvia dal sito.',
  service: 'production.getDeclaration / getRecipeAllergens / recentLotLabels / searchLotLabels',
  async answer({ recipeId, ingredientProductId, lot, label, today }, ctx) {
    if (lot) {
      const [row] = await searchLotLabels(lot);
      if (!row || (recipeId && recipeId !== row.recipeId) || (today && row.producedOn !== ctx.today)) {
        return ['Non trovo un lotto corrispondente. Controlla il codice completo e chiedi al laboratorio.', register()];
      }
      return lotLines(row, ctx.today, true);
    }
    // Un semilavorato compare anche fra gli ingredienti. La sua fonte è la ricetta del laboratorio.
    const base = ingredientProductId
      ? ctx.catalog.recipes.find(r => r.preparation?.productId === ingredientProductId)
      : undefined;
    if (ingredientProductId && !base) {
      const item = ctx.catalog.ingredients.find(i => i.id === ingredientProductId);
      return item ? ingredient(item.id, oneLine(item.name)) : ['Non trovo questo ingrediente nel catalogo della pasticceria.'];
    }

    const recipe = base ?? ctx.catalog.recipes.find(r => r.id === recipeId);
    if (recipeId && !recipe) return ['Non trovo questa ricetta nel catalogo della pasticceria.'];
    if (recipe && !today && !label) {
      const summary = await getRecipeAllergens(recipe.id);
      return [
        `${oneLine(recipe.name)} · Ricetta attuale, inclusi i semilavorati`,
        ...findings(summary),
        ...sources(summary.ingredients),
        'Al banco controlla il lotto sul vassoio. Scrivimi il codice completo per leggere la sua scheda.',
        link(`/recipes/${recipe.id}#titolo-allergeni`, 'Ricette › Allergeni della ricetta'),
      ];
    }

    const rows = await recentLotLabels({ recipeId, producedOn: today ? ctx.today : undefined });
    const title = [recipe && oneLine(recipe.name), today ? `Lotti prodotti oggi (${date(ctx.today)})` : 'Lotti recenti'].filter(Boolean).join(' · ');
    if (!rows.length) return [title, 'Nessun lotto registrato per questa ricerca. Verifica con il laboratorio.', register()];
    const lines = [title, 'Controlla il codice sul vassoio. I lotti dello stesso prodotto possono avere composizioni diverse.'];
    let shown = 0;
    for (const row of rows) {
      const block = lotLines(row, ctx.today, false);
      if (shown >= 8 || (shown > 0 && [...lines, ...block].join('\n').length > 3400)) break;
      lines.push(...block);
      shown++;
    }
    if (shown < rows.length) lines.push(`Elenco parziale. Lotti mostrati, dal più recente · ${shown}.`);
    lines.push('Scrivimi il codice completo per la scheda del singolo lotto.', register());
    return lines;
  },
};
