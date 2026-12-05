// Shotak — real Google OAuth 2.0 (authorization code flow).
//
// /api/auth/google redirects to Google, Google returns a code to
// /api/auth/google/callback, the server exchanges the code for an
// id_token and verifies it against Google's tokeninfo endpoint before
// trusting the email. No Google SDK, no new dependencies — plain
// fetch + crypto. Ported from Coders' lib/google.js, except Shotak
// accepts ANY verified email (Coders is Gmail-only).
//
// Endpoint URLs are overridable via env (GOOGLE_TOKEN_URL /
// GOOGLE_TOKENINFO_URL) so tests can point them at a local stub server;
// production always uses Google's real endpoints by default.
import crypto from 'node:crypto';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL_DEFAULT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_TOKENINFO_URL_DEFAULT = 'https://oauth2.googleapis.com/tokeninfo';
export const GOOGLE_SCOPE = 'openid email profile';

export function getGoogleConfig(env = process.env) {
  const clientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  return { clientId, clientSecret, configured: Boolean(clientId && clientSecret) };
}

export function getTokenUrl(env = process.env) {
  return (env.GOOGLE_TOKEN_URL || GOOGLE_TOKEN_URL_DEFAULT).trim();
}

export function getTokeninfoUrl(env = process.env) {
  return (env.GOOGLE_TOKENINFO_URL || GOOGLE_TOKENINFO_URL_DEFAULT).trim();
}

// ---- step 1: authorization URL ----
export function buildAuthUrl({ clientId, redirectUri, state }) {
  const u = new URL(GOOGLE_AUTH_URL);
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', GOOGLE_SCOPE);
  u.searchParams.set('access_type', 'online'); // no refresh token needed
  u.searchParams.set('state', state);
  return u.toString();
}

// ---- step 2: exchange the code for tokens ----
export async function exchangeCodeForTokens({ code, clientId, clientSecret, redirectUri, fetchImpl, env = process.env }) {
  const doFetch = fetchImpl || fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
  });
  const res = await doFetch(getTokenUrl(env), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || !data || typeof data.id_token !== 'string' || !data.id_token) {
    throw new Error('google token exchange failed');
  }
  return data;
}

// ---- step 2b: verify the id_token via Google's tokeninfo endpoint ----
// Checks aud (must be OUR client id — otherwise the token was minted for
// another app), iss (must be Google), exp (must be in the future) and
// email_verified (must be "true"). Unlike Coders, Shotak accepts any
// verified email address, not just Gmail. Returns { email, name }.
export async function verifyIdToken({ idToken, clientId, fetchImpl, env = process.env, nowSec = Math.floor(Date.now() / 1000) }) {
  const doFetch = fetchImpl || fetch;
  const url = `${getTokeninfoUrl(env)}?id_token=${encodeURIComponent(idToken)}`;
  const res = await doFetch(url, { method: 'GET' });
  let info = null;
  try { info = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || !info || typeof info !== 'object') {
    throw new Error('google token verification failed');
  }
  if (info.aud !== clientId) throw new Error('google token audience mismatch');
  if (info.iss !== 'https://accounts.google.com' && info.iss !== 'accounts.google.com') {
    throw new Error('google token issuer mismatch');
  }
  if (typeof info.exp !== 'number' && typeof info.exp !== 'string') throw new Error('google token has no expiry');
  if (Number(info.exp) <= nowSec) throw new Error('google token expired');
  if (String(info.email_verified).toLowerCase() !== 'true') throw new Error('google email not verified');
  const email = String(info.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('google token has no valid email');
  return { email, name: typeof info.name === 'string' && info.name.trim() ? info.name.trim() : '' };
}

// ---- full identity resolution for the callback: exchange + verify ----
export async function resolveIdentity({ code, config, redirectUri, fetchImpl, env = process.env }) {
  const tokens = await exchangeCodeForTokens({
    code, clientId: config.clientId, clientSecret: config.clientSecret, redirectUri, fetchImpl, env,
  });
  return verifyIdToken({ idToken: tokens.id_token, clientId: config.clientId, fetchImpl, env });
}
