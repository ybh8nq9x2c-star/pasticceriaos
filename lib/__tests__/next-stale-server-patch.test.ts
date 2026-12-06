// =============================================================================
// ADR 018 — il reducer del server patch di Next 15.5.29 non applica una risposta «lazy» superata sopra una
// navigazione più recente (fermo F0 Produzione → Magazzino). Se questo test fallisce dopo un cambio di
// versione di Next: leggi l'ADR prima di toccare la patch.
// =============================================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Module from 'node:module';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import {
  classify,
  patchSource,
  revertSource,
  run,
  guardBlock,
  LOOP_ANCHOR,
  MARKER,
  TARGETS,
  EXPECTED_FILES,
  // @ts-expect-error — modulo .mjs senza dichiarazioni di tipo
} from '../../scripts/patches/next-stale-server-patch.mjs';

const ROOT = path.resolve(__dirname, '../..');
const COMPONENTS = path.join(ROOT, 'node_modules/next/dist/client/components');
const REDUCER = path.join(COMPONENTS, 'router-reducer/reducers/server-patch-reducer.js');

type Target = { rel: string; create: string; apply: string };
const [ESM, CJS] = TARGETS as Target[];

// ---------------------------------------------------------------------------
// Trasformazione del sorgente
// ---------------------------------------------------------------------------
const LOOP = (anchor: string) => `    for (const normalizedFlightData of flightData){
        ${anchor}
        const newTree = applyRouterStatePatchToTree(['', ...flightSegmentPath], currentTree, treePatch, state.canonicalUrl);
    }`;

describe('ADR 018 — trasformazione del reducer', () => {
  for (const target of [ESM, CJS]) {
    it(`${target.rel.startsWith('dist/esm') ? 'ESM' : 'CJS'}: inserisce il controllo, è idempotente e reversibile`, () => {
      const original = LOOP(LOOP_ANCHOR);
      expect(classify(original, target)).toBe('original');
      const patched = patchSource(original, target);
      expect(classify(patched, target)).toBe('patched');
      expect(patched).toContain(MARKER);
      expect(patched).toContain('if (!canonicalUrlOverride && action.previousTree !== state.tree) {');
      expect(patched).toContain(`const cache = ${target.create};`);
      expect(patchSource(patched, target)).toBe(patched);
      expect(revertSource(patched, target)).toBe(original);
    });
  }

  it('rifiuta un sorgente ambiguo invece di saltarlo', () => {
    const doubled = LOOP(LOOP_ANCHOR) + LOOP(LOOP_ANCHOR);
    expect(classify(doubled, CJS)).toBe('ambiguous');
    expect(() => patchSource(doubled, CJS)).toThrow(/non riconosciuto/);
    expect(() => patchSource('nessun punto d’innesto', CJS)).toThrow(/non riconosciuto/);
  });

  it('node_modules: i due reducer inclusi in Next sono corretti', () => {
    const res = run({ root: ROOT, check: true });
    expect(res.errors).toEqual([]);
    expect(res.files).toHaveLength(EXPECTED_FILES);
    expect(res.files.every((f: { state: string }) => f.state === 'patched')).toBe(true);
    expect(readFileSync(REDUCER, 'utf8')).toContain(guardBlock(CJS));
  });
});

// ---------------------------------------------------------------------------
// Comportamento del reducer vero (CJS di node_modules), con il codice corretto e con quello originale
// ---------------------------------------------------------------------------
// I moduli del browser (app-router, fetch del client Flight) non si caricano in Node: si sostituiscono solo
// quelli, con le stesse funzioni usate dal reducer. Il resto (applyRouterStatePatchToTree, applyFlightData,
// handleMutable…) è il codice di Next.
const emptyCache = () => ({
  lazyData: null, rsc: null, prefetchRsc: null, head: null, prefetchHead: null,
  parallelRoutes: new Map(), loading: null, navigatedAt: -1,
});
const STUBS: Record<string, unknown> = {
  [path.join(COMPONENTS, 'app-router.js')]: { createEmptyCacheNode: emptyCache },
  [path.join(COMPONENTS, 'router-reducer/reducers/navigate-reducer.js')]: {
    handleExternalUrl: () => { throw new Error('handleExternalUrl non atteso'); },
  },
  [path.join(COMPONENTS, 'router-reducer/fetch-server-response.js')]: {
    fetchServerResponse: () => { throw new Error('fetch non atteso'); },
  },
};
type Loader = (request: string, parent: unknown, ...rest: unknown[]) => unknown;
const M = Module as unknown as {
  _load: Loader;
  _resolveFilename: (request: string, parent: unknown, ...rest: unknown[]) => string;
  _nodeModulePaths: (dir: string) => string[];
  new (id: string, parent: unknown): { filename: string; paths: string[]; exports: Record<string, unknown>; _compile: (src: string, file: string) => void };
};
let originalLoad: Loader;

