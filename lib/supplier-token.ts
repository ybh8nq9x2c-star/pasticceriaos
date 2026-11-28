// =============================================================================
// lib/supplier-token.ts
// JWT HS256 per il portale fornitore — implementato con WebCrypto nativo
// (niente dipendenza `jose`: nessuna shell disponibile per npm install, e
// l'API crypto.subtle copre HS256 in Node 18+ ed Edge runtime).
//
// Il payload include tokenVersion: rigenerare il link dalla scheda fornitore
// incrementa suppliers.portal_token_version e revoca i token precedenti.
// =============================================================================

import 'server-only';

import { ConfigurationError } from '@/lib/errors';
import { PortalTokenError } from '@/lib/portal-token-error';

export interface SupplierTokenPayload {
  supplierId: string;
  organizationId: string;
  tokenVersion: number;
  scope: 'supplier_portal';
  iat: number;
  exp: number;
}

/**
 * Durata del link portale (W6): corta e configurabile. Default 30 giorni
 * (prima: 1 anno). SUPPLIER_PORTAL_TOKEN_TTL_DAYS, limitata a 1..365.
 * Ri-emettere è un tap dalla scheda fornitore (e revoca i link precedenti).
 */
export const DEFAULT_PORTAL_TTL_DAYS = 30;
export function portalTokenTtlSeconds(): number {
  const raw = Number(process.env.SUPPLIER_PORTAL_TOKEN_TTL_DAYS);
  const days = Number.isFinite(raw) && raw >= 1 ? Math.min(Math.floor(raw), 365) : DEFAULT_PORTAL_TTL_DAYS;
  return days * 24 * 60 * 60;
}

/** True se il portale fornitore è configurato su questo ambiente. */
export function isPortalConfigured(): boolean {
  const secret = process.env.SUPPLIER_TOKEN_SECRET;
  return typeof secret === 'string' && secret.length >= 32;
}

function getSecret(): Uint8Array {
  const secret = process.env.SUPPLIER_TOKEN_SECRET;
  if (!secret || secret.length < 32) {
    // Dettaglio tecnico nei log del server; all'utente un messaggio chiaro
    // e non tecnico (in produzione l'istruzione ".env.local" era fuorviante).
    console.error(
      '[supplier-token] SUPPLIER_TOKEN_SECRET mancante o < 32 caratteri. ' +
      'Imposta la variabile d\'ambiente sul deploy (Railway → Variables). Vedi .env.example.',
    );
    throw new ConfigurationError(
      'Il portale fornitore non è configurato su questo ambiente. ' +
      'Contatta chi gestisce il deploy: manca la chiave di firma dei link (SUPPLIER_TOKEN_SECRET).',
    );
  }
  return new TextEncoder().encode(secret);
}

function b64url(data: Uint8Array): string {
  return Buffer.from(data).toString('base64url');
}

function b64urlJson(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

async function hmacKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    getSecret() as unknown as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function generateSupplierToken(
  supplierId: string,
  organizationId: string,
  tokenVersion: number,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: SupplierTokenPayload = {
    supplierId,
    organizationId,
    tokenVersion,
    scope: 'supplier_portal',
    iat: now,
    exp: now + portalTokenTtlSeconds(),
  };
  const header = b64urlJson({ alg: 'HS256', typ: 'JWT' });
  const body = b64urlJson(payload);
  const signingInput = `${header}.${body}`;
  const key = await hmacKey();
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(signingInput) as unknown as BufferSource,
  );
  return `${signingInput}.${b64url(new Uint8Array(sig))}`;
}

export async function verifySupplierToken(token: string): Promise<SupplierTokenPayload> {
  // V7 (UX-25): errori tipizzati, così il portale distingue «scaduto» (firma
  // valida, si può dire chi contattare) da «non valido» e dal disservizio.
  const parts = token.split('.');
  if (parts.length !== 3 || token.length > 4096) throw new PortalTokenError('malformed', 'Token malformato');
  const [header, body, signature] = parts;

  const key = await hmacKey(); // ConfigurationError se manca il segreto ⇒ disservizio
  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      'HMAC',
      key,
      Buffer.from(signature, 'base64url') as unknown as BufferSource,
      new TextEncoder().encode(`${header}.${body}`) as unknown as BufferSource,
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new PortalTokenError('signature', 'Firma token non valida');

  let payload: SupplierTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SupplierTokenPayload;
  } catch {
    throw new PortalTokenError('malformed', 'Token malformato');
  }
  if (payload.scope !== 'supplier_portal') throw new PortalTokenError('scope', 'Scope token non valido');
  if (!payload.supplierId || !payload.organizationId || typeof payload.tokenVersion !== 'number') {
    throw new PortalTokenError('payload', 'Payload token incompleto');
  }
  if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) {
    throw new PortalTokenError('expired', 'Token scaduto', {
      supplierId: payload.supplierId,
      organizationId: payload.organizationId,
      tokenVersion: payload.tokenVersion,
    });
  }
  return payload;
}
