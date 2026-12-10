#!/usr/bin/env node
// Verdetto del runner «stessi collaudi del canale, attraverso l'adattatore del sito»
// (CHANNEL_UNDER_TEST=web bash scripts/e2e/local.sh whatsapp).
//
// I collaudi del canale sono scritti per WhatsApp e Telegram: alcuni provano cose che sul sito non esistono
// (codice di collegamento, riconsegna del fornitore del canale, numero di telefono). Qui NON si cambia nessuna
// asserzione: ogni caso che non passa con l'adattatore del sito deve stare nel manifesto
// (modules/whatsapp/__integration__/web-parity.manifest.json) con la sua classe:
//   • non_applicabile — la prova riguarda il trasporto, non il comportamento: va detto perché;
//   • equivalente     — il comportamento serve anche sul sito ed è provato da un altro collaudo, che deve
//                       ESISTERE ed essere PASSATO nella stessa esecuzione;
//   • difetto         — comportamento atteso e non garantito: resta in elenco come difetto aperto.
// Il verdetto fallisce se: un caso fallito non è nel manifesto; una voce del manifesto non è più un fallimento
// (voce superata: va tolta); una prova equivalente manca o non è passata; c'è un difetto aperto.
//
// uso: node scripts/e2e/web-parity-check.mjs --report <vitest.json> [--out <file.md>] [--sha <sha>]
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
if (!args.report) { console.error('uso: web-parity-check.mjs --report <vitest.json> [--out <file.md>] [--sha <sha>]'); process.exit(2); }

const report = JSON.parse(readFileSync(args.report, 'utf8'));
const manifest = JSON.parse(readFileSync(path.join(root, 'modules/whatsapp/__integration__/web-parity.manifest.json'), 'utf8'));
const CLASSES = ['non_applicabile', 'equivalente', 'difetto'];

/** `file > nome completo` → stato. */
const results = new Map();
for (const file of report.testResults ?? []) {
  const name = path.basename(file.name);
  for (const t of file.assertionResults ?? []) results.set(`${name} > ${t.fullName.trim()}`, t.status);
}
const key = (e) => `${e.file} > ${e.test}`;
const failed = [...results].filter(([, s]) => s === 'failed').map(([k]) => k);
const passed = [...results].filter(([, s]) => s === 'passed').length;
const skipped = [...results].filter(([, s]) => s !== 'passed' && s !== 'failed').length;

const problems = [];
const listed = new Map();
for (const e of manifest.cases) {
  if (listed.has(key(e))) problems.push(`voce doppia nel manifesto: ${key(e)}`);
  listed.set(key(e), e);
  if (!CLASSES.includes(e.class)) problems.push(`classe sconosciuta «${e.class}»: ${key(e)}`);
  if (!e.reason || e.reason.length < 20) problems.push(`manca il motivo: ${key(e)}`);
  const status = results.get(key(e));
  if (status === undefined) problems.push(`voce del manifesto senza collaudo (nome cambiato?): ${key(e)}`);
  else if (status !== 'failed') problems.push(`voce superata — il collaudo ora è «${status}», toglila dal manifesto: ${key(e)}`);
  if (e.class === 'equivalente' && !(e.equivalents?.length > 0)) problems.push(`«equivalente» senza prova equivalente: ${key(e)}`);
  for (const q of e.equivalents ?? []) {
    if (!q.asserts || q.asserts.length < 20) problems.push(`prova equivalente senza l'asserzione che la rende tale: ${key(e)} → ${key(q)}`);
    const s = results.get(key(q));
    if (s === undefined) problems.push(`prova equivalente inesistente: ${key(e)} → ${key(q)}`);
    else if (s !== 'passed') problems.push(`prova equivalente non passata («${s}»): ${key(e)} → ${key(q)}`);
  }
}
for (const k of failed) if (!listed.has(k)) problems.push(`fallimento NON spiegato: ${k}`);
const defects = manifest.cases.filter((e) => e.class === 'difetto');
for (const d of defects) problems.push(`difetto aperto: ${key(d)} — ${d.reason}`);

const by = (c) => manifest.cases.filter((e) => e.class === c);
const equivalents = new Set(manifest.cases.flatMap((e) => (e.equivalents ?? []).map(key)));
const summary = [
  `collaudi: ${results.size} · passati ${passed} · falliti ${failed.length} · saltati ${skipped}`,
  `falliti spiegati: ${failed.filter((k) => listed.has(k)).length} (non applicabili ${by('non_applicabile').length}, coperti da una prova equivalente ${by('equivalente').length}, difetti aperti ${defects.length})`,
  `prove equivalenti richiamate: ${equivalents.size}, tutte eseguite e passate: ${[...equivalents].every((k) => results.get(k) === 'passed') ? 'sì' : 'NO'}`,
  `fallimenti non spiegati: ${failed.filter((k) => !listed.has(k)).length}`,
];

if (args.out) {
  const cell = (s) => String(s).replace(/\|/gu, '\\|').replace(/\n/gu, ' ');
  const rows = (c) => by(c).map((e) => `| \`${e.file.replace('.itest.ts', '')}\` | ${cell(e.test)} | ${cell(e.reason)} | ${(e.equivalents ?? []).map((q) => `\`${q.file.replace('.itest.ts', '')}\` · «${cell(q.test)}» — ${cell(q.asserts)}`).join('<br>') || '—'} |`);
  const md = [
    '# Collaudi del canale attraverso l\'adattatore del sito: verdetto',
    '',
    '> Generato da `scripts/e2e/web-parity-check.mjs` dopo `CHANNEL_UNDER_TEST=web bash scripts/e2e/local.sh whatsapp`.',
    '> Non si modifica a mano: le classi stanno in `modules/whatsapp/__integration__/web-parity.manifest.json`.',
    '',
    `Codice verificato: \`${args.sha ?? 'non indicato'}\` · esito del verdetto: **${problems.length === 0 ? 'superato' : 'NON superato'}**`,
    '',
    ...summary.map((s) => `- ${s}`),
    '',
    'Nessuna asserzione dei collaudi del canale è stata cambiata per questo verdetto: i casi sotto falliscono davvero',
    'con l\'adattatore del sito, e per ognuno è detto perché, e dove il comportamento che serve è provato.',
    '',
    `## Comportamento necessario, coperto da una prova equivalente (${by('equivalente').length})`,
    '',
    '| File | Collaudo del canale | Perché non passa così com\'è | Prova equivalente sul sito: collaudo e asserzione |',
    '|---|---|---|---|',
    ...rows('equivalente'),
    '',
    `## Non applicabile al trasporto del sito (${by('non_applicabile').length})`,
    '',
    '| File | Collaudo del canale | Perché non si applica | Prova collegata |',
    '|---|---|---|---|',
    ...rows('non_applicabile'),
    '',
    `## Difetti aperti (${defects.length})`,
    '',
    ...(defects.length === 0 ? ['Nessuno.'] : ['| File | Collaudo | Difetto | Prova |', '|---|---|---|---|', ...rows('difetto')]),
    '',
  ].join('\n');
  writeFileSync(path.resolve(root, args.out), md);
}

console.log(summary.join('\n'));
if (problems.length > 0) {
  console.error(`\nVERDETTO: NON SUPERATO (${problems.length})`);
  for (const p of problems) console.error(` - ${p}`);
  process.exit(1);
}
console.log('\nVERDETTO: superato — zero fallimenti non spiegati, esclusioni motivate, prove equivalenti eseguite.');
