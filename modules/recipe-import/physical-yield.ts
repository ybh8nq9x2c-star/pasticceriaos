/** Una dichiarazione di resa non è né una quantità di ingrediente né una porzione. */
export function validPieces(value: string): number | null {
  return /^(?:[1-9]\d{0,4}|100000)$/u.test(value) ? Number(value) : null;
}

/** Valore assente se non dichiarato. null se il dato è illeggibile o contraddittorio. */
export function readYieldLine(raw: string, allowTitle = false): { rest: string; piecesPerBatch: number | null } | null {
  const text = raw.trim();
  const title = allowTitle ? /^(.*?)\s*\(([^()]*(?:pezz[oi]|pz)\b[^()]*)\)(\s*\(\d+\s+porzion[ei]\))?$/iu.exec(text) : null;
  const line = (title?.[2] ?? text).trim();
  // «2 pz uova» e «uova 2 pz» appartengono alla distinta.
  const declared = /^(?:resa\b.*\b(?:pezz[oi]|pz)\b|(?:pezz[oi]|pz)\s+per\s+dose\b)/iu.test(line);
  const body = line.replace(/^resa(?:\s+per\s+dose)?\s*[:=]?\s*/iu, '');
  const portions = /\b(\d{1,4}\s+(?:porzion[ei]|person[ae]))\b/iu.exec(body)?.[1];
  const output = (portions ? body.replace(portions, '').replace(/^\s*(?:[,;]|e\b)\s*|\s*(?:[,;]|\be)\s*$/giu, '') : body).trim();
  if (!title && !declared && !/^[-\d.,]+\s*(?:pezz[oi]|pz)(?:\s+per\s+dose)?\.?$/iu.test(output)) return null;
  const match = /^(?:(\d+)\s*(?:pezz[oi]|pz)(?:\s+per\s+dose)?|(?:pezz[oi]|pz)\s+per\s+dose\s*[:=]?\s*(\d+))\.?$/iu.exec(output);
  const rest = title
    ? title[1].trim() + (title[3] ?? '') + (portions ? ` (${portions})` : '')
    : portions ?? '';
  return { rest, piecesPerBatch: match ? validPieces(match[1] ?? match[2]) : null };
}

/** In chat si può chiedere il dato mancante. Una «resa» senza unità non dichiara le porzioni. */
export function declaredPortions(line: string): number | null {
  const match = /(?:^|[\s(:])([1-9]\d{0,3}|10000)\s*(?:porzion[ei]|person[ae])\b/iu.exec(line)
    ?? /^(?:porzion[ei]|person[ae])\s*[:=]\s*([1-9]\d{0,3}|10000)$/iu.exec(line);
  return match ? Number(match[1]) : null;
}
