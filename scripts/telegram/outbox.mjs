#!/usr/bin/env node
// =============================================================================
// scripts/telegram/outbox.mjs — ricevitore FINTO degli invii ai fornitori.
//
// Nel banco di prova ORDER_DISPATCH_WEBHOOK_URL punta qui: quando un ordine viene
// «inviato» (dal sito o dalla chat) l'app fa la sua chiamata vera, ma nessuna email
// parte. Ogni invio simulato finisce su una riga di TELEGRAM_BENCH_OUTBOX, senza
// il link al portale (che contiene un token d'accesso).
// =============================================================================
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const port = Number(process.env.TELEGRAM_BENCH_OUTBOX_PORT ?? 4794);
const file = process.env.TELEGRAM_BENCH_OUTBOX;
if (!file) { console.error('✗ TELEGRAM_BENCH_OUTBOX mancante.'); process.exit(1); }

createServer((req, res) => {
  let data = '';
  req.on('data', (chunk) => { data += chunk; if (data.length > 512 * 1024) req.destroy(); });
  req.on('end', () => {
    try {
      const { type, order } = JSON.parse(data);
      const line = {
        quando: new Date().toISOString(), tipo: type, ordine: order?.orderId, invio: req.headers['idempotency-key'] ?? null,
        fornitore: order?.supplierName, email: order?.supplierEmail,
        righe: (order?.lines ?? []).map((l) => `${l.name} ${l.quantity} ${l.unit}`),
        link_portale: order?.portalOrderUrl ? 'presente (omesso)' : 'assente',
      };
      appendFileSync(file, `${JSON.stringify(line)}\n`);
      console.log(`${line.quando.slice(11, 19)} invio SIMULATO a ${line.fornitore ?? 'fornitore'}: ${line.righe.length} righe (nessuna email reale)`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true,"simulated":true}');
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"ok":false}');
    }
  });
}).listen(port, '127.0.0.1', () => console.log(`ricevitore finto degli invii ai fornitori su 127.0.0.1:${port}`));
