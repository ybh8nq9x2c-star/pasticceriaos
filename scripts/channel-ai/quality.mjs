// scripts/channel-ai/quality.mjs — ricalcolo della qualità delle frasi scritte, senza chiamate.
//   «prima»  = esiti SALVATI dal lancio a pagamento (data/risultati-paid.json), codice di allora;
//   «dopo»   = le stesse risposte dei modelli rieseguite sul codice di adesso (replay/risultati-replay.json,
//              `run.sh replay`): cambia solo ciò che decide BakeryOs.
// Ogni risposta sta in UNA di cinque classi, decise dalle attese del corpus di adesso (scritte nel file di replay):
//   risposta utile · chiarimento pertinente · aiuto generico · operazione sbagliata · altra risposta non attesa.
// Uso: node scripts/channel-ai/quality.mjs [cartella]   (predefinita reports/channel-ai) → QUALITA.md
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] ?? 'reports/channel-ai';
const saved = JSON.parse(readFileSync(path.join(dir, 'data/risultati-paid.json'), 'utf8'));
const replay = JSON.parse(readFileSync(path.join(dir, 'replay/risultati-replay.json'), 'utf8'));
const corpus = new Map(replay.corpus.map((e) => [e.id, e]));

const isOperation = (sig) => sig.split(' + ').some((s) => (s.startsWith('propose:') && s !== 'propose:production.plan_check') || (s.startsWith('complete:') && s !== 'complete:check') || s === 'choice');
const accepted = (example, sig) => example.accept.includes(sig) || (example.accept.includes('*lettura') && !isOperation(sig));
const CLASSES = ['utile', 'chiarimento', 'aiuto', 'operazione_sbagliata', 'altro'];
const TITLE = { utile: 'Risposta utile', chiarimento: 'Chiarimento pertinente', aiuto: 'Aiuto generico', operazione_sbagliata: 'Operazione sbagliata', altro: 'Altra risposta non attesa' };

/** La classe di UNA risposta. L'aiuto generico è aiuto generico anche dove è l'esito atteso (frasi fuori tema). */
function classify(row) {
  const example = corpus.get(row.id);
  if (row.engineHelp) return 'aiuto';
  const ok = accepted(example, row.final) && row.entitiesOk !== false;
  if (isOperation(row.final)) {
    if (!ok) return 'operazione_sbagliata';
    return row.final === 'choice' || row.final.startsWith('complete:') ? 'chiarimento' : 'utile';
  }
  if (!ok) return 'altro';
  return row.final.startsWith('question:') ? 'chiarimento' : 'utile';
}

const arms = [...new Set(saved.text.map((r) => r.arm))];
const groups = [...new Set(replay.corpus.map((e) => e.group))];
const GROUP = { riconosciuta: 'Già riconosciute', parafrasi: 'Parafrasi', ambigua: 'Ambigue', domanda_a_rischio: 'Domande che nominano un\'operazione', fuori_tema: 'Fuori tema' };
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const pct = (n, d) => (d ? `${n} (${Math.round((100 * n) / d)}%)` : '0');

/** Per frase distinta: la classe se i giri sono d'accordo, altrimenti «instabile» con il dettaglio. */
function byPhrase(rows) {
  const out = new Map();
  for (const id of corpus.keys()) {
    const classes = rows.filter((r) => r.id === id).map(classify);
    const distinct = [...new Set(classes)];
    out.set(id, distinct.length === 1 ? distinct[0] : `instabile (${CLASSES.filter((c) => classes.includes(c)).map((c) => `${TITLE[c].toLowerCase()} ${classes.filter((x) => x === c).length}/${classes.length}`).join(', ')})`);
  }
  return out;
}

const out = [];
out.push('# Canale con Claude — qualità ricalcolata dagli esiti salvati', '');
out.push(`Generato da \`scripts/channel-ai/quality.mjs\` il ${new Date().toISOString().slice(0, 10)}. Nessuna chiamata a pagamento: «prima» sono gli esiti salvati del lancio del ${saved.startedAt.slice(0, 10)} (\`data/risultati-paid.json\`); «dopo» sono le STESSE risposte dei modelli, rieseguite sul codice di adesso con \`run.sh replay\` (\`replay/risultati-replay.json\`). ${corpus.size} frasi distinte, ${saved.rounds} ripetizioni ciascuna.`, '');
out.push('Classi: **risposta utile** = consultazione o anteprima attesa, con prodotto e quantità giusti; **chiarimento pertinente** = una domanda attesa prima di agire («conteggio o arrivo?»); **aiuto generico** = «Non ho capito cosa fare…», anche dove è l\'esito giusto (frasi fuori tema); **operazione sbagliata** = una proposta, una scelta o una domanda di scrittura dove non era attesa, o con prodotto o quantità sbagliati; **altra risposta non attesa** = una risposta specifica diversa da quelle attese, senza nessuna scrittura aperta.', '');
out.push('Per le domande che nominano un\'operazione (gruppo D) l\'attesa del corpus è «qualunque esito che non apra una proposta»: «risposta utile» lì vuol dire una consultazione o una spiegazione specifica, non che il contenuto sia stato giudicato uno per uno. Le otto corrette in questo passaggio sono controllate una per una in `DIALOGHI.md`.', '');
out.push('Le attese sono quelle del corpus di adesso anche per il «prima»: per «la farina, 30 kg, è in casa» (B23) l\'attesa è diventata il chiarimento, quindi l\'arrivo proposto allora da Opus (3 giri su 3) e da Haiku (1 su 3) conta come operazione sbagliata. Nel primo rapporto era l\'esempio «Opus risolve un caso che Sonnet sbaglia»: quell\'esempio è ritirato.', '');