beforeAll(() => {
  originalLoad = M._load;
  M._load = function (request, parent, ...rest) {
    let resolved: string | undefined;
    try { resolved = M._resolveFilename(request, parent, ...rest); } catch { /* lo risolve il loader originale */ }
    if (resolved && resolved in STUBS) return STUBS[resolved];
    return originalLoad.call(this, request, parent, ...rest);
  };
});
afterAll(() => { M._load = originalLoad; });

/** Compila il sorgente dato come se fosse il reducer installato (stessi require relativi), senza scrivere file. */
function loadReducer(source: string) {
  const mod = new M(REDUCER, null);
  mod.filename = REDUCER;
  mod.paths = M._nodeModulePaths(path.dirname(REDUCER));
  mod._compile(source, REDUCER);
  return mod.exports.serverPatchReducer as (state: State, action: unknown) => State;
}

type Tree = [string, Record<string, unknown>, ...unknown[]];
type State = { tree: Tree; canonicalUrl: string; [k: string]: unknown };
const leaf = (segment: string): Tree => [segment, { children: ['__PAGE__', {}] }];
const treeAt = (segment: string): Tree => ['', { children: ['(main)', { children: leaf(segment) }] }, null, null, true];
const segmentOf = (s: State) => ((s.tree[1].children as Tree)[1].children as Tree)[0];

const INVENTORY = treeAt('inventory');
const PRODUCTION = treeAt('production');
/** Stato dopo la navigazione a Magazzino: albero e URL di /inventory. */
const stateOnInventory = (): State => ({
  tree: INVENTORY,
  cache: emptyCache(),
  canonicalUrl: '/inventory',
  nextUrl: '/inventory',
  pushRef: { pendingPush: false, mpaNavigation: false, preserveCustomHistoryState: true },
  focusAndScrollRef: { apply: false, onlyHashChange: false, hashFragment: null, segmentPaths: [] },
  prefetchCache: new Map(),
});
/** Risposta del lazy fetch di Produzione (riga 0: patch del segmento sotto `(main)`). */
const productionPatch = (previousTree: Tree, canonicalUrl?: URL) => ({
  type: 'server-patch',
  previousTree,
  navigatedAt: Date.now(),
  serverResponse: {
    canonicalUrl,
    flightData: [{
      segmentPath: ['children', '(main)', 'children'],
      tree: leaf('production'),
      seedData: null, head: null, isHeadPartial: false, isRootRender: false,
      pathToSegment: ['', 'children', '(main)', 'children'],
    }],
  },
});

describe('ADR 018 — reducer del server patch (codice di Next)', () => {
  it('codice originale: la risposta superata di Produzione rimette Produzione con l’URL /inventory (il fermo F0)', () => {
    const stock = loadReducer(revertSource(readFileSync(REDUCER, 'utf8'), CJS));
    const next = stock(stateOnInventory(), productionPatch(PRODUCTION));
    expect(segmentOf(next)).toBe('production');
    expect(next.canonicalUrl).toBe('/inventory');
  });

  it('con la correzione: la risposta superata va solo in cache, albero e URL restano su Magazzino', () => {
    const fixed = loadReducer(readFileSync(REDUCER, 'utf8'));
    const before = stateOnInventory();
    const next = fixed(before, productionPatch(PRODUCTION));
    expect(next.tree).toBe(before.tree);
    expect(segmentOf(next)).toBe('inventory');
    expect(next.canonicalUrl).toBe('/inventory');
    expect(next.cache).not.toBe(before.cache);
  });

  it('con la correzione: una risposta non superata (stesso albero) si applica come prima', () => {
    const fixed = loadReducer(readFileSync(REDUCER, 'utf8'));
    const before = stateOnInventory();
    const next = fixed(before, productionPatch(before.tree));
    expect(segmentOf(next)).toBe('production');
  });

  it('con la correzione: un redirect segue il percorso originale (residuo dichiarato nell’ADR)', () => {
    const fixed = loadReducer(readFileSync(REDUCER, 'utf8'));
    const next = fixed(stateOnInventory(), productionPatch(PRODUCTION, new URL('http://localhost/login')));
    expect(next.canonicalUrl).toBe('/login');
  });
});
