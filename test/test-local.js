// Local API test for Shotak (no browser needed).
// Spawns the server on a temp port with local JSON db + local-disk storage,
// then checks: signup validation + duplicate 409, signin 401/200, me + logo
// upload/fetch, gallery create/list/detail/delete + cross-owner 403, photo
// upload + owner preview + delete, public meta (no file list), unlock
// wrong/correct, file download with/without token, ZIP (PK magic),
// expired gallery 410. Exits non-zero on any failure.
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { createState, verifyState, getRedirectUri } from '../lib/oauth.js';
import {
  buildAuthUrl as buildGoogleAuthUrl,
  verifyIdToken as verifyGoogleIdToken,
} from '../lib/google.js';
import {
  buildAuthUrl as buildFacebookAuthUrl,
  resolveIdentity as resolveFacebookIdentity,
} from '../lib/facebook.js';

const PORT = 3102;
const BASE = `http://127.0.0.1:${PORT}`;
const STUB_PORT = 3103;
const PORT2 = 3104; // second server: OAuth NOT configured
const BASE2 = `http://127.0.0.1:${PORT2}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'shotak-test-'));
const DATA2 = fs.mkdtempSync(path.join(os.tmpdir(), 'shotak-test-nocfg-'));
// Tiny valid 1x1 red JPEG (base64) reused with different names/sizes.
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==', 'base64');
const jpeg = (n) => Buffer.concat(Array.from({ length: n }, () => JPEG));

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}

const server = spawn('node', ['server.js'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: {
    ...process.env, PORT: String(PORT), DB_DRIVER: 'local', STORAGE_DRIVER: 'local',
    DATA_DIR: DATA, SESSION_SECRET: 'test-secret',
    // OAuth stub endpoints (local fake Google / Facebook).
    GOOGLE_CLIENT_ID: 'test-google-client-id',
    GOOGLE_CLIENT_SECRET: 'test-google-secret',
    GOOGLE_TOKEN_URL: `http://127.0.0.1:${STUB_PORT}/google/token`,
    GOOGLE_TOKENINFO_URL: `http://127.0.0.1:${STUB_PORT}/google/tokeninfo`,
    FACEBOOK_APP_ID: 'test-fb-app-id',
    FACEBOOK_APP_SECRET: 'test-fb-secret',
    FACEBOOK_TOKEN_URL: `http://127.0.0.1:${STUB_PORT}/facebook/oauth/access_token`,
    FACEBOOK_DEBUG_TOKEN_URL: `http://127.0.0.1:${STUB_PORT}/facebook/debug_token`,
    FACEBOOK_ME_URL: `http://127.0.0.1:${STUB_PORT}/facebook/me`,
  },
  stdio: 'pipe',
});
server.stdout.on('data', (d) => process.stdout.write('[server] ' + d));
server.stderr.on('data', (d) => process.stdout.write('[server:err] ' + d));

// Second server with NO OAuth env vars — providers must report false.
const server2 = spawn('node', ['server.js'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT2), DB_DRIVER: 'local', STORAGE_DRIVER: 'local', DATA_DIR: DATA2, SESSION_SECRET: 'test-secret' },
  stdio: 'pipe',
});
server2.stdout.on('data', (d) => process.stdout.write('[server2] ' + d));
server2.stderr.on('data', (d) => process.stdout.write('[server2:err] ' + d));

// Fake Google / Facebook endpoints for the OAuth tests. The emails are
// mutable so tests can switch the stub identity (incl. a Facebook
// account with no email).
const stub = {
  googleEmail: 'oauth-google@example.com', googleName: 'مصور جوجل',
  facebookEmail: 'oauth-fb@example.com', facebookName: 'مصور فيسبوك',
};
const stubServer = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const send = (obj, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (u.pathname === '/google/token') {
    return send({ id_token: 'stub-google-id-token', access_token: 'stub-google-access', token_type: 'Bearer', expires_in: 3600 });
  }
  if (u.pathname === '/google/tokeninfo') {
    return send({ aud: 'test-google-client-id', iss: 'https://accounts.google.com', exp: Math.floor(Date.now() / 1000) + 3600, email_verified: 'true', email: stub.googleEmail, name: stub.googleName });
  }
  if (u.pathname === '/facebook/oauth/access_token') {
    return send({ access_token: 'stub-fb-access', token_type: 'bearer', expires_in: 3600 });
  }
  if (u.pathname === '/facebook/debug_token') {
    return send({ data: { app_id: 'test-fb-app-id', type: 'USER', is_valid: true, user_id: 'fb123', expires_at: Math.floor(Date.now() / 1000) + 3600 } });
  }
  if (u.pathname === '/facebook/me') {
    const body = { id: 'fb123', name: stub.facebookName };
    if (stub.facebookEmail) body.email = stub.facebookEmail;
    return send(body);
  }
  return send({ error: 'not found' }, 404);
});
await new Promise((resolve) => stubServer.listen(STUB_PORT, '127.0.0.1', resolve));

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch {}
    await sleep(200);
  }
  return false;
}

