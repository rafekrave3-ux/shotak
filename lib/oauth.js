// Shotak — shared OAuth 2.0 helpers (Google + Facebook).
//
// CSRF state: an HMAC-signed (SESSION_SECRET) timestamp, `exp.hexSig`,
// valid for 10 minutes. The provider name is part of the HMAC input, so
// a state minted for Google can never be replayed on the Facebook
// callback (and vice versa).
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

// ---- CSRF state: `exp.hexSig`, HMAC-SHA256(secret, "shotak-oauth-state:<provider>:<exp>") ----
export function createState(secret, provider, nowMs = Date.now()) {
  const exp = Math.floor(nowMs / 1000) + STATE_TTL_SEC;
  const sig = crypto.createHmac('sha256', secret).update(`shotak-oauth-state:${provider}:${exp}`).digest('hex');
  return `${exp}.${sig}`;
}

export function verifyState(state, secret, provider, nowMs = Date.now()) {
  try {
    if (!state || typeof state !== 'string') return false;
    const [expStr, sig] = state.split('.');
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || !sig || !/^[0-9a-f]{64}$/.test(sig)) return false;
    if (exp < Math.floor(nowMs / 1000)) return false; // expired
    const expected = crypto.createHmac('sha256', secret).update(`shotak-oauth-state:${provider}:${exp}`).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(sig);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
