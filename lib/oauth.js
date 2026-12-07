// Shotak — shared OAuth 2.0 helpers (Google + Facebook).
//
// CSRF state: an HMAC-signed (SESSION_SECRET) timestamp + per-request
// random nonce, `exp.nonce.hexSig`, valid for 10 minutes. The provider
// name is part of the HMAC input, so a state minted for Google can
// never be replayed on the Facebook callback (and vice versa). The
// nonce is ALSO stored in a short-lived HttpOnly cookie set when the
// flow starts (SameSite=Lax) and checked on the callback — the state
// alone is not enough, because an attacker can start a flow
// themselves, get a valid state for THEIR account, and trick a
// victim's browser into completing it (login CSRF). The cookie binds
// the callback to the browser that started the flow.
//
// The redirect URI is derived from the request Host and must match the
// allowlist — the same URI is sent to the provider in step 1 and to the
// token endpoint in step 2, so a mismatch fails the exchange there.
// Behind Vercel the TLS is terminated by the edge, so the real
// scheme/host come from the x-forwarded-* headers; locally
// req.protocol / req.get('host') apply.
import crypto from 'node:crypto';

export const STATE_TTL_SEC = 10 * 60; // 10 minutes

// Origins whose /api/auth/<provider>/callback is a registered redirect
// URI at the provider (Google Cloud Console / Facebook App Dashboard).
// Local dev: http://localhost:<any port> (and 127.0.0.1, same machine).
export const ALLOWED_ORIGINS = new Set([
  'https://shotak.codersapp.site',
]);
const LOCALHOST_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function getOrigin(req) {
  const proto = String(
    (req.get && req.get('x-forwarded-proto')) || req.protocol || 'http',
  ).split(',')[0].trim().toLowerCase();
  const host = String(
    (req.get && req.get('x-forwarded-host')) || (req.get && req.get('host')) || req.hostname || '',
  ).split(',')[0].trim().toLowerCase();
  if (!host) return null;
  return `${proto}://${host}`;
}

// Derive the redirect URI for a provider from the request.
// Returns null when the origin is not on the allowlist.
export function getRedirectUri(req, provider) {
  const origin = getOrigin(req);
  if (!origin) return null;
  if (ALLOWED_ORIGINS.has(origin)) return `${origin}/api/auth/${provider}/callback`;
  if (LOCALHOST_RE.test(origin)) return `${origin}/api/auth/${provider}/callback`;
  return null;
}

// ---- CSRF state: `exp.nonce.hexSig`, HMAC-SHA256(secret, "shotak-oauth-state:<provider>:<exp>:<nonce>") ----
// The nonce is random per request (16 bytes hex) — a state value is
// never predictable, and the same nonce is stored in the browser
// cookie at auth-start so the callback can prove the same browser
// started the flow. Old 2-part states (`exp.sig`, no nonce) are
// rejected: they carry no browser binding.
export function createState(secret, provider, nowMs = Date.now()) {
  const exp = Math.floor(nowMs / 1000) + STATE_TTL_SEC;
  const nonce = crypto.randomBytes(16).toString('hex');
  const sig = crypto.createHmac('sha256', secret).update(`shotak-oauth-state:${provider}:${exp}:${nonce}`).digest('hex');
  return `${exp}.${nonce}.${sig}`;
}

// The nonce embedded in a state string, or null when the state is not
// a well-formed 3-part state. Used to compare against the cookie set
// at auth-start.
export function getStateNonce(state) {
  if (!state || typeof state !== 'string') return null;
  const parts = state.split('.');
  if (parts.length !== 3 || !/^[0-9a-f]{32}$/.test(parts[1])) return null;
  return parts[1];
}

export function verifyState(state, secret, provider, nowMs = Date.now()) {
  try {
    if (!state || typeof state !== 'string') return false;
    const [expStr, nonce, sig] = state.split('.');
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || !nonce || !/^[0-9a-f]{32}$/.test(nonce) || !sig || !/^[0-9a-f]{64}$/.test(sig)) return false;
    if (exp < Math.floor(nowMs / 1000)) return false; // expired
    const expected = crypto.createHmac('sha256', secret).update(`shotak-oauth-state:${provider}:${exp}:${nonce}`).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(sig);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ---- browser-binding cookie for the state nonce ----
// One cookie per provider (a user may start Google, then Facebook, and
// the two nonces must not clobber each other). HttpOnly + SameSite=Lax,
// 10 minutes (same as the state TTL). Read with a plain header parse —
// the app has no cookie-parser dependency.
export function oauthStateCookieName(provider) {
  return `shotak_oauth_${provider}`;
}

export function getCookie(req, name) {
  const header = req?.headers?.cookie || (req?.get ? req.get('cookie') : '') || '';
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

// True when the state's nonce matches the browser-binding cookie set
// at auth-start. A missing or mismatched cookie means the callback did
// not come from the browser that started the flow (login CSRF).
export function verifyStateCookie(state, req, provider) {
  const nonce = getStateNonce(state);
  if (!nonce) return false;
  const cookie = getCookie(req, oauthStateCookieName(provider));
  if (!cookie || cookie.length !== nonce.length) return false;
  const a = Buffer.from(cookie);
  const b = Buffer.from(nonce);
  return crypto.timingSafeEqual(a, b);
}
