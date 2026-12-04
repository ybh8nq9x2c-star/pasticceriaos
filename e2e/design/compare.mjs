// =============================================================================
// e2e/design/compare.mjs — matrice prima/dopo dai report di `local.sh design`.
// Uso: node e2e/design/compare.mjs <before/report.json> <after/report.json>
// Stampa Markdown: per pagina, per ogni coppia viewport×tema, i conteggi dei controlli
// automatici (contrasto < 4,5:1, testo < 14 px, bersagli < 44 px su touch, fuori bordo).
// Confronta solo coppie presenti in entrambi i report (stessa pagina, viewport e tema).
// =============================================================================
import fs from 'node:fs';

const [beforePath, afterPath] = process.argv.slice(2);
if (!beforePath || !afterPath) {
  console.error('uso: node e2e/design/compare.mjs <before/report.json> <after/report.json>');
  process.exit(2);
}
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).filter((r) => !r.skipped);
const before = read(beforePath);
const after = read(afterPath);
const key = (r) => `${r.id}|${r.viewport}|${r.theme}`;
const B = new Map(before.map((r) => [key(r), r]));

const count = (r) => ({
  contrast: r.lowContrast.length,
  small: r.smallText.length,
  targets: r.smallTargets.length,
  off: (r.offscreenCount ?? 0) + (r.overflowPx > 0 ? 1 : 0),
  probe: r.contrastCheck?.probeCaught === true,
});

const pages = new Map();
for (const a of after) {
  const b = B.get(key(a));
  if (!b) continue;
  const row = pages.get(a.id) ?? { family: a.family, cells: 0, b: { contrast: 0, small: 0, targets: 0, off: 0 }, a: { contrast: 0, small: 0, targets: 0, off: 0 }, probe: true, combos: [] };
  const cb = count(b); const ca = count(a);
  for (const k of ['contrast', 'small', 'targets', 'off']) { row.b[k] += cb[k]; row.a[k] += ca[k]; }
  row.probe &&= cb.probe && ca.probe;
  row.cells += 1;
  row.combos.push(`${a.viewport}${a.theme === 'dark' ? 'd' : ''}`);
  pages.set(a.id, row);
}

const fmt = (b, a) => `${b} → ${a}`;
console.log('| Pagina | Famiglia | Viewport (d = scuro) | Contrasto < 4,5:1 | Testo < 14 px | Bersagli < 44 px (touch) | Fuori bordo | Sonda contrasto |');
console.log('|---|---|---|---|---|---|---|---|');
const tot = { b: { contrast: 0, small: 0, targets: 0, off: 0 }, a: { contrast: 0, small: 0, targets: 0, off: 0 }, cells: 0 };
for (const [id, r] of [...pages].sort((x, y) => x[1].family.localeCompare(y[1].family) || x[0].localeCompare(y[0]))) {
  for (const k of Object.keys(tot.b)) { tot.b[k] += r.b[k]; tot.a[k] += r.a[k]; }
  tot.cells += r.cells;
  console.log(`| ${id} | ${r.family} | ${r.combos.join(' ')} | ${fmt(r.b.contrast, r.a.contrast)} | ${fmt(r.b.small, r.a.small)} | ${fmt(r.b.targets, r.a.targets)} | ${fmt(r.b.off, r.a.off)} | ${r.probe ? 'presa' : '**mancata**'} |`);
}
console.log(`| **Totale** | | ${tot.cells} coppie | ${fmt(tot.b.contrast, tot.a.contrast)} | ${fmt(tot.b.small, tot.a.small)} | ${fmt(tot.b.targets, tot.a.targets)} | ${fmt(tot.b.off, tot.a.off)} | |`);
const missing = after.filter((a) => !B.has(key(a))).map(key);
if (missing.length) console.log(`\nSenza corrispettivo «prima»: ${missing.join(', ')}`);
