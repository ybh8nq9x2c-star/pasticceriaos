// =============================================================================
// e2e/perf/proxy.mjs — proxy di misura tra l'app (server e browser) e Kong dello
// stack LOCALE. Non modifica le richieste: le inoltra, conta e (facoltativo)
// aggiunge un ritardo fisso per richiesta, per simulare la distanza app → DB.
//
//   node e2e/perf/proxy.mjs --listen 57399 --target http://127.0.0.1:57321 \
//        --log /path/requests.jsonl [--delay-ms 0]
//
// Il ritardo si cambia a caldo: POST http://127.0.0.1:<listen>/__perf/delay?ms=N
// Un marcatore nel log: POST /__perf/mark?label=… (separa scenari e ripetizioni).
// Registra: ora, metodo, famiglia (auth/rest/rpc/storage), percorso senza query,
// stato, byte della risposta, durata, origine (server Node o browser) e il
// marcatore corrente. Nessun corpo, nessun header di autorizzazione.
// Rifiuta un target che non sia localhost.
// =============================================================================
import http from 'node:http';
import fs from 'node:fs';

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const listen = Number(arg('listen', '57399'));
const target = new URL(arg('target', 'http://127.0.0.1:57321'));
const logPath = arg('log', 'requests.jsonl');
let delayMs = Number(arg('delay-ms', '0'));
let mark = 'start';
if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(target.hostname)) { console.error('target non locale'); process.exit(2); }
const log = fs.createWriteStream(logPath, { flags: 'a' });

function family(path) {
  if (path.startsWith('/auth/')) return 'auth';
  if (path.startsWith('/rest/v1/rpc/')) return 'rpc';
  if (path.startsWith('/rest/')) return 'rest';
  if (path.startsWith('/storage/')) return 'storage';
  return 'other';
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__perf/delay') { delayMs = Number(url.searchParams.get('ms') ?? 0); res.end(String(delayMs)); return; }
  if (url.pathname === '/__perf/mark') { mark = url.searchParams.get('label') ?? ''; log.write(JSON.stringify({ t: Date.now(), mark, event: 'mark' }) + '\n'); res.end('ok'); return; }
  const t0 = performance.now();
  const ua = String(req.headers['user-agent'] ?? '');
  const origin = /Mozilla|Chrome/.test(ua) ? 'browser' : 'server';
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => setTimeout(() => {
    const up = http.request({ hostname: target.hostname, port: target.port, method: req.method, path: req.url, headers: { ...req.headers, host: target.host } }, (r) => {
      let bytes = 0;
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.on('data', (c) => { bytes += c.length; res.write(c); });
      r.on('end', () => {
        res.end();
        // `select=` e i nomi dei filtri descrivono la forma della query (non i valori): utili per deduplicare.
        const shape = [...url.searchParams.keys()].sort().join(',');
        log.write(JSON.stringify({ t: Date.now(), mark, m: req.method, f: family(url.pathname), p: url.pathname, q: shape, s: r.statusCode, b: bytes, ms: Math.round(performance.now() - t0), o: origin, d: delayMs }) + '\n');
      });
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    up.end(Buffer.concat(chunks));
  }, delayMs));
}).listen(listen, '127.0.0.1', () => console.log(`proxy :${listen} → ${target.href} (delay ${delayMs} ms)`));
