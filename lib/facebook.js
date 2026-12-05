// Shotak — real Facebook Login (OAuth 2.0 authorization code flow).
//
// /api/auth/facebook redirects to Facebook, Facebook returns a code to
// /api/auth/facebook/callback, the server exchanges the code for a user
// access token, verifies the token via /debug_token (it must belong to
// OUR app and be valid), then fetches the profile from /me. The email
// is the account key, so it is REQUIRED — Facebook accounts without a
// confirmed email (or without the email permission) cannot sign in.
// No Facebook SDK, no new dependencies — plain fetch.
//
// Endpoint URLs are overridable via env (FACEBOOK_TOKEN_URL /
// FACEBOOK_DEBUG_TOKEN_URL / FACEBOOK_ME_URL) so tests can point them
// at a local stub server; production always uses graph.facebook.com
// v18.0 by default.

export const FACEBOOK_AUTH_URL = 'https://www.facebook.com/v18.0/dialog/oauth';
export const FACEBOOK_TOKEN_URL_DEFAULT = 'https://graph.facebook.com/v18.0/oauth/access_token';
export const FACEBOOK_DEBUG_TOKEN_URL_DEFAULT = 'https://graph.facebook.com/debug_token';
export const FACEBOOK_ME_URL_DEFAULT = 'https://graph.facebook.com/v18.0/me';
export const FACEBOOK_SCOPE = 'email';

export function getFacebookConfig(env = process.env) {
  const appId = (env.FACEBOOK_APP_ID || '').trim();
  const appSecret = (env.FACEBOOK_APP_SECRET || '').trim();
  return { appId, appSecret, configured: Boolean(appId && appSecret) };
}

export function getTokenUrl(env = process.env) {
  return (env.FACEBOOK_TOKEN_URL || FACEBOOK_TOKEN_URL_DEFAULT).trim();
}

export function getDebugTokenUrl(env = process.env) {
  return (env.FACEBOOK_DEBUG_TOKEN_URL || FACEBOOK_DEBUG_TOKEN_URL_DEFAULT).trim();
}

export function getMeUrl(env = process.env) {
  return (env.FACEBOOK_ME_URL || FACEBOOK_ME_URL_DEFAULT).trim();
}

// ---- step 1: authorization URL ----
export function buildAuthUrl({ appId, redirectUri, state }) {
  const u = new URL(FACEBOOK_AUTH_URL);
  u.searchParams.set('client_id', appId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', FACEBOOK_SCOPE);
  u.searchParams.set('state', state);
  return u.toString();
}

// ---- step 2: exchange the code for a user access token ----
export async function exchangeCodeForTokens({ code, appId, appSecret, redirectUri, fetchImpl, env = process.env }) {
  const doFetch = fetchImpl || fetch;
  const u = new URL(getTokenUrl(env));
  u.searchParams.set('client_id', appId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('client_secret', appSecret);
  u.searchParams.set('code', code);
  const res = await doFetch(u.toString(), { method: 'GET' });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || !data || typeof data.access_token !== 'string' || !data.access_token) {
    throw new Error('facebook token exchange failed');
  }
  return data;
}

// ---- step 2b: verify the token belongs to OUR app and is valid ----
// debug_token is called with the app access token (appId|appSecret).
// Checks data.is_valid and data.app_id. Returns the debug_token payload.
export async function verifyAccessToken({ accessToken, appId, appSecret, fetchImpl, env = process.env }) {
  const doFetch = fetchImpl || fetch;
  const u = new URL(getDebugTokenUrl(env));
  u.searchParams.set('input_token', accessToken);
  u.searchParams.set('access_token', `${appId}|${appSecret}`);
  const res = await doFetch(u.toString(), { method: 'GET' });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || !data || typeof data.data !== 'object' || data.data === null) {
    throw new Error('facebook token verification failed');
  }
  if (data.data.is_valid !== true) throw new Error('facebook token is not valid');
  if (String(data.data.app_id) !== String(appId)) throw new Error('facebook token app mismatch');
  return data.data;
}

// ---- step 2c: fetch the profile — email is REQUIRED (it is the key) ----
export async function getProfile({ accessToken, fetchImpl, env = process.env }) {
  const doFetch = fetchImpl || fetch;
  const u = new URL(getMeUrl(env));
  u.searchParams.set('fields', 'id,name,email');
  u.searchParams.set('access_token', accessToken);
  const res = await doFetch(u.toString(), { method: 'GET' });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || !data || typeof data !== 'object') {
    throw new Error('facebook profile fetch failed');
  }
  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  if (!email) throw new Error('facebook account has no email');
  return { email, name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : '' };
}

// ---- full identity resolution for the callback: exchange + verify + profile ----
export async function resolveIdentity({ code, config, redirectUri, fetchImpl, env = process.env }) {
  const tokens = await exchangeCodeForTokens({
    code, appId: config.appId, appSecret: config.appSecret, redirectUri, fetchImpl, env,
  });
  await verifyAccessToken({
    accessToken: tokens.access_token, appId: config.appId, appSecret: config.appSecret, fetchImpl, env,
  });
  return getProfile({ accessToken: tokens.access_token, fetchImpl, env });
}
