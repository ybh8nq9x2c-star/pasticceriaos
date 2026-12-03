// Rimando a una pagina del sito dentro una risposta dell'agente. L'indirizzo è
// quello pubblico configurato (NEXT_PUBLIC_APP_URL): se non c'è, chi risponde
// indica il percorso a parole («Magazzino › Documenti»), mai un indirizzo inventato.
export function siteLink(path: string): string | null {
  const base = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
  if (!base || !/^https?:\/\//u.test(base)) return null;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}
