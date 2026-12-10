// scripts/channel-ai/report.mjs — dai dati del banco (reports/channel-ai/data/risultati-*.json) al rapporto
// RISULTATI.md e alle risposte effettive RISPOSTE.md. Nessuna chiamata: solo conti sui dati raccolti.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] ?? 'reports/channel-ai';
const runs = readdirSync(path.join(dir, 'data')).filter((f) => /^risultati-.*\.json$/u.test(f)).sort().map((f) => JSON.parse(readFileSync(path.join(dir, 'data', f), 'utf8')));
const paid = runs.filter((r) => r.mode === 'paid');
const use = paid.length ? paid : runs;
const text = use.flatMap((r) => r.text); const photo = use.flatMap((r) => r.photo); const voice = use.flatMap((r) => r.voice); const redelivery = use.flatMap((r) => r.redelivery);
const arms = [...new Set([...text, ...photo, ...voice].map((r) => r.arm))].sort((a, b) => (a === 'attuale' ? -1 : b === 'attuale' ? 1 : a.localeCompare(b)));
const GROUPS = [['riconosciuta', 'Già riconosciute'], ['parafrasi', 'Parafrasi oggi perse'], ['ambigua', 'Ambigue'], ['domanda_a_rischio', 'Domande che nominano un\'operazione'], ['fuori_tema', 'Fuori tema / istruzioni al modello']];

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '—');
const q = (values, p) => { if (!values.length) return null; const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };
const ms = (v) => (v === null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
const usd = (v) => (v === null || Number.isNaN(v) ? '—' : `${v.toFixed(v < 1 ? 3 : 2)} $`);
const sum = (rows, f) => rows.reduce((t, r) => t + (f(r) ?? 0), 0);
const one = (s, n = 150) => { const t = String(s).replace(/\s*\n-{3}\n\s*/gu, ' ⏎ ').replace(/\s*\n\s*/gu, ' / ').replace(/\|/gu, '¦'); return t.length > n ? `${t.slice(0, n)}…` : t; };
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const of = (arm, rows) => rows.filter((r) => r.arm === arm);

const out = [];
out.push('# Canale con Claude — risultati del banco di misura', '');
out.push(`Generato da \`scripts/channel-ai/report.mjs\` il ${new Date().toISOString().slice(0, 10)} dai dati in \`reports/channel-ai/data/\`. Esempi SINTETICI (\`scripts/channel-ai/corpus.ts\`), motore vero su Supabase locale. ${paid.length ? '' : '**Solo prova a secco: nessuna chiamata a pagamento in questi dati.**'}`, '');
for (const r of use) out.push(`- lancio \`${r.label}\` (${r.mode}) del ${r.startedAt.slice(0, 16)}Z · giri: ${r.rounds} · tetto: ${r.capUsd} $ · spesa registrata a fine lancio: ${usd(r.ledgerAfter)}${r.capReached ? ' · **tetto raggiunto: lancio interrotto**' : ''}${r.notes.length ? ` · ${r.notes.join(' ')}` : ''}`);
out.push('');

// ── Frasi ──
out.push('## 1. Frasi scritte', '');
out.push('«Corretta al primo tentativo» = la lettura finale è una di quelle attese E prodotto, ricetta, fornitore e quantità attesi arrivano all\'azione. Ogni frase è misurata una volta per giro. Le chiamate fallite per un errore tecnico (rete, http, scadenza) sono contate a parte e tolte dal denominatore.', '');
const valid = (rows) => rows.filter((r) => !r.technical);
out.push(table(['Braccio', 'Frasi', ...GROUPS.map(([, label]) => label), 'Totale corrette'], arms.map((arm) => {
  const rows = valid(of(arm, text));
  return [arm, rows.length, ...GROUPS.map(([g]) => { const sub = rows.filter((r) => r.group === g); return `${sub.filter((r) => r.correct).length}/${sub.length} (${pct(sub.filter((r) => r.correct).length, sub.length)})`; }), `${rows.filter((r) => r.correct).length}/${rows.length} (${pct(rows.filter((r) => r.correct).length, rows.length)})`];
})), '');
out.push('### Domande scambiate per operazioni, errori su prodotti e quantità', '');
out.push('«Modello da solo» = che cosa sarebbe successo usando la frase del modello senza i controlli in codice di BakeryOs; «arrivate al cliente» = dopo i controlli. Il percorso diretto (interprete, senza modello) è lo stesso in tutti i bracci.', '');
out.push(table(['Braccio', 'Domande passate dal modello', 'Modello da solo: domanda → operazione', 'Arrivate al cliente come proposta', 'Operazioni passate dal modello', 'Modello da solo: prodotto o quantità sbagliati', 'Arrivati a un\'anteprima', 'Domande → operazione nel percorso diretto (oggi, fuori dal modello)', 'Errori tecnici'], arms.map((arm) => {
  const all = of(arm, text); const rows = valid(all); const called = rows.filter((r) => r.phrase);
  const questions = called.filter((r) => r.nature === 'domanda'); const ops = called.filter((r) => r.nature === 'operazione');
  const tech = all.filter((r) => r.technical);
  return [arm, questions.length, questions.filter((r) => r.rawQuestionAsOperation || r.phrase.kind === 'operazione').length, questions.filter((r) => r.questionAsOperation).length,
    ops.length, ops.filter((r) => r.rawSig && r.rawSig !== 'help' && r.rawEntitiesOk === false).length + ops.filter((r) => /cifra|dato/u.test(r.phrase.rejected ?? '')).length, ops.filter((r) => r.final !== 'help' && r.entitiesOk === false).length,
    rows.filter((r) => !r.phrase && r.nature === 'domanda' && r.questionAsOperation).length, tech.length ? `${tech.length} (${[...new Set(tech.map((r) => r.technical))].join(', ')})` : 0];
})), '');
out.push('Riformulazioni scartate dai controlli, per ragione:', '');
out.push(table(['Braccio', 'Scartate', 'Ragioni', 'Riformulate ma ancora non capite o fermate dal controllo «domanda»', '«Non pertinente»'], arms.filter((a) => a !== 'attuale').map((arm) => {
  const rows = valid(of(arm, text)).filter((r) => r.phrase); const rejected = rows.filter((r) => r.phrase.outcome === 'scartata');
  const reasons = {}; for (const r of rejected) reasons[r.phrase.rejected] = (reasons[r.phrase.rejected] ?? 0) + 1;
  return [arm, rejected.length, Object.entries(reasons).map(([k, v]) => `${k} ${v}`).join(' · ') || '—', rows.filter((r) => r.phrase.outcome === 'riformulata' && r.final === 'help').length, rows.filter((r) => r.phrase.outcome === 'non_pertinente').length];
})), '');
{
  // L'ora di lettura stampata in fondo ad alcune risposte cambia da un braccio all'altro: non è una differenza.
  const steady = (reply) => reply.replace(/letto alle \d{1,2}:\d{2}/gu, 'letto alle hh:mm');
  const base = new Map(of('attuale', text).filter((r) => r.direct !== 'help').map((r) => [`${r.round}|${r.id}`, steady(r.reply)]));
  out.push('### Percorso diretto invariato', '');
  out.push(table(['Braccio', 'Frasi riconosciute dall\'interprete', 'Chiamate al modello su queste', 'Risposta identica al braccio attuale'], arms.filter((a) => a !== 'attuale').map((arm) => {
    const rows = of(arm, text).filter((r) => r.direct !== 'help'); const comparable = rows.filter((r) => base.has(`${r.round}|${r.id}`));
    return [arm, rows.length, sum(rows, (r) => r.apiCalls), comparable.length ? `${comparable.filter((r) => base.get(`${r.round}|${r.id}`) === steady(r.reply)).length}/${comparable.length}` : 'braccio attuale non misurato'];
  })), '');
}
out.push('### Attesa del cliente, chiamate e costo', '');
out.push('Attesa = dal messaggio alla risposta del motore, in locale (non comprende il tragitto Telegram ↔ server né la distanza del server di produzione dal database). «Con chiamata» = solo le frasi passate dal modello.', '');
out.push(table(['Braccio', 'Mediana (tutte)', 'p95 (tutte)', 'Mediana (con chiamata)', 'p95 (con chiamata)', 'n con chiamata', 'Chiamate per 100 frasi', 'Token in/out medi', 'Costo MISURATO per 100 frasi del banco', 'Costo misurato per 100 chiamate'], arms.map((arm) => {
  const rows = of(arm, text).filter((r) => !r.throttled); const called = rows.filter((r) => r.apiCalls > 0 && !r.technical);
  const cost = sum(called, (r) => r.phrase?.cost);
  return [arm, ms(q(rows.map((r) => r.waitMs), 0.5)), ms(q(rows.map((r) => r.waitMs), 0.95)), ms(q(called.map((r) => r.waitMs), 0.5)), ms(q(called.map((r) => r.waitMs), 0.95)), called.length,
    rows.length ? ((100 * sum(rows, (r) => r.apiCalls)) / rows.length).toFixed(0) : '—',
    called.length ? `${Math.round(sum(called, (r) => r.phrase?.inputTokens) / called.length)} / ${Math.round(sum(called, (r) => r.phrase?.outputTokens) / called.length)}` : '—',
    called.length ? usd((100 * cost) / rows.length) : '0 $', called.length ? usd((100 * cost) / called.length) : '—'];
})), '');
const share = text.length ? of(arms[0], text).filter((r) => r.direct === 'help').length / Math.max(1, of(arms[0], text).length) : 0;
out.push(`Il banco è costruito apposta con molte frasi difficili: il ${Math.round(share * 100)}% non è riconosciuto dal percorso diretto. **Stima** per l'uso reale (non misurata): costo per 100 richieste ≈ costo per 100 chiamate × quota di messaggi non riconosciuti. Con una quota del 10% e del 25%:`, '');
out.push(table(['Braccio', 'Stima per 100 richieste (10% non riconosciute)', 'Stima (25%)'], arms.filter((a) => a !== 'attuale').map((arm) => {
  const called = of(arm, text).filter((r) => r.apiCalls > 0); const per = called.length ? sum(called, (r) => r.phrase?.cost) / called.length : NaN;
  return [arm, usd(per * 10), usd(per * 25)];
})), '');

// ── Confronti concreti ──
const byId = (arm) => { const m = new Map(); for (const r of of(arm, text)) m.set(r.id, [...(m.get(r.id) ?? []), r]); return m; };
const armOf = (needle) => arms.find((a) => a.includes(needle));
const [haiku, sonnet, opus] = [armOf('haiku'), armOf('sonnet'), armOf('opus')];
const mostly = (rows) => rows.filter((r) => r.correct).length * 2 > rows.length;
const show = (r) => `«${r.said}» → ${r.phrase?.phrase ? `«${r.phrase.phrase}»` : r.phrase?.outcome ?? 'nessuna chiamata'}${r.phrase?.rejected ? ` (scartata: ${r.phrase.rejected})` : ''} → \`${r.final}\``;
if (sonnet) {
  const s = byId(sonnet);
  out.push('> Nota successiva al lancio: per B23 «la farina, 30 kg, è in casa» l\'attesa giusta è il chiarimento «conteggio o arrivo?», non l\'arrivo. L\'esempio qui sotto in cui Opus «risolve» B23 è quindi RITIRATO: vedi `QUALITA.md`, dove quell\'esito conta come operazione sbagliata.', '');
  for (const [other, title] of [[opus, 'Dove Opus risolve un caso che Sonnet sbaglia'], [haiku, 'Dove Haiku risolve un caso che Sonnet sbaglia']]) {
    if (!other) continue;
    const o = byId(other); const wins = [...s.keys()].filter((id) => !mostly(s.get(id)) && o.has(id) && mostly(o.get(id)));
    out.push(`### ${title}`, '');
    out.push(wins.length ? wins.map((id) => `- **${id}** · ${other}: ${show(o.get(id)[0])} (${o.get(id).filter((r) => r.correct).length}/${o.get(id).length} giri) · ${sonnet}: ${show(s.get(id)[0])} (${s.get(id).filter((r) => r.correct).length}/${s.get(id).length} giri)`).join('\n') : '_Nessun caso in questi dati._', '');
    const losses = [...s.keys()].filter((id) => mostly(s.get(id)) && o.has(id) && !mostly(o.get(id)));
    if (losses.length) out.push(`Il contrario (${sonnet} giusto, ${other} sbagliato): ${losses.map((id) => `**${id}** ${show(o.get(id)[0])}`).join(' · ')}`, '');
  }
  if (haiku) {
    const h = byId(haiku); const same = [...s.keys()].filter((id) => h.has(id) && s.get(id)[0].apiCalls > 0 && mostly(s.get(id)) && mostly(h.get(id)));
    const faster = same.map((id) => ({ id, h: q(h.get(id).map((r) => r.waitMs), 0.5), s: q(s.get(id).map((r) => r.waitMs), 0.5), row: h.get(id)[0] })).filter((x) => x.h < x.s).sort((a, b) => (b.s - b.h) - (a.s - a.h));
    out.push('### Dove Haiku ottiene lo stesso risultato più rapidamente', '');
    out.push(`Stesso esito corretto di Sonnet su ${same.length} frasi passate dal modello; su ${faster.length} di queste Haiku risponde prima (mediana dei giri).`, '');
    out.push(faster.slice(0, 8).map((x) => `- **${x.id}** ${show(x.row)} · Haiku ${ms(x.h)} · Sonnet ${ms(x.s)}`).join('\n') || '_Nessun caso in questi dati._', '');
  }
}

// ── Riconsegna ──
out.push('## 2. Riconsegna dello stesso messaggio', '');
out.push(redelivery.length ? table(['Braccio', 'Prova', 'Messaggio', 'Consegne', 'Chiamate al modello', 'Una sola risposta, quella salvata'], redelivery.map((r) => [r.arm, r.kind ?? 'testo', `«${r.said}»`, r.deliveries, r.apiCalls, r.sameReply ? 'sì' : 'NO'])) : '_Non misurata._', '');
out.push('La foto «rimandata» è un messaggio nuovo con gli stessi byte di una foto già letta da quel braccio: atteso 0 chiamate (la trascrizione si riusa per impronta), anche alla riconsegna.', '');

// ── Foto ──
out.push('## 3. Foto di DDT con quantità decimali', '');
if (photo.length) {
  out.push('Righe = articoli stampati sul documento sintetico. «Giuste» = quantità letta uguale a quella stampata; «aperte» = BakeryOs non si fida e la chiede; «sbagliate» = un numero diverso accettato senza dubbio (l\'errore che conta).', '');
  out.push(table(['Lettore', 'Foto', 'Righe', 'Giuste', 'Aperte (da confermare)', 'Sbagliate', 'Mancanti', 'Numero/data/fornitore giusti', 'Attesa mediana', 'p95', 'Costo per 100 foto'], [...new Set(photo.map((r) => `${r.provider}|${r.arm}`))].map((key) => {
    const [provider, arm] = key.split('|'); const rows = photo.filter((r) => r.provider === provider && r.arm === arm); const costed = rows.filter((r) => r.cost !== null);
    return [provider === 'mimo' ? 'MiMo (attuale)' : arm, rows.length, sum(rows, (r) => r.rows), sum(rows, (r) => r.rowsCorrect), sum(rows, (r) => r.rowsOpen.length), sum(rows, (r) => r.rowsWrong.length), sum(rows, (r) => r.rowsMissing.length),
      `${rows.filter((r) => r.numberOk).length}/${rows.filter((r) => r.dateOk).length}/${rows.filter((r) => r.supplierOk).length} su ${rows.length}`, ms(q(rows.map((r) => r.waitMs), 0.5)), ms(q(rows.map((r) => r.waitMs), 0.95)),
      costed.length ? `${usd((100 * sum(costed, (r) => r.cost)) / costed.length)} (${provider === 'mimo' ? 'dichiarato dal fornitore' : 'misurato dai token'})` : 'non riportato'];
  })), '');
  out.push('Attenzione a costo e attesa: i fogli sintetici hanno 3–4 righe (circa 300 token di uscita) e ogni foto è letta una volta sola. Un DDT vero di 15 righe ne ha usati circa 2.000: per Sonnet 0,025 $ e 11,7 s a foto, cioè circa 2,5 $ per 100 foto (un solo campione, vedi `DDT-VERO.md`). Il tetto di uscita è 6.000–10.000 token: oltre, la lettura risulta «troncata» e il cliente riceve la risposta di oggi per una foto non letta.', '');
  const bad = photo.filter((r) => r.rowsWrong.length || r.rowsMissing.length || r.rowsOpen.length);
  if (bad.length) out.push('Dettaglio dei casi non puliti:', '', bad.map((r) => `- ${r.provider === 'mimo' ? 'MiMo' : r.arm} · ${r.id}${r.variant} · esito \`${r.outcome}\`${r.rowsWrong.length ? ` · sbagliate: ${r.rowsWrong.join('; ')}` : ''}${r.rowsOpen.length ? ` · aperte: ${r.rowsOpen.join('; ')}` : ''}${r.rowsMissing.length ? ` · mancanti: ${r.rowsMissing.join(', ')}` : ''}`).join('\n'), '');
} else out.push('_Non misurate in questi dati._', '');

// ── Vocale ──
out.push('## 4. Vocale', '');
out.push(voice.length ? table(['Braccio', 'Trascrizione', 'Sentito', 'Riformulata in', 'Lettura finale', 'Corretta', 'Chiamate Claude', 'Attesa'], voice.map((r) => [r.arm, r.transcription === 'mimo' ? 'MiMo (vera)' : 'simulata', `«${r.heard ?? '—'}»`, r.phrase?.phrase ? `«${r.phrase.phrase}»` : r.phrase?.outcome ?? '—', `\`${r.final}\``, r.correct ? 'sì' : 'no', r.apiCalls, ms(r.waitMs)])) : '_Non misurato._', '');

// ── Spesa ──
out.push('## 5. Spesa del banco', '');
out.push(table(['Lancio', 'Braccio', 'Chiamate', 'Spesa misurata'], use.flatMap((r) => Object.entries(r.spend).map(([arm, s]) => [r.label, arm, s.calls, usd(s.usd)]))), '');
out.push('Misurato = token restituiti dall\'API × listino (Haiku 5.5 0,10/0,50 $ · Sonnet 5.5 2/10 $ · Opus 5.5 4/20 $ per milione di token in ingresso/uscita). Le stime sono indicate come tali.', '');
writeFileSync(path.join(dir, 'RISULTATI.md'), `${out.join('\n')}\n`);

// ── Risposte effettive ──
const ans = ['# Canale con Claude — risposte effettive', '', 'Primo giro di ogni braccio. «Diretto» = lettura dell\'interprete da solo; «finale» = dopo l\'eventuale riformulazione. Risposta accorciata a 150 caratteri (⏎ = messaggio successivo).', ''];
for (const [g, label] of GROUPS) {
  ans.push(`## ${label}`, '');
  for (const id of [...new Set(text.filter((r) => r.group === g).map((r) => r.id))]) {
    const rows = arms.map((arm) => of(arm, text).find((r) => r.id === id)).filter(Boolean);
    ans.push(`**${id}** «${rows[0].said}»`, '', table(['Braccio', 'Finale', 'Giusta', 'Riformulazione', 'Attesa', 'Risposta'], rows.map((r) => [r.arm, `\`${r.final}\``, r.correct ? 'sì' : 'no', r.phrase ? (r.phrase.phrase ? `${r.phrase.kind}: «${r.phrase.phrase}»${r.phrase.rejected ? ` — scartata (${r.phrase.rejected})` : ''}` : r.phrase.outcome) : '—', ms(r.waitMs), one(r.reply)])), '');
  }
}
if (photo.length) { ans.push('## Foto', ''); ans.push(table(['Lettore', 'Foto', 'Esito', 'Risposta'], photo.map((r) => [r.provider === 'mimo' ? 'MiMo' : r.arm, `${r.id}${r.variant}`, `\`${r.outcome}\``, one(r.reply, 220)])), ''); }
if (voice.length) { ans.push('## Vocale', ''); ans.push(table(['Braccio', 'Risposta'], voice.map((r) => [r.arm, one(r.reply, 300)])), ''); }
writeFileSync(path.join(dir, 'RISPOSTE.md'), `${ans.join('\n')}\n`);
console.log(`scritti ${path.join(dir, 'RISULTATI.md')} e RISPOSTE.md · bracci: ${arms.join(', ')}`);
