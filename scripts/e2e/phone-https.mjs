// =============================================================================
// scripts/e2e/phone-https.mjs — l'app dello stack LOCALE raggiungibile dal telefono in HTTPS, sulla rete di casa.
//
// Serve alla prova manuale del microfono (docs/agent-web-operations.md §4): il browser concede il microfono solo a
// una pagina in HTTPS (o su localhost). Questo è un inoltro HTTPS → http://127.0.0.1:<porta dell'app> con un
// certificato autofirmato creato al momento, valido per l'indirizzo di rete di questo computer. Nessun servizio
// esterno, nessun tunnel: funziona solo dentro la stessa rete Wi-Fi. Dati solo sintetici (stack locale).
//
//   node scripts/e2e/phone-https.mjs [porta-app=3520] [porta-https=3543]
//
// Il telefono mostrerà l'avviso di certificato non riconosciuto: si prosegue («Avanzate» › «Procedi», su iPhone
// «Mostra dettagli» › «visita questo sito web»). I collegamenti «Apri nel sito» nelle risposte dell'agente puntano
// all'indirizzo locale dell'app (NEXT_PUBLIC_APP_URL) e dal telefono non si aprono: non fanno parte della prova.
// =============================================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const appPort = Number(process.argv[2] ?? 3520);
const port = Number(process.argv[3] ?? 3543);
const lan = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
if (!lan) { console.error('Nessun indirizzo di rete: collega il computer al Wi-Fi.'); process.exit(1); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bakeryos-phone-'));
const key = path.join(dir, 'key.pem');
const cert = path.join(dir, 'cert.pem');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', key, '-out', cert,
  '-subj', '/CN=BakeryOS prova locale', '-addext', `subjectAltName=IP:${lan}`], { stdio: 'ignore' });

const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
  // L'intestazione Host resta quella chiesta dal telefono: le azioni del server confrontano Origin e Host.
  const upstream = http.request({ host: '127.0.0.1', port: appPort, method: req.method, path: req.url, headers: { ...req.headers, 'x-forwarded-proto': 'https' } }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }); res.end('App locale non raggiungibile.'); });
  req.pipe(upstream);
});
server.listen(port, '0.0.0.0', () => console.log(`Dal telefono (stessa rete Wi-Fi): https://${lan}:${port}/login  →  app locale :${appPort}`));
const stop = () => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
