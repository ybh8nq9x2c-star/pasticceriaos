#!/usr/bin/env node
// =============================================================================
// scripts/patches/next-stale-server-patch.mjs — ADR 018 (risposta «lazy» superata applicata sopra una
// navigazione più recente). Stesso modello di react-render-phase-ping.mjs (ADR 010).
//
// Difetto (router di Next 15.5.29, senza PPR): quando una navigazione applica l'albero prima dei dati,
// layout-router avvia in render un «lazy fetch» del segmento senza dati e, all'arrivo della riga 0, invia
// ACTION_SERVER_PATCH con `previousTree` (l'albero del render che l'ha avviato). serverPatchReducer IGNORA
// `previousTree`, e applyRouterStatePatchToTree all'ultimo livello sostituisce il segmento senza confrontarlo
// (applyPatch: segmenti diversi → `return patchTree`). Se nel frattempo è partita un'altra navigazione
// (Produzione → Magazzino) e la risposta di Produzione arriva DOPO, l'albero torna a Produzione con l'URL
// ancora /inventory, e nessuna richiesta lo ripara (fermo F0, NAVIGAZIONE_RAPIDA.md §5).
//
// Correzione: se lo stato del router è cambiato dopo il render che ha avviato il fetch
// (`action.previousTree !== state.tree`, la stessa condizione con cui Next 16.5 tratta un server patch
// superato) e la risposta non è un redirect, i dati vanno SOLO nella cache: albero e URL restano quelli
// correnti. La cache riempita fa sì che il segmento, se è ancora nell'albero o ci si torna, si renda dai
// dati arrivati invece di restare appeso. Nessuna costante di React toccata; solo il reducer di Next.
//
//   node scripts/patches/next-stale-server-patch.mjs          # applica (postinstall)
//   node scripts/patches/next-stale-server-patch.mjs --check  # verifica (prebuild, test)
//   node scripts/patches/next-stale-server-patch.mjs --revert <cartella>  # SOLO banco di prova: ripristina il
//        reducer originale nella COPIA indicata (prova «rossa prima»), mai nel repo
//
// Guardie: versione di Next attesa ESATTA; ogni file deve contenere il punto d'innesto una sola volta oppure
// la correzione già applicata; numero di file atteso. Qualsiasi altra situazione è un errore: con un'altra
// versione di Next la patch va rivista (o tolta: Next 16 non ha più questo codice), mai saltata in silenzio.
// Idempotente.
// =============================================================================

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED_NEXT_VERSION = '15.5.29';
export const MARKER = '/* bakeryos ADR-018: server patch superato, solo cache */';

/** Punto d'innesto: subito dopo la destrutturazione di ogni elemento del flightData. */
export const LOOP_ANCHOR = 'const { segmentPath: flightSegmentPath, tree: treePatch } = normalizedFlightData;';

/** I due reducer compilati (ESM per il bundle del browser, CJS per il server) e i nomi usati da ciascuno. */
export const TARGETS = [
  {
    rel: 'dist/esm/client/components/router-reducer/reducers/server-patch-reducer.js',
    create: 'createEmptyCacheNode()',
    apply: 'applyFlightData',
  },
  {
    rel: 'dist/client/components/router-reducer/reducers/server-patch-reducer.js',
    create: '(0, _approuter.createEmptyCacheNode)()',
    apply: '(0, _applyflightdata.applyFlightData)',
  },
];
export const EXPECTED_FILES = TARGETS.length;

