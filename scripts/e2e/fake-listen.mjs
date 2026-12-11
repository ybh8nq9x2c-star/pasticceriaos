// =============================================================================
// scripts/e2e/fake-listen.mjs — ascolto SIMULATO per la prova manuale del microfono sullo stack locale.
//
// L'app dello stack locale manda vocali e foto a http://127.0.0.1:4792 (finto OpenCode). Qui non c'è nessun modello:
// a ogni vocale risponde con una frase fissa, a turno, QUALUNQUE cosa sia stata detta. Serve a provare dal
// telefono cattura, annullamento, invio, rete e ripresa; la trascrizione vera NON si prova così.
//   1° vocale → «quanto burro mi resta»   2° → «buttati un chilo di zucchero»   poi da capo.
// =============================================================================
import http from 'node:http';

const PHRASES = ['quanto burro mi resta', 'buttati un chilo di zucchero'];
let calls = 0;
const server = http.createServer((req, res) => {
  req.on('data', () => undefined);
  req.on('end', () => {
    const text = PHRASES[calls % PHRASES.length];
    calls += 1;
    console.log(`[ascolto simulato] vocale ${calls}: rispondo «${text}»`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ text, issues: [], status: 'leggibile' }) } }], usage: { prompt_tokens: 900, completion_tokens: 60 } }));
  });
});
server.on('error', (error) => { console.error(`Porta 4792 non disponibile (${error.code}): un altro collaudo la sta usando.`); process.exit(1); });
server.listen(4792, '127.0.0.1', () => console.log('[ascolto simulato] in attesa su 127.0.0.1:4792'));
