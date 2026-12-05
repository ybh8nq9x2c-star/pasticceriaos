// Sintesi dei file di nav.spec.ts: per percorso e passo (e per gruppo) n, mediana, p95 (rango più vicino,
// solo con n ≥ 40), massimo; richieste e byte medi del browser; letture Supabase medie dal proxy.
// p95 per passo solo con n ≥ 40; la riga «(tutti)» è il p95 AGGREGATO delle destinazioni del percorso.
// node e2e/perf/nav-report.mjs <dir>/<etichetta> [requests.jsonl]
import fs from 'node:fs';
const [base, reqFile] = process.argv.slice(2);
const lines = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const metas = lines(`${base}.meta.jsonl`);
const d = { ...metas[0], failures: metas.flatMap((m) => m.failures), notes: [...new Set(metas.flatMap((m) => m.notes))], samples: lines(`${base}.jsonl`) };
const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };
const med = (xs) => q(xs, 0.5);
const server = new Map();
if (reqFile && fs.existsSync(reqFile)) {
  for (const line of fs.readFileSync(reqFile, 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line);
    if (r.event || !r.mark?.startsWith('nav/')) continue;
    const k = r.mark;
    const v = server.get(k) ?? { n: 0, b: 0, server: 0, browser: 0 };
    v.n++; v.b += r.b; v[r.o === 'browser' ? 'browser' : 'server']++;
    server.set(k, v);
  }
}
const groups = new Map();
for (const s of d.samples) {
  for (const key of [`${s.journey} · ${s.step}`, `${s.journey} · (tutti, aggregato)`]) {
    const g = groups.get(key) ?? []; g.push(s); groups.set(key, g);
  }
}
console.log(`# ${d.label} — ${d.device} (${d.emulation}); server +${d.serverDelayMs} ms/richiesta, RTT client ${d.clientRttMs} ms; ${d.at}`);
if (d.notes.length) console.log(`dataset: ${d.notes.join(' · ')}`);
if (d.failures.length) console.log(`! fallimenti: ${d.failures.length}\n  ${d.failures.join('\n  ')}`);
console.log('| percorso · passo | n | riscontro p50 | utilizzabile p50 | p95 | max | secondaria p50 | richieste browser (doc/rsc/prefetch) | KB browser (di cui prefetch) | letture Supabase |');
console.log('|---|---:|---:|---:|---:|---:|---:|---|---:|---:|');
for (const [k, g] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
  const u = g.map((s) => s.usableMs), f = g.map((s) => s.feedbackMs);
  const sec = g.map((s) => s.secondaryMs).filter((x) => x !== null);
  const avg = (fn) => (g.reduce((a, s) => a + fn(s), 0) / g.length);
  const srv = g.map((s) => server.get(`nav/${s.journey}/${s.step}#${s.run}`)?.server ?? 0);
  console.log(`| ${k} | ${g.length} | ${med(f)} | ${med(u)} | ${g.length >= 40 ? q(u, 0.95) : '—'} | ${Math.max(...u)} | ${sec.length ? med(sec) : '—'} | ${avg((s) => s.net.doc).toFixed(1)}/${avg((s) => s.net.rsc).toFixed(1)}/${avg((s) => s.net.prefetch).toFixed(1)} | ${(avg((s) => s.net.bytes) / 1024).toFixed(0)} (${(avg((s) => s.net.prefetchBytes) / 1024).toFixed(0)}) | ${server.size ? (srv.reduce((a, b) => a + b, 0) / srv.length).toFixed(1) : '—'} |`);
}