async function waitHealth2() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${BASE2}/api/health`); if (r.ok) return true; } catch {}
    await sleep(200);
  }
  return false;
}

async function json(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function signup(email, password, name) {
  const r = await json('POST', '/api/auth/signup', { email, password, name });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

try {
  check('server starts', await waitHealth());

  // --- signup validation ---
  let r = await json('POST', '/api/auth/signup', { email: 'not-an-email', password: 'longenough1', name: 'A' });
  check('bad email rejected (400)', r.status === 400);
  r = await json('POST', '/api/auth/signup', { email: 'a@b.co', password: 'short', name: 'A' });
  check('short password rejected (400)', r.status === 400);
  r = await json('POST', '/api/auth/signup', { email: 'a@b.co', password: 'longenough1', name: '' });
  check('empty name rejected (400)', r.status === 400);

  // --- signup + duplicate ---
  const s1 = await signup('photo1@example.com', 'secret123', 'المصور الأول');
  check('signup (201)', s1.status === 201 && !!s1.body.token, `id=${s1.body.photographer?.id}`);
  const token1 = s1.body.token;
  const dup = await signup('photo1@example.com', 'secret123', 'مكرر');
  check('duplicate email rejected (409)', dup.status === 409);
  const s2 = await signup('photo2@example.com', 'secret123', 'المصور التاني');
  check('second photographer signs up (201)', s2.status === 201);
  const token2 = s2.body.token;

  // --- signin ---
  r = await json('POST', '/api/auth/signin', { email: 'photo1@example.com', password: 'wrongpass' });
  check('wrong password rejected (401)', r.status === 401);
  r = await json('POST', '/api/auth/signin', { email: 'photo1@example.com', password: 'secret123' });
  check('correct password signs in (200)', r.status === 200 && !!(await r.json()).token);

  // --- me + logo ---
  r = await json('GET', '/api/me');
  check('me without token rejected (401)', r.status === 401);
  r = await json('GET', '/api/me', undefined, token1);
  const meBody = await r.json();
  check('me returns photographer + null logo_url', r.status === 200 && meBody.photographer.name === 'المصور الأول' && meBody.photographer.logo_url === null);
  const meId = meBody.photographer.id;
  r = await fetch(`${BASE}/api/logo/${meId}`);
  check('logo for photographer without logo (404)', r.status === 404);
  const logoFd = new FormData();
  logoFd.append('logo', new Blob([jpeg(2)], { type: 'image/jpeg' }), 'logo.jpg');
  r = await fetch(`${BASE}/api/me/logo`, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token1 }, body: logoFd });
  const logoBody = await r.json();
  check('logo upload (200 + logo_url)', r.status === 200 && typeof logoBody.logo_url === 'string' && logoBody.logo_url.startsWith('/api/logo/'), logoBody.logo_url || '');
  r = await fetch(`${BASE}${logoBody.logo_url}`);
  check('logo serves bytes (200, image/jpeg)', r.status === 200 && (r.headers.get('content-type') || '').includes('image/jpeg'));
  r = await json('GET', '/api/me', undefined, token1);
  check('me now carries logo_url', (await r.json()).photographer.logo_url !== null);

  // --- gallery create validation ---
  r = await json('POST', '/api/galleries', { title: '', password: 'abcd', expiresInDays: 30 }, token1);
  check('empty title rejected (400)', r.status === 400);
  r = await json('POST', '/api/galleries', { title: 'فرح', password: 'abc', expiresInDays: 30 }, token1);
  check('short gallery password rejected (400)', r.status === 400);

  // --- gallery create/list/detail ---
  r = await json('POST', '/api/galleries', { title: 'فرح أحمد وسارة', password: 'client99', expiresInDays: 30 }, token1);
  const gallery = await r.json();
  check('gallery created (201 + code + link)', r.status === 201 && /^[A-Za-z0-9]{8}$/.test(gallery.code) && gallery.link.includes('/#/g/' + gallery.code), `code=${gallery.code}`);
  const gid = gallery.id;
  const code = gallery.code;
  r = await json('GET', '/api/galleries', undefined, token1);
  const list = await r.json();
  check('list shows the gallery with file_count 0', list.galleries.length === 1 && list.galleries[0].file_count === 0);
  r = await json('GET', `/api/galleries/${gid}`, undefined, token2);
  check('cross-owner gallery read rejected (403)', r.status === 403);
  r = await json('GET', `/api/galleries/${gid}`, undefined, token1);
  const detail = await r.json();
  check('owner gallery detail (200, no files yet)', r.status === 200 && detail.files.length === 0);

  // --- photo upload (3 files) ---
  const upFd = new FormData();
  upFd.append('photos', new Blob([jpeg(3)], { type: 'image/jpeg' }), 'photo-a.jpg');
  upFd.append('photos', new Blob([jpeg(4)], { type: 'image/jpeg' }), 'photo-b.jpg');
  upFd.append('photos', new Blob([jpeg(2)], { type: 'image/jpeg' }), 'photo-c.jpg');
  r = await fetch(`${BASE}/api/galleries/${gid}/photos`, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token1 }, body: upFd });
  const upBody = await r.json();
  check('upload 3 photos (201)', r.status === 201 && upBody.files.length === 3, `got ${upBody.files?.length}`);
  const fileIds = upBody.files.map((f) => f.id);
  // non-image rejected
  const badFd = new FormData();
  badFd.append('photos', new Blob(['hello'], { type: 'text/plain' }), 'notes.txt');
  r = await fetch(`${BASE}/api/galleries/${gid}/photos`, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token1 }, body: badFd });
  check('non-image upload rejected (415)', r.status === 415);
  // cross-owner upload rejected
  r = await fetch(`${BASE}/api/galleries/${gid}/photos`, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token2 }, body: upFd });
  check('cross-owner upload rejected (403)', r.status === 403);
  // owner preview + list count
  r = await fetch(`${BASE}/api/galleries/${gid}/file/${fileIds[0]}`, { headers: { 'Authorization': 'Bearer ' + token1 } });
  check('owner photo preview (200)', r.status === 200, `bytes=${(await r.arrayBuffer()).byteLength}`);
  r = await json('GET', `/api/galleries/${gid}`, undefined, token1);
  check('detail now lists 3 files', (await r.json()).files.length === 3);

  // --- public meta hides the file list ---
  r = await fetch(`${BASE}/api/g/${code}`);
  const meta = await r.json();
  check('public meta (200, no files field, fileCount 3, logo_url)', r.status === 200 && !('files' in meta) && meta.fileCount === 3 && typeof meta.logo_url === 'string' && meta.photographer_name === 'المصور الأول', `fileCount=${meta.fileCount}`);
  r = await fetch(`${BASE}/api/g/NOPE1234`);
  check('unknown gallery code (404)', r.status === 404);

  // --- unlock ---
  r = await json('POST', `/api/g/${code}/unlock`, { password: 'wrong' });
  check('wrong gallery password (401)', r.status === 401);
  r = await json('POST', `/api/g/${code}/unlock`, { password: 'client99' });
  const unlocked = await r.json();
  check('correct password unlocks (200, token + 3 files with urls)', r.status === 200 && unlocked.files.length === 3 && unlocked.files.every((f) => f.url.includes('/file/')), `files=${unlocked.files?.length}`);
  const gToken = unlocked.token;

  // --- file download ---
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[0]}?token=${encodeURIComponent(gToken)}`);
  check('file download with token (200, attachment)', r.status === 200 && (r.headers.get('content-disposition') || '').startsWith('attachment'));
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[0]}`);
  check('file without token rejected (401)', r.status === 401);
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[0]}?token=${encodeURIComponent('bad.token.here')}`);
  check('file with bad token rejected (401)', r.status === 401);

  // --- ZIP ---
  r = await fetch(`${BASE}/api/g/${code}/zip?token=${encodeURIComponent(gToken)}`);
  const zipBuf = Buffer.from(await r.arrayBuffer());
  check('ZIP download (200, PK magic, 3 files)', r.status === 200 && zipBuf.subarray(0, 2).toString() === 'PK' && r.headers.get('x-file-count') === '3', `bytes=${zipBuf.length}`);
  r = await fetch(`${BASE}/api/g/${code}/zip`);
  check('ZIP without token rejected (401)', r.status === 401);

  // --- delete one photo ---
  r = await json('DELETE', `/api/galleries/${gid}/photos/${fileIds[2]}`, undefined, token1);
  check('delete photo (200)', r.status === 200);
  r = await json('GET', `/api/galleries/${gid}`, undefined, token1);
  check('detail now lists 2 files', (await r.json()).files.length === 2);

  // --- cross-owner gallery delete rejected, owner delete works ---
  r = await json('DELETE', `/api/galleries/${gid}`, undefined, token2);
  check('cross-owner gallery delete rejected (403)', r.status === 403);
  r = await json('DELETE', `/api/galleries/${gid}`, undefined, token1);
  check('owner deletes gallery (200)', r.status === 200);
  r = await fetch(`${BASE}/api/g/${code}`);
  check('deleted gallery is gone (404)', r.status === 404);

  // --- expiry (410) ---
  r = await json('POST', '/api/galleries', { title: 'ينتهي بسرعة', password: 'abcd', expiresInHours: 0.001 }, token1);
  const short = await r.json();
  check('short-lived gallery created (201)', r.status === 201, `code=${short.code}`);
  await sleep(4500);
  r = await fetch(`${BASE}/api/g/${short.code}`);
  check('expired gallery meta (410)', r.status === 410, `got ${r.status}`);
  r = await json('POST', `/api/g/${short.code}/unlock`, { password: 'abcd' });
  check('expired gallery unlock (410)', r.status === 410, `got ${r.status}`);

  // --- static pages ---
  r = await fetch(`${BASE}/`);
  check('landing page serves (200)', r.status === 200);
  r = await fetch(`${BASE}/about`);
  check('about page serves (200)', r.status === 200);

  // --- social sign-in: unit checks (lib/oauth, lib/google, lib/facebook) ---
  const st = createState('test-secret', 'google');
  check('oauth state verifies for its provider', verifyState(st, 'test-secret', 'google'));
  check('oauth state rejected for another provider', !verifyState(st, 'test-secret', 'facebook'));
  check('oauth state rejected with wrong secret', !verifyState(st, 'wrong-secret', 'google'));
  check('oauth state rejected when garbage', !verifyState('nonsense', 'test-secret', 'google'));
  check('expired oauth state rejected', !verifyState(createState('test-secret', 'google', Date.now() - 11 * 60 * 1000), 'test-secret', 'google'));

  const fakeReq = (headers, protocol = 'http', hostname = '') => ({
    get: (h) => headers[h.toLowerCase()] || undefined, protocol, hostname,
  });
  check('redirect URI for shotak origin', getRedirectUri(fakeReq({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'shotak.codersapp.site' }), 'google') === 'https://shotak.codersapp.site/api/auth/google/callback');
  check('redirect URI rejected for evil origin', getRedirectUri(fakeReq({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example.com' }), 'google') === null);
  check('redirect URI allowed for localhost', getRedirectUri(fakeReq({}, 'http', 'localhost:3000'), 'facebook') === 'http://localhost:3000/api/auth/facebook/callback');

  const gUrl = buildGoogleAuthUrl({ clientId: 'cid', redirectUri: 'https://shotak.codersapp.site/api/auth/google/callback', state: 's1' });
  const gu = new URL(gUrl);
  check('google auth url has the right params', gu.hostname === 'accounts.google.com' && gu.searchParams.get('client_id') === 'cid' && gu.searchParams.get('response_type') === 'code' && (gu.searchParams.get('scope') || '').includes('email') && gu.searchParams.get('state') === 's1' && gu.searchParams.get('redirect_uri') === 'https://shotak.codersapp.site/api/auth/google/callback');
  const fUrl = buildFacebookAuthUrl({ appId: 'fbid', redirectUri: 'https://shotak.codersapp.site/api/auth/facebook/callback', state: 's2' });
  const fu = new URL(fUrl);
  check('facebook auth url has the right params', fu.hostname === 'www.facebook.com' && fu.searchParams.get('client_id') === 'fbid' && fu.searchParams.get('scope') === 'email' && fu.searchParams.get('state') === 's2');

  const fakeGoogleFetch = async () => ({ ok: true, json: async () => ({ aud: 'cid', iss: 'https://accounts.google.com', exp: Math.floor(Date.now() / 1000) + 600, email_verified: 'true', email: 'SomeOne@Example.com', name: 'Test' }) });
  const gId = await verifyGoogleIdToken({ idToken: 'x', clientId: 'cid', fetchImpl: fakeGoogleFetch });
  check('google id_token verified, any verified email accepted', gId.email === 'someone@example.com' && gId.name === 'Test');
  let threw = false;
  try {
    await verifyGoogleIdToken({ idToken: 'x', clientId: 'cid', fetchImpl: async () => ({ ok: true, json: async () => ({ aud: 'other-app', iss: 'https://accounts.google.com', exp: Math.floor(Date.now() / 1000) + 600, email_verified: 'true', email: 'a@b.co' }) }) });
  } catch { threw = true; }
  check('google id_token with wrong audience rejected', threw);
  threw = false;
  try {
    await verifyGoogleIdToken({ idToken: 'x', clientId: 'cid', fetchImpl: async () => ({ ok: true, json: async () => ({ aud: 'cid', iss: 'https://accounts.google.com', exp: Math.floor(Date.now() / 1000) + 600, email_verified: 'false', email: 'a@b.co' }) }) });
  } catch { threw = true; }
  check('google id_token with unverified email rejected', threw);

  const fbFetch = async (url) => {
    if (url.includes('/oauth/access_token')) return { ok: true, json: async () => ({ access_token: 'tok' }) };
    if (url.includes('/debug_token')) return { ok: true, json: async () => ({ data: { app_id: 'fbid', is_valid: true } }) };
    if (url.includes('/me')) return { ok: true, json: async () => ({ id: '1', name: 'FB User', email: 'fb@example.com' }) };
    throw new Error('unexpected url ' + url);
  };
  const fbId = await resolveFacebookIdentity({ code: 'c', config: { appId: 'fbid', appSecret: 'fbsec' }, redirectUri: 'https://shotak.codersapp.site/api/auth/facebook/callback', fetchImpl: fbFetch });
  check('facebook resolveIdentity returns email+name', fbId.email === 'fb@example.com' && fbId.name === 'FB User');
  const fbNoEmailFetch = async (url) => {
    if (url.includes('/oauth/access_token')) return { ok: true, json: async () => ({ access_token: 'tok' }) };
    if (url.includes('/debug_token')) return { ok: true, json: async () => ({ data: { app_id: 'fbid', is_valid: true } }) };
    if (url.includes('/me')) return { ok: true, json: async () => ({ id: '1', name: 'No Email' }) };
    throw new Error('unexpected url ' + url);
  };
  let fbThrew = false;
  try {
    await resolveFacebookIdentity({ code: 'c', config: { appId: 'fbid', appSecret: 'fbsec' }, redirectUri: 'https://shotak.codersapp.site/api/auth/facebook/callback', fetchImpl: fbNoEmailFetch });
  } catch (e) { fbThrew = /email/.test(e.message); }
  check('facebook without email throws a clear error', fbThrew);

  // --- social sign-in: HTTP flow against the stub endpoints ---
  check('second server starts', await waitHealth2());
  r = await fetch(`${BASE}/api/auth/providers`);
  const providers = await r.json();
  check('providers endpoint reflects configured env', r.status === 200 && providers.google === true && providers.facebook === true, JSON.stringify(providers));
  r = await fetch(`${BASE2}/api/auth/providers`);
  const providers2 = await r.json();
  check('providers endpoint reports false when unconfigured', r.status === 200 && providers2.google === false && providers2.facebook === false, JSON.stringify(providers2));
  r = await fetch(`${BASE2}/api/auth/google`, { redirect: 'manual' });
  check('google start returns 503 when unconfigured', r.status === 503);
  r = await fetch(`${BASE2}/api/auth/facebook`, { redirect: 'manual' });
  check('facebook start returns 503 when unconfigured', r.status === 503);
  r = await fetch(`${BASE}/api/auth/apple`, { redirect: 'manual' });
  check('unknown provider returns 404', r.status === 404);

  const readPhotographers = () => JSON.parse(fs.readFileSync(path.join(DATA, 'photographers.json'), 'utf8'));

  // Google: start -> callback (new photographer)
  r = await fetch(`${BASE}/api/auth/google`, { redirect: 'manual' });
  const gLoc = r.headers.get('location') || '';
  check('google start redirects to google with state', r.status === 302 && gLoc.startsWith('https://accounts.google.com/o/oauth2/v2/auth') && gLoc.includes('client_id=test-google-client-id'));
  const gState = new URL(gLoc).searchParams.get('state');
  r = await fetch(`${BASE}/api/auth/google/callback?code=testcode&state=${encodeURIComponent(gState)}`, { redirect: 'manual' });
  const gCbLoc = r.headers.get('location') || '';
  check('google callback redirects to #/auth= token', r.status === 302 && gCbLoc.startsWith('/#/auth='));
  const gOAuthToken = decodeURIComponent(gCbLoc.slice('/#/auth='.length));
  r = await json('GET', '/api/me', undefined, gOAuthToken);
  const gMe = await r.json();
  check('google callback signs in the new photographer', r.status === 200 && gMe.photographer.email === 'oauth-google@example.com' && gMe.photographer.name === 'مصور جوجل');
  const gRow = readPhotographers().find((p) => p.email === 'oauth-google@example.com');
  check('oauth photographer stored with null password_hash + auth_provider google', !!gRow && gRow.password_hash === null && gRow.auth_provider === 'google');
  // Google again, same email — no duplicate
  r = await fetch(`${BASE}/api/auth/google`, { redirect: 'manual' });
  const gState2 = new URL(r.headers.get('location')).searchParams.get('state');
  r = await fetch(`${BASE}/api/auth/google/callback?code=testcode2&state=${encodeURIComponent(gState2)}`, { redirect: 'manual' });
  check('google callback for existing email redirects to #/auth=', r.status === 302 && (r.headers.get('location') || '').startsWith('/#/auth='));
  check('existing-email oauth sign-in creates no duplicate', readPhotographers().filter((p) => p.email === 'oauth-google@example.com').length === 1);
  // Password sign-in of an OAuth-only account fails
  r = await json('POST', '/api/auth/signin', { email: 'oauth-google@example.com', password: 'whatever123' });
  check('password sign-in of oauth-only account rejected (401)', r.status === 401);
  // Bad state
  r = await fetch(`${BASE}/api/auth/google/callback?code=x&state=garbage`, { redirect: 'manual' });
  check('google callback with bad state redirects to auth-error', r.status === 302 && (r.headers.get('location') || '').includes('auth-error=bad-state'));

  // Facebook: start -> callback (new photographer)
  r = await fetch(`${BASE}/api/auth/facebook`, { redirect: 'manual' });
  const fLoc = r.headers.get('location') || '';
  check('facebook start redirects to facebook dialog with state', r.status === 302 && fLoc.startsWith('https://www.facebook.com/v18.0/dialog/oauth') && fLoc.includes('client_id=test-fb-app-id'));
  const fState = new URL(fLoc).searchParams.get('state');
  r = await fetch(`${BASE}/api/auth/facebook/callback?code=fbcode&state=${encodeURIComponent(fState)}`, { redirect: 'manual' });
  const fCbLoc = r.headers.get('location') || '';
  check('facebook callback redirects to #/auth= token', r.status === 302 && fCbLoc.startsWith('/#/auth='));
  const fOAuthToken = decodeURIComponent(fCbLoc.slice('/#/auth='.length));
  r = await json('GET', '/api/me', undefined, fOAuthToken);
  const fMe = await r.json();
  check('facebook callback signs in the new photographer', r.status === 200 && fMe.photographer.email === 'oauth-fb@example.com' && fMe.photographer.name === 'مصور فيسبوك');
  const fRow = readPhotographers().find((p) => p.email === 'oauth-fb@example.com');
  check('facebook photographer stored with null password_hash + auth_provider facebook', !!fRow && fRow.password_hash === null && fRow.auth_provider === 'facebook');
  // Facebook account with no email
  stub.facebookEmail = null;
  r = await fetch(`${BASE}/api/auth/facebook`, { redirect: 'manual' });
  const fState3 = new URL(r.headers.get('location')).searchParams.get('state');
  r = await fetch(`${BASE}/api/auth/facebook/callback?code=fbcode2&state=${encodeURIComponent(fState3)}`, { redirect: 'manual' });
  check('facebook callback without email redirects to auth-error=no-email', r.status === 302 && (r.headers.get('location') || '').includes('auth-error=no-email'));
  stub.facebookEmail = 'oauth-fb@example.com';
} catch (e) {
  console.error('TEST ERROR', e);
  failures++;
} finally {
  server.kill();
  server2.kill();
  stubServer.close();
  console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} TEST(S) FAILED`);
  console.log('test data dir:', DATA);
  process.exit(failures === 0 ? 0 : 1);
}