/** Il blocco inserito dopo LOOP_ANCHOR per un dato file. */
export function guardBlock(target) {
  return `${LOOP_ANCHOR}
        ${MARKER}
        if (!canonicalUrlOverride && action.previousTree !== state.tree) {
            const cache = ${target.create};
            ${target.apply}(navigatedAt, currentCache, cache, normalizedFlightData);
            mutable.cache = cache;
            currentCache = cache;
            continue;
        }`;
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

/** Stato di un sorgente: 'patched' | 'original' | 'ambiguous'. */
export function classify(source, target) {
  const marked = count(source, MARKER);
  const guarded = count(source, guardBlock(target));
  const anchors = count(source, LOOP_ANCHOR);
  if (marked === 1 && guarded === 1 && anchors === 1) return 'patched';
  if (marked === 0 && guarded === 0 && anchors === 1) return 'original';
  return 'ambiguous';
}

/** Applica la correzione a un sorgente (puro). */
export function patchSource(source, target) {
  const state = classify(source, target);
  if (state === 'original') return source.replace(LOOP_ANCHOR, guardBlock(target));
  if (state === 'patched') return source;
  throw new Error(`sorgente non riconosciuto (${state})`);
}

/** Inverso di patchSource: solo per la prova «rossa prima» su una copia dell'app. */
export function revertSource(source, target) {
  const state = classify(source, target);
  if (state === 'patched') return source.replace(guardBlock(target), LOOP_ANCHOR);
  if (state === 'original') return source;
  throw new Error(`sorgente non riconosciuto (${state})`);
}

export function run({ root, check, revert = false }) {
  const nextDir = path.join(root, 'node_modules/next');
  if (!existsSync(nextDir)) return { ok: false, errors: ['node_modules/next assente: esegui npm ci'], files: [] };
  const version = JSON.parse(readFileSync(path.join(nextDir, 'package.json'), 'utf8')).version;
  if (version !== EXPECTED_NEXT_VERSION) {
    return {
      ok: false,
      errors: [
        `Next ${version} ≠ ${EXPECTED_NEXT_VERSION}: la patch ADR 018 va rivista. Next 16 non ha più il lazy fetch ` +
          `né questo server patch: con Next 16 togli lo script; con un'altra 15.x aggiorna i punti d'innesto.`,
      ],
      files: [],
    };
  }
  const errors = [];
  const files = [];
  for (const target of TARGETS) {
    const file = path.join(nextDir, target.rel);
    const rel = path.relative(root, file);
    if (!existsSync(file)) { errors.push(`${rel}: file assente`); continue; }
    const source = readFileSync(file, 'utf8');
    const state = classify(source, target);
    if (state === 'ambiguous') { errors.push(`${rel}: sorgente non riconosciuto`); continue; }
    files.push({ rel, state });
    if (revert) {
      if (state === 'patched') writeFileSync(file, revertSource(source, target));
    } else if (state !== 'patched') {
      if (check) errors.push(`${rel}: correzione ADR 018 NON applicata (esegui npm ci / npm run postinstall)`);
      else writeFileSync(file, patchSource(source, target));
    }
  }
  if (files.length !== EXPECTED_FILES) {
    errors.push(`attesi ${EXPECTED_FILES} reducer da correggere, trovati ${files.length}`);
  }
  return { ok: errors.length === 0, errors, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const revertAt = process.argv.indexOf('--revert');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const root = revertAt !== -1 ? path.resolve(process.argv[revertAt + 1] ?? '') : repoRoot;
  if (revertAt !== -1 && (root === repoRoot || !process.argv[revertAt + 1])) {
    console.error("✗ ADR 018: --revert solo su una COPIA dell'app, mai sul repo");
    process.exit(1);
  }
  const check = process.argv.includes('--check');
  const res = run({ root, check, revert: revertAt !== -1 });
  if (!res.ok) {
    for (const e of res.errors) console.error(`✗ ADR 018: ${e}`);
    process.exit(1);
  }
  const applied = res.files.filter((f) => f.state !== 'patched').length;
  if (revertAt !== -1) {
    console.log(`✓ ADR 018: reducer originale ripristinato in ${res.files.length} file di ${root} (banco di prova)`);
    process.exit(0);
  }
  console.log(
    check
      ? `✓ ADR 018: correzione del server patch superato presente in ${res.files.length} file`
      : `✓ ADR 018: correzione del server patch superato ${applied ? `applicata a ${applied}` : 'già presente in'} ${applied ? 'file' : `${res.files.length} file`}`,
  );
}
