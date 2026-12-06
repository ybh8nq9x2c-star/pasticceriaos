// =============================================================================
// e2e/helpers/stale-patch.ts — ADR 018: prove controllate della risposta «lazy» superata (fermo F0).
//
// Next 15.5.29 naviga verso una pagina dinamica applicando prima l'albero (prefetch senza dati) e poi chiede i
// dati con un «lazy fetch» (GET RSC senza Next-Router-Prefetch). Qui quella richiesta viene TRATTENUTA per un
// tempo fisso, così l'ordine di arrivo delle risposte non dipende dal caso: la risposta della pagina lasciata
// arriva dopo quella della navigazione successiva. Con il reducer originale l'albero torna alla pagina lasciata
// mentre l'URL resta quello nuovo; con la correzione la risposta tardiva va solo in cache.
// =============================================================================
import { expect, type Locator, type Page, type Request } from '@playwright/test';

/** Come si raggiungono le destinazioni: barra in basso del telefono o sidebar del desktop. */
export type Nav = {
  link: (page: Page, href: string) => Locator;
  /** Rende visibile il link (il prefetch parte solo per i link visibili). */
  reveal: (page: Page, href: string) => Promise<void>;
};

export const mobileNav: Nav = {
  link: (page, href) => page.getByRole('navigation', { name: 'Navigazione rapida' }).locator(`a[href="${href}"]`),
  reveal: async () => {},
};

const sidebar = (page: Page) => page.getByRole('complementary', { name: 'Navigazione principale' });

// Sul desktop Produzione e Magazzino stanno nella sezione richiudibile «Operativo», chiusa fuori dalle sue pagine.
export const desktopNav: Nav = {
  link: (page, href) => sidebar(page).locator(`a[href="${href}"]`),
  reveal: async (page, href) => {
    const link = sidebar(page).locator(`a[href="${href}"]`);
    if (!(await link.isVisible())) await sidebar(page).locator('summary[aria-label="Operativo"]').click();
    await expect(link).toBeVisible();
  },
};

/** Tocco su una destinazione, aprendo prima la sezione che la contiene se serve. */
export async function go(nav: Nav, page: Page, href: string) {
  await nav.reveal(page, href);
  await nav.link(page, href).click();
}

// allHeaders(): in Chromium headers() può dare le sole intestazioni provvisorie, senza RSC e Next-Router-Prefetch.
async function kind(req: Request): Promise<'prefetch' | 'navigation' | 'other'> {
  if (!new URL(req.url()).searchParams.has('_rsc')) return 'other';
  const h = await req.allHeaders();
  if (h['rsc'] !== '1') return 'other';
  return h['next-router-prefetch'] === '1' ? 'prefetch' : 'navigation';
}

/**
 * Registra i prefetch arrivati con 200 (da chiamare PRIMA della prima goto). Conta la risposta e non la fine della
 * richiesta: in Chromium Playwright segnala a volte ERR_ABORTED su prefetch che la pagina ha ricevuto per intero
 * (verificato leggendo le risposte dalla pagina: 200 e corpo completo).
 */
export function trackPrefetches(page: Page): Set<string> {
  const done = new Set<string>();
  page.on('response', async (res) => {
    if (res.status() === 200 && (await kind(res.request())) === 'prefetch') done.add(new URL(res.url()).pathname);
  });
  return done;
}

/** Attende che i link indicati abbiano il prefetch (solo albero): è la condizione del lazy fetch. */
export async function waitPrefetched(done: Set<string>, paths: string[]) {
  await expect
    .poll(() => paths.filter((p) => !done.has(p)), { message: `prefetch di ${paths.join(', ')}`, timeout: 20_000 })
    .toEqual([]);
}

export type Hold = {
  request: Promise<Request>;
  /** Vero da quando la risposta trattenuta è stata lasciata partire. */
  released: () => boolean;
  finished: () => Promise<void>;
};

/**
 * Trattiene per `ms` le prime `times` richieste di navigazione RSC (non prefetch) verso `pathname`.
 * `finished()` si risolve quando la risposta trattenuta è arrivata per intero.
 * Con `renderNow` la richiesta parte subito e il server risponde con i dati di quel momento; è la risposta a
 * restare ferma per `ms` prima di arrivare al browser. Serve quando nel frattempo i dati cambiano (Server Action).
 */
export async function holdNavigationFetch(
  page: Page, pathname: string, ms: number, times = 1, opts: { renderNow?: boolean } = {},
): Promise<Hold> {
  let remaining = times;
  let released = false;
  let resolveRequest!: (r: Request) => void;
  const request = new Promise<Request>((r) => (resolveRequest = r));
  await page.route(
    (url) => url.pathname === pathname && url.searchParams.has('_rsc'),
    async (route) => {
      const req = route.request();
      if ((await kind(req)) !== 'navigation' || remaining <= 0) return route.fallback();
      remaining -= 1;
      resolveRequest(req);
      const early = opts.renderNow ? await route.fetch() : null;
      await new Promise((r) => setTimeout(r, ms));
      released = true;
      if (early) await route.fulfill({ response: early });
      else await route.continue();
    },
  );
  return {
    request,
    released: () => released,
    finished: async () => {
      const req = await request;
      const res = await req.response();
      expect(res, 'la risposta trattenuta è arrivata').not.toBeNull();
      // In Chromium response.finished() a volte non si risolve per una richiesta trattenuta con page.route (giri
      // del 2026-12-06): oltre 5 s dalle intestazioni si prosegue. In locale il corpo arriva in meno di un secondo
      // e al router basta la riga 0, che arriva per prima. Che la risposta sia stata elaborata lo controllano le
      // prove stesse (scenario 1: Produzione torna dalla cache senza una nuova richiesta).
      await Promise.race([res!.finished(), new Promise((r) => setTimeout(r, 5_000))]);
    },
  };
}

/** Conta le richieste di navigazione RSC (non prefetch) verso `pathname` da adesso in poi. */
export function countNavigationFetches(page: Page, pathname: string): () => number {
  let n = 0;
  page.on('request', async (req) => {
    if (new URL(req.url()).pathname === pathname && (await kind(req)) === 'navigation') n += 1;
  });
  return () => n;
}

/**
 * Precondizione della corsa: l'URL è già cambiato e la richiesta della pagina è partita ed è ancora trattenuta.
 * Se l'URL cambiasse solo all'arrivo dei dati, la prova non metterebbe due risposte in gara (e passerebbe anche
 * con il reducer originale).
 */
export async function expectHeldRace(hold: Hold) {
  await hold.request;
  expect(hold.released(), 'URL cambiato con la risposta ancora trattenuta (navigazione ottimistica)').toBe(false);
}

/** Pagina mostrata: percorso dell'URL e titolo principale visibile. */
export async function shown(page: Page) {
  const h1 = page.locator('h1').filter({ visible: true }).first();
  return {
    path: new URL(page.url()).pathname,
    h1: ((await h1.count()) ? (await h1.textContent()) ?? '' : '').replace(/\s+/g, ' ').trim(),
  };
}

/** Dopo l'arrivo della risposta trattenuta, il tempo perché il router la applichi (o la metta in cache). */
export const SETTLE_MS = 1_000;
export const HOLD_MS = 2_500;
/** Trattenuta lunga: copre una navigazione e una Server Action completa prima dell'arrivo. */
export const ACTION_HOLD_MS = 10_000;
