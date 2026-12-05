// Riassume requests.jsonl per marcatore: richieste per famiglia e origine, byte, forme distinte.
// node e2e/perf/summarize.mjs <requests.jsonl> [prefisso-marcatore]
import fs from 'node:fs';
const [file, prefix = ''] = process.argv.slice(2);
const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => !r.event && r.mark.startsWith(prefix) && r.mark !== 'idle');
const byMark = new Map();
for (const r of rows) { const k = r.mark.replace(/#\d+$/, ''); (byMark.get(k) ?? byMark.set(k, new Map()).get(k)).set(r.mark, [...(byMark.get(k).get(r.mark) ?? []), r]); }
for (const [k, runs] of byMark) {
  const per = [...runs.values()];
  const n = per.length;
  const avg = (fn) => Math.round((per.reduce((s, rs) => s + fn(rs), 0) / n) * 10) / 10;
  const fam = (f, o) => (rs) => rs.filter((r) => r.f === f && (!o || r.o === o)).length;
  const shapes = new Map();
  for (const r of per[0]) { const key = `${r.o[0]} ${r.m} ${r.p}?${r.q}`; shapes.set(key, (shapes.get(key) ?? 0) + 1); }
  console.log(`\n${k}  (runs=${n})  per run: auth=${avg(fam('auth'))} rest=${avg(fam('rest'))} rpc=${avg(fam('rpc'))} storage=${avg(fam('storage'))} | server=${avg((rs) => rs.filter((r) => r.o === 'server').length)} browser=${avg((rs) => rs.filter((r) => r.o === 'browser').length)} | KB=${avg((rs) => rs.reduce((s, r) => s + r.b, 0) / 1024)}`);
  for (const [s, c] of [...shapes].sort((a, b) => b[1] - a[1])) console.log(`   ${c}× ${s}`);
}
