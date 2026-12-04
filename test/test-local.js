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
import path from 'node:path';
import os from 'node:os';

const PORT = 3102;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'shotak-test-'));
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
  env: { ...process.env, PORT: String(PORT), DB_DRIVER: 'local', STORAGE_DRIVER: 'local', DATA_DIR: DATA, SESSION_SECRET: 'test-secret' },
  stdio: 'pipe',
});
server.stdout.on('data', (d) => process.stdout.write('[server] ' + d));
server.stderr.on('data', (d) => process.stdout.write('[server:err] ' + d));

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch {}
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
} catch (e) {
  console.error('TEST ERROR', e);
  failures++;
} finally {
  server.kill();
  console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} TEST(S) FAILED`);
  console.log('test data dir:', DATA);
  process.exit(failures === 0 ? 0 : 1);
}