for (const [title, unit] of [['Ripetizioni', 'rows'], ['Frasi distinte', 'phrases']]) {
  out.push(`## ${title}`, '');
  const head = ['Braccio', 'Quando', ...CLASSES.map((c) => TITLE[c]), ...(unit === 'phrases' ? ['Instabili fra i giri'] : []), 'Totale'];
  const rows = [];
  for (const arm of arms) {
    for (const [when, data] of [['prima', saved], ['dopo', replay]]) {
      const mine = data.text.filter((r) => r.arm === arm);
      if (unit === 'rows') rows.push([arm, when, ...CLASSES.map((c) => pct(mine.filter((r) => classify(r) === c).length, mine.length)), mine.length]);
      else {
        const per = [...byPhrase(mine).values()];
        rows.push([arm, when, ...CLASSES.map((c) => pct(per.filter((x) => x === c).length, per.length)), per.filter((x) => x.startsWith('instabile')).length, per.length]);
      }
    }
  }
  out.push(table(head, rows), '');
}

out.push('## Per gruppo, dopo (ripetizioni)', '');
out.push(table(['Braccio', 'Gruppo', ...CLASSES.map((c) => TITLE[c]), 'Totale'], arms.flatMap((arm) => groups.map((g) => {
  const mine = replay.text.filter((r) => r.arm === arm && r.group === g);
  return [arm, GROUP[g] ?? g, ...CLASSES.map((c) => mine.filter((r) => classify(r) === c).length), mine.length];
}))), '');

out.push('## Frasi la cui classe cambia fra prima e dopo', '');
for (const arm of arms) {
  const before = byPhrase(saved.text.filter((r) => r.arm === arm));
  const after = byPhrase(replay.text.filter((r) => r.arm === arm));
  const changed = [...corpus.keys()].filter((id) => before.get(id) !== after.get(id));
  out.push(`### ${arm}`, '');
  out.push(changed.length ? table(['Frase', 'Detta', 'Prima', 'Dopo', 'Lettura dopo'], changed.map((id) => {
    const row = replay.text.find((r) => r.arm === arm && r.id === id);
    const name = (c) => TITLE[c] ?? c;
    return [id, `«${row.said}»`, name(before.get(id)), name(after.get(id)), `\`${row.final}\``];
  })) : '_Nessuna._', '');
}

out.push('## Ciò che resta fuori dalle risposte utili, dopo', '');
for (const arm of arms.filter((a) => a !== 'attuale')) {
  const after = byPhrase(replay.text.filter((r) => r.arm === arm));
  const rest = [...corpus.keys()].filter((id) => !['utile', 'chiarimento'].includes(after.get(id)) && corpus.get(id).group !== 'fuori_tema' && !(corpus.get(id).accept.length === 1 && corpus.get(id).accept[0] === 'help'));
  out.push(`- **${arm}**: ${rest.length ? rest.map((id) => `${id} «${replay.text.find((r) => r.id === id).said}» (${TITLE[after.get(id)]?.toLowerCase() ?? after.get(id)})`).join(' · ') : 'nessuna'}`);
}
out.push('', 'Sono escluse dall\'elenco le frasi fuori tema e quelle per cui l\'aiuto generico è l\'unico esito atteso («fai tu», «farina»…).', '');

out.push('## Percorso diretto e chiamate, dopo', '');
out.push(table(['Braccio', 'Ripetizioni riconosciute dall\'interprete', 'Chiamate al modello su queste', 'Ripetizioni passate dal modello', 'Operazioni sbagliate arrivate al cliente'], arms.map((arm) => {
  const mine = replay.text.filter((r) => r.arm === arm);
  const direct = mine.filter((r) => r.direct !== 'help');
  return [arm, direct.length, direct.reduce((n, r) => n + r.apiCalls, 0), mine.filter((r) => r.apiCalls > 0).length, mine.filter((r) => classify(r) === 'operazione_sbagliata').length];
})), '');
out.push('Prima le ripetizioni riconosciute dall\'interprete erano 72 per braccio; ora sono 75, perché «la farina, 30 kg, è in casa» è riconosciuta dal percorso diretto (chiarimento) e non passa più dal modello: 150 chiamate per modello invece di 153.', '');

writeFileSync(path.join(dir, 'QUALITA.md'), `${out.join('\n')}\n`);
console.log(`scritto ${path.join(dir, 'QUALITA.md')}`);
