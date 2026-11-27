#!/usr/bin/env node
// =============================================================================
// scripts/patches/react-render-phase-ping.mjs — ADR 010 (opzione A, approvata).
//
// Backport della correzione di React per il «ping perso durante il render»
// (react/react#37805) nella copia di react-dom INCLUSA IN NEXT
// (node_modules/next/dist/compiled/react-dom*), che è quella usata dall'App
// Router (il `react` di package.json non lo è).
//
// Difetto: in pingSuspendedRoot, se il ping arriva DURANTE il render con la root
// già RootSuspendedWithDelay, il ramo «riavvia lo stack» non fa nulla (siamo nel
// render) e il ping non viene registrato; il markRootSuspended successivo azzera
// pingedLanes e la transizione resta sospesa per sempre (B1 navigazione
// /recipes → /recipes/[id], B2 esiti di server action: UX_REMEDIATION_REPORT
// «Fix pre-V7»). Correzione: in quel caso registrare il ping in
// workInProgressRootPingedLanes, come fa già l'altro ramo.
//
//   node scripts/patches/react-render-phase-ping.mjs          # applica (postinstall)
//   node scripts/patches/react-render-phase-ping.mjs --check  # verifica (prebuild, test)
//   node scripts/patches/react-render-phase-ping.mjs --revert <cartella>  # SOLO banco di riproduzione:
//        ripristina il codice difettoso nella copia indicata (scripts/e2e/b1-repro), mai nel repo
//
// Guardie: versione di Next attesa ESATTA; ogni file deve contenere il codice
// difettoso una sola volta oppure il marcatore della patch; numero di file
// atteso. Qualsiasi altra situazione è un errore: con un'altra versione di Next
// la patch va rivista (o tolta, se Next include già il fix), mai saltata in
// silenzio. Idempotente.
// =============================================================================

import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED_NEXT_VERSION = '15.5.29';
export const EXPECTED_FILES = 10;
export const MARKER = '/* bakeryos ADR-010: ping in render registrato */';

// Build di produzione/profiling (minificate a metà: costanti già sostituite).
const PROD_BUGGY = `      ? 0 === (executionContext & 2) && prepareFreshStack(root, 0)
      : (workInProgressRootPingedLanes |= pingedLanes),`;
const PROD_FIXED = `      ? 0 === (executionContext & 2)
        ? prepareFreshStack(root, 0)
        : (workInProgressRootPingedLanes |= pingedLanes) ${MARKER}
      : (workInProgressRootPingedLanes |= pingedLanes),`;

// Build di sviluppo (nomi delle costanti leggibili).
const DEV_BUGGY = `          ? (executionContext & RenderContext) === NoContext &&
            prepareFreshStack(root, 0)
          : (workInProgressRootPingedLanes |= pingedLanes),`;
const DEV_FIXED = `          ? (executionContext & RenderContext) === NoContext
            ? prepareFreshStack(root, 0)
            : (workInProgressRootPingedLanes |= pingedLanes) ${MARKER}
          : (workInProgressRootPingedLanes |= pingedLanes),`;

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

/** Stato di un sorgente: 'patched' | 'buggy-prod' | 'buggy-dev' | 'none' | 'ambiguous'. */
export function classify(source) {
  const marked = count(source, MARKER);
  const prod = count(source, PROD_BUGGY);
  const dev = count(source, DEV_BUGGY);
  if (marked === 1 && prod === 0 && dev === 0) return 'patched';
  if (marked === 0 && prod === 1 && dev === 0) return 'buggy-prod';
  if (marked === 0 && prod === 0 && dev === 1) return 'buggy-dev';
  if (marked === 0 && prod === 0 && dev === 0) return 'none';
  return 'ambiguous';
}

