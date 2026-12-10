#!/usr/bin/env node
// Tabella base/candidato per gesto dai campioni di `run.sh nav` (file <etichetta>.jsonl e <etichetta>.meta.jsonl).
//   node e2e/perf/turno-report.mjs <cartella> <etichetta-base> <etichetta-candidato> [filtro percorso,…]
// Per ogni gesto: campioni, mediana, p75, p95 (solo da 100 campioni: sotto, minimo–massimo), p95 del primo
// riscontro, giri falliti. Nessuna dipendenza.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [dir, baseLabel, workLabel, only] = process.argv.slice(2);
if (!dir || !baseLabel || !workLabel) { console.error('uso: turno-report.mjs <cartella> <base> <candidato> [percorsi]'); process.exit(2); }
const wanted = only ? only.split(',') : null;

const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const q = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];

function load(label) {
  const steps = new Map();
  for (const s of lines(join(dir, `${label}.jsonl`))) {
    if (wanted && !wanted.some((w) => s.journey.startsWith(w))) continue;
    const key = `${s.journey} · ${s.step}`;
    const slot = steps.get(key) ?? { usable: [], feedback: [], failed: 0 };
    if (typeof s.usableMs === 'number') slot.usable.push(s.usableMs);
    if (typeof s.feedbackMs === 'number') slot.feedback.push(s.feedbackMs);
    steps.set(key, slot);
  }
  for (const m of lines(join(dir, `${label}.meta.jsonl`))) {
    for (const f of m.failures ?? []) {
      const key = f.split('#')[0].replace('/', ' · ');
      if (wanted && !wanted.some((w) => key.startsWith(w))) continue;
      const slot = steps.get(key) ?? { usable: [], feedback: [], failed: 0 };
      slot.failed++;
      steps.set(key, slot);
    }
  }
  return steps;
}

function cell(slot) {
  if (!slot || slot.usable.length === 0) return { n: 0, text: '—' };
  const u = [...slot.usable].sort((a, b) => a - b);
  const f = [...slot.feedback].sort((a, b) => a - b);
  const r = (v) => Math.round(v);
  const tail = u.length >= 100 ? `p95 ${r(q(u, 0.95))}` : `${r(u[0])}–${r(u[u.length - 1])}`;
  const fb = f.length >= 100 ? `p95 ${r(q(f, 0.95))}` : `max ${r(f[f.length - 1] ?? 0)}`;
  return { n: u.length, text: `${u.length} | ${r(q(u, 0.5))} | ${r(q(u, 0.75))} | ${tail} | ${fb} | ${slot.failed}` };
}

const base = load(baseLabel);
const work = load(workLabel);
const keys = [...new Set([...base.keys(), ...work.keys()])].sort();
console.log(`| Gesto | lato | n | p50 | p75 | p95 (o min–max) | riscontro | falliti |`);
console.log(`|---|---|---|---|---|---|---|---|`);
for (const k of keys) {
  console.log(`| ${k} | base | ${cell(base.get(k)).text} |`);
  console.log(`| | candidato | ${cell(work.get(k)).text} |`);
}
