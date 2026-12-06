import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

/**
 * ADR 010: impronta del react-dom incluso in Next (dove postinstall applica la
 * correzione del ping). La cache webpack valuta node_modules per VERSIONE del
 * pacchetto, non per contenuto: senza questa impronta una cache costruita prima
 * della patch (es. la cache di build su Railway) servirebbe ancora il React
 * difettoso, a parità di Next 15.5.29.
 */
function compiledReactDomFingerprint() {
  const hash = createHash('sha256');
  const compiled = join(ROOT, 'node_modules/next/dist/compiled');
  for (const pkg of ['react-dom', 'react-dom-experimental']) {
    const cjs = join(compiled, pkg, 'cjs');
    for (const name of readdirSync(cjs).sort()) hash.update(name).update(readFileSync(join(cjs, name)));
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * ADR 018: impronta dei due reducer del server patch di Next (dove postinstall applica la correzione del
 * patch superato). Stesso motivo dell'ADR 010: senza, una cache webpack costruita prima della patch
 * servirebbe il reducer originale nel bundle del browser.
 */
function patchedRouterFingerprint() {
  const hash = createHash('sha256');
  const reducers = join(ROOT, 'node_modules/next/dist');
  for (const rel of [
    'esm/client/components/router-reducer/reducers/server-patch-reducer.js',
    'client/components/router-reducer/reducers/server-patch-reducer.js',
  ]) {
    hash.update(rel).update(readFileSync(join(reducers, rel)));
  }
  return hash.digest('hex').slice(0, 16);
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Root di tracing esplicita: senza, Next 15 risale al primo package-lock.json
  // trovato fuori dal repo (es. nella home) e sbaglia i path di output.
  outputFileTracingRoot: ROOT,

  eslint: {
    // Linting eseguito separatamente via `npm run lint`.
    ignoreDuringBuilds: true,
  },

  // pdf-parse (goods receipt engine) va risolto a runtime Node, non bundlato:
  // il wrapper del pacchetto ha side-effect incompatibili con webpack.
  // (Next 15: ex `experimental.serverComponentsExternalPackages`.)
  serverExternalPackages: ['pdf-parse'],

  // V2: foto del DDT e PDF arrivano via Server Action. Il limite di default è
  // 1 MB, sotto qualunque foto da telefono: si allinea al limite del bucket
  // (10 MB, 031) più il margine del multipart. La validazione vera (magic byte,
  // dimensione) resta in lib/upload-validation.ts.
  experimental: {
    serverActions: { bodySizeLimit: '11mb' },
  },

  // Compressione gzip e header puliti
  compress: true,
  poweredByHeader: false,

  images: {
    // SECURITY (F-01, SECURITY_REPORT.md): l'app non usa next/image, quindi
    // l'Image Optimization API (/_next/image, raggiungibile senza auth) è solo
    // superficie d'attacco. Con Next ≥15.5.28 le advisory RCE sono chiuse, ma
    // l'optimizer resta spento per riduzione della superficie (W7). Se un giorno
    // serve next/image: togliere questa riga E configurare `remotePatterns`.
    unoptimized: true,
  },

  webpack(config) {
    // ADR 010 / ADR 018: la cache si invalida quando cambia il react-dom incluso in Next (patch del ping)
    // o il reducer del server patch (patch superato).
    if (config.cache && typeof config.cache === 'object') {
      config.cache.version =
        `${config.cache.version ?? ''}|react-dom:${compiledReactDomFingerprint()}|next-router:${patchedRouterFingerprint()}`;
    }
    return config;
  },

  async headers() {
    return [
      {
        source: '/_next/static/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        // Il portale fornitore contiene il token nel path: mai in cache condivise.
        source: '/portal/:path*',
        headers: [
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
    ];
  },
};

export default nextConfig;