/** Applica la correzione a un sorgente (puro). */
export function patchSource(source) {
  const state = classify(source);
  if (state === 'buggy-prod') return source.replace(PROD_BUGGY, PROD_FIXED);
  if (state === 'buggy-dev') return source.replace(DEV_BUGGY, DEV_FIXED);
  if (state === 'patched') return source;
  throw new Error(`sorgente non riconosciuto (${state})`);
}

/** Inverso di patchSource: solo per riprodurre il difetto su una copia (scripts/e2e/b1-repro). */
export function revertSource(source) {
  const state = classify(source);
  if (state === 'patched') return source.replace(PROD_FIXED, PROD_BUGGY).replace(DEV_FIXED, DEV_BUGGY);
  if (state === 'buggy-prod' || state === 'buggy-dev') return source;
  throw new Error(`sorgente non riconosciuto (${state})`);
}

export function run({ root, check, revert = false }) {
  const nextDir = path.join(root, 'node_modules/next');
  const errors = [];
  if (!existsSync(nextDir)) return { ok: false, errors: ['node_modules/next assente: esegui npm ci'], files: [] };
  const version = JSON.parse(readFileSync(path.join(nextDir, 'package.json'), 'utf8')).version;
  if (version !== EXPECTED_NEXT_VERSION) {
    errors.push(
      `Next ${version} ≠ ${EXPECTED_NEXT_VERSION}: la patch ADR 010 va rivista. Se questa versione di Next include ` +
        `già la correzione di React (react/react#37805), togli la patch; altrimenti aggiorna i pattern.`,
    );
    return { ok: false, errors, files: [] };
  }
  const compiled = path.join(nextDir, 'dist/compiled');
  const files = [];
  for (const pkg of readdirSync(compiled).filter((d) => /^react-dom(-experimental)?$/.test(d))) {
    const cjs = path.join(compiled, pkg, 'cjs');
    for (const name of readdirSync(cjs).filter((n) => n.endsWith('.js'))) {
      const file = path.join(cjs, name);
      const source = readFileSync(file, 'utf8');
      const state = classify(source);
      if (state === 'none') continue;
      const rel = path.relative(root, file);
      if (state === 'ambiguous') { errors.push(`${rel}: pattern ambiguo`); continue; }
      files.push({ rel, state });
      if (revert) {
        if (state === 'patched') writeFileSync(file, revertSource(source));
      } else if (state !== 'patched') {
        if (check) errors.push(`${rel}: correzione ADR 010 NON applicata (esegui npm ci / npm run postinstall)`);
        else writeFileSync(file, patchSource(source));
      }
    }
  }
  if (files.length !== EXPECTED_FILES) {
    errors.push(`attesi ${EXPECTED_FILES} file di react-dom da correggere, trovati ${files.length}`);
  }
  return { ok: errors.length === 0, errors, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const revertAt = process.argv.indexOf('--revert');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const root = revertAt !== -1 ? path.resolve(process.argv[revertAt + 1] ?? '') : repoRoot;
  if (revertAt !== -1 && (root === repoRoot || !process.argv[revertAt + 1])) {
    console.error('✗ ADR 010: --revert solo su una COPIA dell\'app (es. ~/.bakeryos-e2e/app), mai sul repo');
    process.exit(1);
  }
  const check = process.argv.includes('--check');
  const res = run({ root, check, revert: revertAt !== -1 });
  if (!res.ok) {
    for (const e of res.errors) console.error(`✗ ADR 010: ${e}`);
    process.exit(1);
  }
  const applied = res.files.filter((f) => f.state !== 'patched').length;
  if (revertAt !== -1) {
    console.log(`✓ ADR 010: codice difettoso ripristinato in ${res.files.length} file di ${root} (banco di riproduzione)`);
    process.exit(0);
  }
  console.log(
    check
      ? `✓ ADR 010: correzione del ping React presente in ${res.files.length} file`
      : `✓ ADR 010: correzione del ping React ${applied ? `applicata a ${applied}` : 'già presente in'} ${applied ? 'file' : `${res.files.length} file`}`,
  );
}
