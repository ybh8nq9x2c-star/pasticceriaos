// =============================================================================
// lib/italian.ts — «del burro», «della farina», «delle uova».
//
// La home scrive «Manca il prezzo del burro»: serve la preposizione articolata
// davanti al nome dell'ingrediente così com'è in anagrafica. La regola è
// prudente: si declina solo quando genere e numero sono certi (parola nota, o
// desinenza -o / -a non ambigua); in ogni altro caso si usa il nome fra
// virgolette («di «Mix 3 cereali»»), che è sempre corretto. Puro e testato.
// =============================================================================

type Form = 'ms' | 'fs' | 'mp' | 'fp';

// Parole comuni di laboratorio che la desinenza non decide (-e, plurali, prestiti).
const KNOWN: Record<string, Form> = {
  latte: 'ms', miele: 'ms', sale: 'ms', pepe: 'ms', lievito: 'ms', cacao: 'ms', riso: 'ms', aceto: 'ms',
  caffe: 'ms', caffè: 'ms', te: 'ms', tè: 'ms', yogurt: 'ms', rum: 'ms', pane: 'ms', seme: 'ms', limone: 'ms',
  glucosio: 'ms', mascarpone: 'ms', lime: 'ms', zenzero: 'ms', amido: 'ms', strutto: 'ms', burro: 'ms',
  zucchero: 'ms', olio: 'ms', cioccolato: 'ms', tuorlo: 'ms', albume: 'ms', uovo: 'ms',
  panna: 'fs', farina: 'fs', noce: 'fs', fecola: 'fs', vaniglia: 'fs', cannella: 'fs', frutta: 'fs', ricotta: 'fs',
  margarina: 'fs', gelatina: 'fs', confettura: 'fs', marmellata: 'fs', crema: 'fs', pasta: 'fs', glassa: 'fs',
  semola: 'fs', acqua: 'fs', uvetta: 'fs', granella: 'fs',
  uova: 'fp', mandorle: 'fp', nocciole: 'fp', noci: 'fp', fragole: 'fp', mele: 'fp', pere: 'fp', ciliegie: 'fp',
  amarene: 'fp', arance: 'fp', albicocche: 'fp', pesche: 'fp', more: 'fp', gocce: 'fp', scaglie: 'fp', codette: 'fp',
  tuorli: 'mp', albumi: 'mp', lamponi: 'mp', pistacchi: 'mp', pinoli: 'mp', limoni: 'mp', mirtilli: 'mp',
  canditi: 'mp', semi: 'mp', fichi: 'mp', datteri: 'mp', anacardi: 'mp', fiocchi: 'mp',
};

const VOWEL = /^[aeiouàèéìòù]/;
/** s + consonante, z, gn, ps, pn, x, y: «lo zucchero», «gli gnocchi». */
const IMPURE = /^(?:s[^aeiouàèéìòù]|z|gn|ps|pn|x|y)/;

function formOf(word: string): Form | null {
  if (KNOWN[word]) return KNOWN[word];
  if (!/^[a-zàèéìòù]+$/.test(word) || word.length < 3) return null;
  if (word.endsWith('o')) return 'ms';
  if (word.endsWith('a')) return 'fs';
  return null;
}

function articled(word: string, form: Form): string {
  const vowel = VOWEL.test(word);
  switch (form) {
    case 'ms': return vowel ? `dell’${word}` : IMPURE.test(word) ? `dello ${word}` : `del ${word}`;
    case 'fs': return vowel ? `dell’${word}` : `della ${word}`;
    case 'mp': return vowel || IMPURE.test(word) ? `degli ${word}` : `dei ${word}`;
    case 'fp': return `delle ${word}`;
  }
}

/**
 * «del burro» · «della farina 00» · «dell’olio di semi» · «delle uova».
 * Sigle, marche e nomi che iniziano con una cifra restano come sono, fra
 * virgolette: «di «Mix 3 cereali»».
 */
export function ofIngredient(name: string): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  const [first, ...rest] = clean.split(' ');
  // Una parola tutta maiuscola di più lettere è una sigla o una marca: non si declina.
  const acronym = first.length > 1 && first === first.toUpperCase() && first !== first.toLowerCase();
  const form = acronym ? null : formOf(first.toLowerCase());
  if (!form) return `di «${clean}»`;
  return [articled(first.toLowerCase(), form), ...rest].join(' ');
}

/** «burro», «farina 00 e uova», «burro, panna e uova»: elenco con la congiunzione finale. */
export function listIt(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}
