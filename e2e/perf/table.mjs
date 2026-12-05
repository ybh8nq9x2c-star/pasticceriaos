// node e2e/perf/table.mjs <file.json>... — tabella mediana [min–max] per passo
import fs from 'node:fs';
for (const f of process.argv.slice(2)) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  console.log(`\n## ${j.label} (ritardo ${j.delayMs} ms, giri ${j.runs})`);
  for (const [flow, steps] of Object.entries(j.summary)) for (const s of steps)
    console.log(`${flow.padEnd(12)} ${s.step.padEnd(28)} visivo ${String(s.visual.med).padStart(5)} [${s.visual.min}–${s.visual.max}]  utilizzabile ${String(s.usable.med).padStart(5)} [${s.usable.min}–${s.usable.max}]  n=${s.usable.n}  longtask ${s.longTaskMs.med}`);
}
