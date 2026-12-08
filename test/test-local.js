// Local API test for Shotak (no browser needed).
// Spawns the server on a temp port with local JSON db + local-disk storage,
// then checks: signup validation + duplicate 409, signin 401/200, me + logo
// upload/fetch, gallery create/list/detail/delete + cross-owner 403, photo
// upload + owner preview + delete, public meta (no file list), unlock
// wrong/correct, file download with/without token, ZIP (PK magic),
// expired gallery 410. Exits non-zero on any failure.
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import vm from 'node:vm';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { createState, verifyState, getRedirectUri } from '../lib/oauth.js';
import {
  buildAuthUrl as buildGoogleAuthUrl,
  verifyIdToken as verifyGoogleIdToken,
} from '../lib/google.js';
import {
  buildAuthUrl as buildFacebookAuthUrl,
  resolveIdentity as resolveFacebookIdentity,
} from '../lib/facebook.js';
import { computeBucketUsage } from '../app.js';

const PORT = 3102;
const BASE = `http://127.0.0.1:${PORT}`;
const STUB_PORT = 3103;
const PORT2 = 3104; // second server: OAuth NOT configured
const BASE2 = `http://127.0.0.1:${PORT2}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'shotak-test-'));
const DATA2 = fs.mkdtempSync(path.join(os.tmpdir(), 'shotak-test-nocfg-'));
// Real on-disk prefix for a gallery in the local driver: files live at
// DATA/shotak/shotak/galleries/<id>/... (the key itself starts with
// "shotak/"). Earlier checks used DATA/shotak/galleries/<id> — a path
// that never exists — so they passed vacuously; use these helpers.
const storeDir = (gid) => path.join(DATA, 'shotak', 'shotak', 'galleries', String(gid));
const storeFiles = (gid) => { try { return fs.readdirSync(storeDir(gid)).filter((f) => { try { return fs.statSync(path.join(storeDir(gid), f)).isFile(); } catch { return false; } }); } catch { return []; } };
// (Files only: the web-size cache (web/) and thumbnails (thumbs/) live as
// subdirectories under the gallery dir and must not count as photos.)
// Test hook marker (local driver only): while this file exists in the
// storage root, cloud deletes pretend to fail — content "throw" makes
// them throw, anything else makes them silently do nothing. See
// lib/storage.js.
const FAIL_MARKER = path.join(DATA, 'shotak', '.fail-cloud-delete');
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
    DATA_DIR: DATA, SESSION_SECRET: 'test-secret', CRON_SECRET: 'test-cron-secret',
    RATE_LIMIT_MAX: '1000', ADMIN_EMAIL: 'admin@example.com',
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
  env: { ...process.env, PORT: String(PORT2), DB_DRIVER: 'local', STORAGE_DRIVER: 'local', DATA_DIR: DATA2, SESSION_SECRET: 'test-secret', RATE_LIMIT_MAX: '1000' },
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

// Direct-upload test helper: upload-urls -> PUT each file straight to
// the issued URL (local driver: back to this server's /api/upload-put)
// -> upload-confirm. Returns the confirm response {status, body}.
const pic = (name, n = 3) => ({ name, type: 'image/jpeg', buf: jpeg(n) });
async function uploadPhotos(gid, token, files, sectionId) {
  const r = await json('POST', `/api/galleries/${gid}/upload-urls`,
    { files: files.map((f) => ({ name: f.name, size: f.buf.length, type: f.type })) }, token);
  const body = await r.json().catch(() => ({}));
  if (r.status !== 200) return { status: r.status, body };
  for (const u of body.urls) {
    const f = files.find((x) => x.name === u.name);
    const put = await fetch(u.url, { method: 'PUT', headers: { 'Content-Type': u.contentType }, body: f.buf });
    if (!put.ok) throw new Error(`PUT ${u.key} failed: ${put.status}`);
  }
  const c = await json('POST', `/api/galleries/${gid}/upload-confirm`, { keys: body.urls.map((u) => u.key), section_id: sectionId ?? null }, token);
  return { status: c.status, body: await c.json().catch(() => ({})) };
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
  check('gallery created (201 + code + real-path link)', r.status === 201 && /^[A-Za-z0-9]{8}$/.test(gallery.code) && gallery.link.endsWith('/g/' + gallery.code), `code=${gallery.code}`);
  const gid = gallery.id;
  const code = gallery.code;
  r = await json('GET', '/api/galleries', undefined, token1);
  const list = await r.json();
  check('list shows the gallery with file_count 0 and no thumb yet', list.galleries.length === 1 && list.galleries[0].file_count === 0 && list.galleries[0].thumb_file_id === null);
  r = await json('GET', `/api/galleries/${gid}`, undefined, token2);
  check('cross-owner gallery read rejected (403)', r.status === 403);
  r = await json('GET', `/api/galleries/${gid}`, undefined, token1);
  const detail = await r.json();
  check('owner gallery detail (200, no files yet)', r.status === 200 && detail.files.length === 0);

  // --- publish / unpublish (Pixells-style status pill) ---
  check('new gallery is published by default (list + detail)', list.galleries[0].published === true && detail.published === true, `published=${detail.published}`);
  r = await json('POST', '/api/galleries', { title: 'فرح النشر', password: 'client99', expiresInDays: 30 }, token1);
  const pubGal = await r.json();
  check('publish fixture gallery created (201)', r.status === 201, `id=${pubGal.id}`);
  r = await json('GET', `/api/g/${pubGal.code}`);
  check('published gallery is public (200)', r.status === 200);
  r = await json('PATCH', `/api/galleries/${pubGal.id}`, { published: 'yes' }, token1);
  check('non-boolean published rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${pubGal.id}`, { published: false }, token1);
  check('unpublish (200 + published false)', r.status === 200 && (await r.json()).published === false);
  r = await json('GET', `/api/g/${pubGal.code}`);
  check('unpublished gallery is hidden (public meta 404)', r.status === 404, `got ${r.status}`);
  r = await json('GET', `/api/g/${pubGal.code}/cover`);
  check('unpublished gallery cover hidden (404)', r.status === 404, `got ${r.status}`);
  r = await json('POST', `/api/g/${pubGal.code}/unlock`, { password: 'client99' });
  check('unpublished gallery unlock hidden (404)', r.status === 404, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${pubGal.id}`, { published: true }, token1);
  check('republish (200 + published true)', r.status === 200 && (await r.json()).published === true);
  r = await json('GET', `/api/g/${pubGal.code}`);
  check('republished gallery is public again (200)', r.status === 200);

  // --- client password change (rail settings) ---
  r = await json('PATCH', `/api/galleries/${pubGal.id}`, { password: 'abc' }, token1);
  check('short client password rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${pubGal.id}`, { password: 'newpass99' }, token1);
  check('client password changed (200)', r.status === 200);
  r = await json('POST', `/api/g/${pubGal.code}/unlock`, { password: 'client99' });
  check('old client password no longer unlocks (401)', r.status === 401, `got ${r.status}`);
  r = await json('POST', `/api/g/${pubGal.code}/unlock`, { password: 'newpass99' });
  check('new client password unlocks (200)', r.status === 200 && !!(await r.json()).token);

  // --- event date (Pixells-style galleries page + new-gallery modal) ---
  r = await json('POST', '/api/galleries', { title: 'فرح ديسمبر', password: 'client99', expiresInDays: 30, event_date: '2026-12-09' }, token1);
  const eventGal = await r.json();
  check('gallery created with an event date (201 + event_date round-trips)', r.status === 201 && eventGal.event_date === '2026-12-09', eventGal.event_date || '');
  r = await json('GET', '/api/galleries', undefined, token1);
  const eventListed = (await r.json()).galleries.find((g) => g.id === eventGal.id);
  check('list carries event_date (and null for galleries without one)', eventListed && eventListed.event_date === '2026-12-09' && list.galleries[0].event_date === null);
  r = await json('POST', '/api/galleries', { title: 'فرح غلط', password: 'client99', expiresInDays: 30, event_date: '2026-13-40' }, token1);
  check('impossible event date rejected (400)', r.status === 400);
  r = await json('POST', '/api/galleries', { title: 'فرح غلط', password: 'client99', expiresInDays: 30, event_date: 'not-a-date' }, token1);
  check('non-date event date rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${eventGal.id}`, { event_date: '2026-12-10' }, token1);
  check('event date editable via PATCH', r.status === 200 && (await r.json()).event_date === '2026-12-10');
  r = await json('PATCH', `/api/galleries/${eventGal.id}`, { event_date: null }, token1);
  check('event date clearable via PATCH (null)', r.status === 200 && (await r.json()).event_date === null);
  r = await json('PATCH', `/api/galleries/${eventGal.id}`, { event_date: 'tomorrow' }, token1);
  check('bad event date rejected on PATCH (400)', r.status === 400);

  // --- gallery sections (Pixells "إضافة قسم") ---
  r = await json('POST', '/api/galleries', { title: 'فرح الأقسام', password: 'client99', expiresInDays: 30 }, token1);
  const secGal = await r.json();
  check('section gallery created (201)', r.status === 201);
  const secGid = secGal.id;
  r = await json('GET', `/api/galleries/${secGid}`, undefined, token1);
  const secDetail0 = await r.json();
  check('detail starts with no sections', r.status === 200 && Array.isArray(secDetail0.sections) && secDetail0.sections.length === 0 && Array.isArray(secDetail0.files));
  // create validation + ownership
  r = await json('POST', `/api/galleries/${secGid}/sections`, { title: '' }, token1);
  check('empty section title rejected (400)', r.status === 400);
  r = await json('POST', `/api/galleries/${secGid}/sections`, {}, token1);
  check('missing section title rejected (400)', r.status === 400);
  r = await json('POST', `/api/galleries/${secGid}/sections`, { title: 'x'.repeat(101) }, token1);
  check('section title over 100 chars rejected (400)', r.status === 400);
  r = await json('POST', `/api/galleries/${secGid}/sections`, { title: 'التحضيرات' }, token2);
  check('cross-owner section create rejected (403)', r.status === 403);
  r = await json('POST', `/api/galleries/${secGid}/sections`, { title: 'التحضيرات' }, token1);
  const sec1 = await r.json();
  check('section created (201 + title + sort order 1)', r.status === 201 && sec1.title === 'التحضيرات' && sec1.sort_order === 1, `id=${sec1.id}`);
  r = await json('POST', `/api/galleries/${secGid}/sections`, { title: 'الحفل' }, token1);
  const sec2 = await r.json();
  check('second section sorts after the first (sort order 2)', r.status === 201 && sec2.sort_order === 2);
  // uploads: one uncategorized, two into the selected section
  const upSec = await uploadPhotos(secGid, token1, [pic('sec-a.jpg', 2)]);
  check('upload without a section lands uncategorized (section_id null)', upSec.status === 201 && upSec.body.added.length === 1 && upSec.body.added[0].section_id === null);
  const upSec2 = await uploadPhotos(secGid, token1, [pic('sec-b.jpg', 2), pic('sec-c.jpg', 2)], sec1.id);
  check('uploads into the selected section carry its id', upSec2.status === 201 && upSec2.body.added.length === 2 && upSec2.body.added.every((f) => f.section_id === sec1.id));
  const secFileIds = [...upSec.body.added, ...upSec2.body.added].map((f) => f.id);
  // upload-confirm with a section from another gallery is rejected
  r = await json('POST', '/api/galleries', { title: 'فرح تاني', password: 'client99', expiresInDays: 30 }, token1);
  const secGal2 = await r.json();
  r = await json('POST', `/api/galleries/${secGal2.id}/sections`, { title: 'قسم غريب' }, token1);
  const foreignSec = await r.json();
  const upForeign = await uploadPhotos(secGid, token1, [pic('sec-d.jpg', 2)], foreignSec.id);
  check('upload-confirm with another gallery’s section rejected (404)', upForeign.status === 404);
  // detail carries sections + per-file section_id
  r = await json('GET', `/api/galleries/${secGid}`, undefined, token1);
  const secDetail = await r.json();
  check('detail lists sections in order with per-file section_id', secDetail.sections.length === 2 && secDetail.sections[0].title === 'التحضيرات' && secDetail.sections[1].title === 'الحفل' && secDetail.files.find((f) => f.id === secFileIds[0]).section_id === null && secDetail.files.filter((f) => f.section_id === sec1.id).length === 2);
  // photo assignment endpoint
  r = await json('PATCH', `/api/galleries/${secGid}/photos/${secFileIds[0]}/section`, { section_id: sec2.id }, token1);
  check('photo moves into a section (200)', r.status === 200 && (await r.json()).section_id === sec2.id);
  r = await json('PATCH', `/api/galleries/${secGid}/photos/${secFileIds[0]}/section`, { section_id: null }, token1);
  check('photo moves back to uncategorized (null)', r.status === 200 && (await r.json()).section_id === null);
  r = await json('PATCH', `/api/galleries/${secGid}/photos/${secFileIds[0]}/section`, { section_id: sec2.id }, token2);
  check('cross-owner photo assignment rejected (403)', r.status === 403);
  r = await json('PATCH', `/api/galleries/${secGid}/photos/999999/section`, { section_id: sec2.id }, token1);
  check('assigning a missing photo is 404', r.status === 404);
  r = await json('PATCH', `/api/galleries/${secGid}/photos/${secFileIds[0]}/section`, { section_id: 999999 }, token1);
  check('assigning to a missing section is 404', r.status === 404);
  r = await json('PATCH', `/api/galleries/${secGid}/photos/${secFileIds[0]}/section`, { section_id: foreignSec.id }, token1);
  check('assigning to another gallery’s section is 404', r.status === 404);
  // rename
  r = await json('PATCH', `/api/galleries/${secGid}/sections/${sec1.id}`, { title: '' }, token1);
  check('rename to an empty title rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${secGid}/sections/${sec1.id}`, { title: 'التجهيزات' }, token2);
  check('cross-owner section rename rejected (403)', r.status === 403);
  r = await json('PATCH', `/api/galleries/${secGid}/sections/999999`, { title: 'x' }, token1);
  check('renaming a missing section is 404', r.status === 404);
  r = await json('PATCH', `/api/galleries/${secGid}/sections/${sec1.id}`, { title: 'التجهيزات' }, token1);
  check('section renamed (200)', r.status === 200 && (await r.json()).title === 'التجهيزات');
  // delete: photos move to uncategorized, never deleted
  r = await json('GET', `/api/galleries/${secGid}`, undefined, token1);
  const beforeDel = await r.json();
  const inSec1 = beforeDel.files.filter((f) => f.section_id === sec1.id).length;
  r = await json('DELETE', `/api/galleries/${secGid}/sections/${sec1.id}`, undefined, token2);
  check('cross-owner section delete rejected (403)', r.status === 403);
  r = await json('DELETE', `/api/galleries/${secGid}/sections/999999`, undefined, token1);
  check('deleting a missing section is 404', r.status === 404);
  r = await json('DELETE', `/api/galleries/${secGid}/sections/${sec1.id}`, undefined, token1);
  const delSec = await r.json();
  check('section deleted (200 + moved count)', r.status === 200 && delSec.moved === inSec1, `moved=${delSec.moved} inSec1=${inSec1}`);
  r = await json('GET', `/api/galleries/${secGid}`, undefined, token1);
  const afterDel = await r.json();
  check('deleting a section never deletes photos (same count, none left in the deleted section)', afterDel.files.length === secFileIds.length && afterDel.sections.length === 1 && afterDel.sections[0].title === 'الحفل' && afterDel.files.filter((f) => f.section_id === sec1.id).length === 0);
  // public gallery hides sections entirely
  r = await json('POST', `/api/g/${secGal.code}/unlock`, { password: 'client99' });
  const unlockedSec = await r.json();
  check('public unlock exposes no section data', r.status === 200 && Array.isArray(unlockedSec.files) && unlockedSec.files.every((f) => f.section_id === undefined) && unlockedSec.sections === undefined);

  // --- couple-name slugs ---
  r = await json('POST', '/api/galleries', { title: 'فرح سارة وأحمد', password: 'client99', expiresInDays: 30, bride_name: 'سارة', groom_name: 'أحمد' }, token1);
  const slugGal = await r.json();
  check('gallery with couple names gets a readable slug link', r.status === 201 && slugGal.slug === 'sara-ahmed' && slugGal.link.endsWith('/g/sara-ahmed'), slugGal.slug || '');
  r = await json('POST', '/api/galleries', { title: 'فرح سارة وأحمد 2', password: 'client99', expiresInDays: 30, bride_name: 'سارة', groom_name: 'أحمد' }, token1);
  const slugGal2 = await r.json();
  check('duplicate couple names get a numbered slug', r.status === 201 && slugGal2.slug === 'sara-ahmed-2', slugGal2.slug || '');
  r = await json('GET', '/api/g/sara-ahmed');
  const pubSlug = await r.json();
  check('public gallery resolves by slug', r.status === 200 && pubSlug.code === slugGal.code, pubSlug.code || '');
  r = await json('GET', `/api/g/${slugGal.code}`);
  check('public gallery still resolves by code', r.status === 200 && (await r.json()).code === slugGal.code);

  // --- gallery share preview (OG shell on the real-path route) ---
  r = await fetch(`${BASE}/g/sara-ahmed`);
  const ogHtml = await r.text();
  check('gallery /g/:slug serves OG shell (200, couple names + logo image + redirect)', r.status === 200 && (r.headers.get('content-type') || '').includes('text/html') && ogHtml.includes('og:title') && ogHtml.includes('سارة &amp; أحمد — Shotak') && ogHtml.includes('/api/site-logo.png') && ogHtml.includes('/#/g/sara-ahmed'), `status=${r.status}`);
  r = await fetch(`${BASE}/g/does-not-exist`);
  const ogMiss = await r.text();
  check('unknown /g/:code serves the clean site-wide OG shell (200, no error page)', r.status === 200 && ogMiss.includes('Shotak — سلّم صورك لعملائك بسهولة') && ogMiss.includes('/api/site-logo.png') && ogMiss.includes('url=/'), `status=${r.status}`);
  r = await json('POST', '/api/galleries', { title: 'فرح محمد وليلى', password: 'client99', expiresInDays: 30, bride_name: 'ليلى', groom_name: 'محمد' }, token1);
  const slugGal3 = await r.json();
  check('Arabic names transliterate (layla-mohamed)', r.status === 201 && slugGal3.slug === 'layla-mohamed', slugGal3.slug || '');
  r = await json('POST', '/api/galleries', { title: 'Layla & Karim', password: 'client99', expiresInDays: 30, bride_name: 'Layla', groom_name: 'Karim' }, token1);
  const slugGal4 = await r.json();
  check('Latin names pass through as slug', r.status === 201 && slugGal4.slug === 'layla-karim', slugGal4.slug || '');
  r = await json('PATCH', `/api/galleries/${gid}`, { bride_name: 'مريم', groom_name: 'كريم' }, token1);
  const patched = await r.json();
  check('setting names on a nameless gallery creates its slug', r.status === 200 && patched.slug === 'mariam-karim', patched.slug || '');

  // --- photo upload: direct-to-storage (presigned PUT URLs) ---
  const up = await uploadPhotos(gid, token1, [pic('photo-a.jpg', 3), pic('photo-b.jpg', 4), pic('photo-c.jpg', 2)]);
  check('upload 3 photos via presigned flow (201, added 3)', up.status === 201 && up.body.added.length === 3, `got ${up.body.added?.length}`);
  const fileIds = up.body.added.map((f) => f.id);
  r = await json('GET', '/api/galleries', undefined, token1);
  const listedAfterUpload = (await r.json()).galleries.find((g) => g.id === gid);
  check('list thumb_file_id is the first uploaded photo', listedAfterUpload?.thumb_file_id === fileIds[0], `thumb=${listedAfterUpload?.thumb_file_id} first=${fileIds[0]}`);
  // non-image rejected at URL issuance
  r = await json('POST', `/api/galleries/${gid}/upload-urls`, { files: [{ name: 'notes.txt', size: 5, type: 'text/plain' }] }, token1);
  check('non-image upload rejected (415)', r.status === 415);
  // cross-owner upload rejected
  r = await json('POST', `/api/galleries/${gid}/upload-urls`, { files: [{ name: 'x.jpg', size: 10, type: 'image/jpeg' }] }, token2);
  check('cross-owner upload-urls rejected (403)', r.status === 403);
  // old multipart endpoint is gone
  r = await fetch(`${BASE}/api/galleries/${gid}/photos`, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token1 }, body: new FormData() });
  check('old multipart /photos endpoint removed (404)', r.status === 404, `got ${r.status}`);

  // --- upload-urls validation + confirm ---
  r = await json('POST', `/api/galleries/${gid}/upload-urls`, { files: [{ name: 'a.jpg', size: 10, type: 'image/jpeg' }] });
  check('upload-urls without token rejected (401)', r.status === 401);
  r = await json('POST', '/api/galleries/999999/upload-urls', { files: [{ name: 'a.jpg', size: 10, type: 'image/jpeg' }] }, token1);
  check('upload-urls for unknown gallery (404)', r.status === 404);
  r = await json('POST', `/api/galleries/${gid}/upload-urls`, { files: [] }, token1);
  check('upload-urls with no files rejected (400)', r.status === 400);
  r = await json('POST', `/api/galleries/${gid}/upload-urls`, { files: [{ name: 'big.jpg', size: 26 * 1024 * 1024, type: 'image/jpeg' }] }, token1);
  check('upload-urls with oversized file rejected (413)', r.status === 413, `got ${r.status}`);
  r = await json('POST', `/api/galleries/${gid}/upload-urls`, { files: [{ name: 'a.jpg', size: 10, type: 'image/jpeg' }] }, token1);
  const urlBody = await r.json();
  const u0 = urlBody.urls?.[0];
  check('upload-urls returns a presigned PUT URL (key pattern + sig)', r.status === 200 && typeof u0?.url === 'string'
    && /^shotak\/galleries\/\d+\/[0-9a-f-]{36}-a\.jpg$/.test(u0.key)
    && u0.url.includes('/api/upload-put') && u0.url.includes('sig=') && u0.url.includes('exp=')
    && u0.contentType === 'image/jpeg', JSON.stringify(u0));
  // confirm: registers only existing objects, skips the rest
  r = await json('POST', `/api/galleries/${gid}/upload-confirm`, { keys: [u0.key] }, token1);
  const confSkip = await r.json();
  check('confirm skips a key that was never uploaded (201, skipped 1)', r.status === 201 && confSkip.added.length === 0 && confSkip.skipped.length === 1 && confSkip.skipped[0].reason === 'not found in storage', JSON.stringify(confSkip));
  r = await json('POST', `/api/galleries/${gid}/upload-confirm`, { keys: ['shotak/galleries/999999/00000000-1111-1111-1111-111111111111-x.jpg'] }, token1);
  const confForeign = await r.json();
  check('confirm rejects a key from another gallery (skipped)', r.status === 201 && confForeign.added.length === 0 && confForeign.skipped.length === 1 && /not part of this gallery/.test(confForeign.skipped[0].reason), JSON.stringify(confForeign));
  r = await json('POST', `/api/galleries/${gid}/upload-confirm`, { keys: [u0.key] });
  check('upload-confirm without token rejected (401)', r.status === 401);
  r = await json('POST', `/api/galleries/${gid}/upload-confirm`, { keys: [u0.key] }, token2);
  check('upload-confirm cross-owner rejected (403)', r.status === 403);
  // --- same-origin fallback URL (R2 bucket without CORS) ---
  // A file that fails the direct presigned PUT (browser blocks it when
  // the bucket has no CORS config) is retried through this URL.
  r = await json('POST', '/api/galleries', { title: 'تجربة البديل', password: 'abcd', expiresInDays: 30 }, token1);
  const fbG = await r.json();
  check('fallback-test gallery created (201)', r.status === 201);
  r = await json('POST', `/api/galleries/${fbG.id}/upload-urls`, { files: [{ name: 'fb.jpg', size: 10, type: 'image/jpeg' }] }, token1);
  const fbBody = await r.json();
  const fb = fbBody.urls?.[0];
  check('upload-urls returns a same-origin fallbackUrl per file', r.status === 200 && typeof fb?.fallbackUrl === 'string'
    && fb.fallbackUrl.includes('/api/upload-put') && fb.fallbackUrl.includes('sig=') && fb.fallbackUrl.includes('exp=')
    && fb.fallbackUrl.includes('key=' + encodeURIComponent(fb.key)), JSON.stringify(fb));
  const putFb = await fetch(fb.fallbackUrl, { method: 'PUT', headers: { 'Content-Type': fb.contentType }, body: jpeg(1) });
  check('fallbackUrl PUT succeeds end-to-end (HMAC token)', putFb.ok, `status=${putFb.status}`);
  r = await json('POST', `/api/galleries/${fbG.id}/upload-confirm`, { keys: [fb.key] }, token1);
  const fbConf = await r.json();
  check('file uploaded via fallbackUrl confirms (added 1)', r.status === 201 && fbConf.added.length === 1, JSON.stringify(fbConf));
  // owner preview + list count
  r = await fetch(`${BASE}/api/galleries/${gid}/file/${fileIds[0]}`, { headers: { 'Authorization': 'Bearer ' + token1 } });
  check('owner photo preview (200)', r.status === 200, `bytes=${(await r.arrayBuffer()).byteLength}`);
  r = await json('GET', `/api/galleries/${gid}`, undefined, token1);
  check('detail now lists 3 files', (await r.json()).files.length === 3);

  // --- public meta hides the file list ---
  r = await fetch(`${BASE}/api/g/${code}`);
  const meta = await r.json();
  check('public meta (200, no files field, fileCount 3, logo_url, cover_url)', r.status === 200 && !('files' in meta) && meta.fileCount === 3 && typeof meta.logo_url === 'string' && meta.photographer_name === 'المصور الأول' && typeof meta.cover_url === 'string' && meta.cover_url.startsWith('/api/g/') && meta.cover_url.endsWith('/cover'), `fileCount=${meta.fileCount} cover_url=${meta.cover_url}`);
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

  // --- direct=1 thumbnails (stream through the server, no redirect) ---
  // A browser <img> cannot send an Authorization header, so the owner
  // endpoint also accepts the session token in ?token= (file endpoints
  // only). This is the path dashboard thumbnails actually use.
  r = await fetch(`${BASE}/api/galleries/${gid}/file/${fileIds[0]}?direct=1&token=${encodeURIComponent(token1)}`);
  const directBuf = Buffer.from(await r.arrayBuffer());
  check('owner file direct=1 with ?token= streams (200, image/jpeg, inline, cached, exact bytes)', r.status === 200 && (r.headers.get('content-type') || '').includes('image/jpeg') && (r.headers.get('content-disposition') || '').startsWith('inline') && (r.headers.get('cache-control') || '').includes('max-age=86400') && directBuf.length === jpeg(3).length, `status=${r.status} bytes=${directBuf.length}`);
  r = await fetch(`${BASE}/api/galleries/${gid}/file/${fileIds[0]}?direct=1`);
  check('owner file direct=1 without any auth rejected (401)', r.status === 401, `got ${r.status}`);
  r = await fetch(`${BASE}/api/galleries/${gid}/file/${fileIds[0]}?token=${encodeURIComponent(token1)}`, { redirect: 'manual' });
  const redirLoc = r.headers.get('location') || '';
  check('owner file without direct=1 redirects to a well-formed R2 URL (or streams locally)', r.status === 302 ? /^https:\/\/[A-Za-z0-9-]+\.r2\.cloudflarestorage\.com\//.test(redirLoc) : r.status === 200, `status=${r.status} loc=${redirLoc}`);
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[0]}?token=${encodeURIComponent(gToken)}&direct=1`);
  const pubDirectBuf = Buffer.from(await r.arrayBuffer());
  check('B1 public direct=1 serves a web-size preview, not the original (200, image/jpeg, inline, cached)', r.status === 200 && (r.headers.get('content-type') || '').includes('image/jpeg') && (r.headers.get('content-disposition') || '').startsWith('inline') && (r.headers.get('cache-control') || '').includes('max-age=86400') && !pubDirectBuf.equals(jpeg(3)) && pubDirectBuf[0] === 0xff && pubDirectBuf[1] === 0xd8, `status=${r.status} bytes=${pubDirectBuf.length} orig=${jpeg(3).length}`);
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[0]}?direct=1`);
  check('public file direct=1 without gallery token rejected (401)', r.status === 401, `got ${r.status}`);

  // --- thumbnails (?thumb=1): small cached JPEGs for grids ---
  // A real 2000x1200 photo so the thumb is measurably smaller than the
  // original. Dedicated gallery so the storeFiles counts above are
  // untouched (thumbs live under shotak/galleries/<id>/thumbs/).
  const bigPhoto = await sharp({ create: { width: 2000, height: 1200, channels: 3, background: { r: 180, g: 90, b: 40 } } }).jpeg({ quality: 90 }).toBuffer();
  r = await json('POST', '/api/galleries', { title: 'صور مصغرة', password: 'abcd', expiresInDays: 30 }, token1);
  const thumbG = await r.json();
  check('thumb-test gallery created (201)', r.status === 201, `id=${thumbG.id}`);
  const upT = await uploadPhotos(thumbG.id, token1, [{ name: 'big.jpg', type: 'image/jpeg', buf: bigPhoto }]);
  check('thumb-test photo uploaded (201, added 1)', upT.status === 201 && upT.body.added.length === 1, JSON.stringify(upT.body));
  const thumbFileId = upT.body.added[0].id;
  const thumbPath = path.join(storeDir(thumbG.id), 'thumbs', `${thumbFileId}.jpg`);
  // First request generates the thumb (lazy) and caches it in storage.
  r = await fetch(`${BASE}/api/galleries/${thumbG.id}/file/${thumbFileId}?thumb=1&token=${encodeURIComponent(token1)}`);
  const thumbBuf1 = Buffer.from(await r.arrayBuffer());
  const thumbMeta = await sharp(thumbBuf1).metadata();
  check('owner thumb (200, image/jpeg, 800px wide, smaller than original)', r.status === 200 && (r.headers.get('content-type') || '').includes('image/jpeg') && thumbMeta.width === 800 && thumbBuf1.length < bigPhoto.length, `status=${r.status} bytes=${thumbBuf1.length} orig=${bigPhoto.length} w=${thumbMeta.width}`);
  check('thumb cached in storage after first request', fs.existsSync(thumbPath), thumbPath);
  // Second request serves the cached thumb (same bytes, no regeneration).
  r = await fetch(`${BASE}/api/galleries/${thumbG.id}/file/${thumbFileId}?thumb=1&token=${encodeURIComponent(token1)}`);
  const thumbBuf2 = Buffer.from(await r.arrayBuffer());
  check('second thumb request serves cached thumb (same bytes)', r.status === 200 && thumbBuf2.equals(thumbBuf1), `bytes=${thumbBuf2.length}`);
  // Public thumb with the gallery token (unlock first).
  r = await json('POST', `/api/g/${thumbG.code}/unlock`, { password: 'abcd' });
  const unT = await r.json();
  r = await fetch(`${BASE}/api/g/${thumbG.code}/file/${thumbFileId}?thumb=1&token=${encodeURIComponent(unT.token)}`);
  const pubThumbBuf = Buffer.from(await r.arrayBuffer());
  check('public thumb with gallery token (200, image/jpeg, same cached bytes)', r.status === 200 && (r.headers.get('content-type') || '').includes('image/jpeg') && pubThumbBuf.equals(thumbBuf1), `bytes=${pubThumbBuf.length}`);
  // Thumbs without auth are rejected, same as the full file.
  r = await fetch(`${BASE}/api/galleries/${thumbG.id}/file/${thumbFileId}?thumb=1`);
  check('owner thumb without auth rejected (401)', r.status === 401, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${thumbG.code}/file/${thumbFileId}?thumb=1`);
  check('public thumb without token rejected (401)', r.status === 401, `got ${r.status}`);

  // --- public cover thumbnail (locked hero): one photo, no token ---
  // The cover endpoint serves ONLY the cover file's cached thumb —
  // no file list, no full originals, no token required. All fetches
  // use dedicated galleries: generating a thumb creates a thumbs/
  // dir under the gallery, which the storeFiles counts below would
  // see, so the main gallery must stay thumb-free here.
  r = await fetch(`${BASE}/api/g/${thumbG.code}/cover`);
  const coverBuf = Buffer.from(await r.arrayBuffer());
  const coverMeta = await sharp(coverBuf).metadata();
  check('public cover (200, image/jpeg, 800px wide, same cached thumb bytes)', r.status === 200 && (r.headers.get('content-type') || '').includes('image/jpeg') && coverMeta.width === 800 && coverBuf.equals(thumbBuf1), `status=${r.status} bytes=${coverBuf.length}`);
  // Cover pick wins over first photo: dedicated gallery with 2 photos.
  r = await json('POST', '/api/galleries', { title: 'غلاف', password: 'abcd', expiresInDays: 30 }, token1);
  const coverG = await r.json();
  check('cover-test gallery created (201)', r.status === 201, `id=${coverG.id}`);
  const upC = await uploadPhotos(coverG.id, token1, [pic('one.jpg', 3), pic('two.jpg', 4)]);
  check('cover-test photos uploaded (201, added 2)', upC.status === 201 && upC.body.added.length === 2, JSON.stringify(upC.body));
  const coverFileIds = upC.body.added.map((a) => a.id);
  r = await json('PATCH', `/api/galleries/${coverG.id}/cover`, { cover_file_id: coverFileIds[1] }, token1);
  check('cover pick set (200)', r.status === 200, `status=${r.status}`);
  r = await json('GET', '/api/galleries', undefined, token1);
  const coverListed = (await r.json()).galleries.find((g) => g.id === coverG.id);
  check('list thumb_file_id follows the picked cover (not the first photo)', coverListed?.thumb_file_id === coverFileIds[1], `thumb=${coverListed?.thumb_file_id} picked=${coverFileIds[1]}`);
  r = await fetch(`${BASE}/api/g/${coverG.code}/cover`);
  const coverBuf2 = Buffer.from(await r.arrayBuffer());
  r = await fetch(`${BASE}/api/galleries/${coverG.id}/file/${coverFileIds[1]}?thumb=1&token=${encodeURIComponent(token1)}`);
  const thumb2 = Buffer.from(await r.arrayBuffer());
  check('cover endpoint serves the picked cover thumb', coverBuf2.equals(thumb2), `bytes=${coverBuf2.length}`);
  // An empty gallery has no cover: meta says null, endpoint 404s.
  r = await json('POST', '/api/galleries', { title: 'فارغ', password: 'abcd', expiresInDays: 30 }, token1);
  const emptyG = await r.json();
  check('empty gallery created (201)', r.status === 201, `id=${emptyG.id}`);
  r = await fetch(`${BASE}/api/g/${emptyG.code}`);
  const emptyMeta = await r.json();
  check('empty gallery meta has cover_url null', r.status === 200 && emptyMeta.cover_url === null && emptyMeta.fileCount === 0, `cover_url=${emptyMeta.cover_url}`);
  r = await fetch(`${BASE}/api/g/${emptyG.code}/cover`);
  check('empty gallery cover (404)', r.status === 404, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/NOPE1234/cover`);
  check('unknown gallery cover (404)', r.status === 404, `got ${r.status}`);
  // Locked hero uses cover_url; a failed cover is removed, never replaced by a blown-up logo.
  const clientJsCover = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const clientCssCover = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  check('locked hero uses meta.cover_url and removes a failed cover photo (no logo fallback)', clientJsCover.includes('meta.cover_url') && clientJsCover.includes('onerror="this.remove()"'));
  const pubHeroJs = clientJsCover.slice(clientJsCover.indexOf('async function renderPublicGallery'), clientJsCover.indexOf('function renderPubFiles'));
  check('public gallery hero has no photographer logo markup (logo never object-fit cover)', pubHeroJs.length > 0 && !pubHeroJs.includes('logo_url') && !pubHeroJs.includes('pub-hero-logo') && !pubHeroJs.includes('pub-hero-mark'));
  check('hero mark rule is object-fit contain (logo never blown up)', clientCssCover.includes('.pub-hero-photo img.pub-hero-mark { object-fit: contain;'));

  // Deleting the photo removes its thumb too (verified cloud delete).
  r = await json('DELETE', `/api/galleries/${thumbG.id}/photos/${thumbFileId}`, undefined, token1);
  const delThumb = await r.json();
  check('delete photo with thumb (200, cloud verified)', r.status === 200 && delThumb.ok === true && delThumb.cloudDeleted === true, JSON.stringify(delThumb));
  check('thumb gone from storage with its photo', !fs.existsSync(thumbPath));
  // Grid HTML requests thumb URLs, never full originals (static check).
  const clientJsThumb = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  check('owner grid + fav/picks use ownerThumbUrl', clientJsThumb.includes('ownerThumbUrl(g.id, f.id)') && !clientJsThumb.includes('ownerFileUrl(g.id, f.id, true)'));
  check('public grid + faces use &thumb=1', clientJsThumb.includes("esc(f.url) + '&thumb=1") && clientJsThumb.includes("fetch(f.url + '&thumb=1')"));

  // --- ZIP ---
  r = await fetch(`${BASE}/api/g/${code}/zip?token=${encodeURIComponent(gToken)}`);
  const zipBuf = Buffer.from(await r.arrayBuffer());
  check('ZIP download (200, PK magic, 3 files)', r.status === 200 && zipBuf.subarray(0, 2).toString() === 'PK' && r.headers.get('x-file-count') === '3', `bytes=${zipBuf.length}`);
  r = await fetch(`${BASE}/api/g/${code}/zip`);
  check('ZIP without token rejected (401)', r.status === 401);

  // --- ZIP speedup + no-ZIP download (2026-12-07) ---
  const zipServerJs = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const zipClientJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  check('server ZIP checks files in parallel (mapLimit, 8 at a time)', zipServerJs.includes('async function mapLimit') && zipServerJs.includes('mapLimit(files, 8') && zipServerJs.includes('storage.headObject'));
  check('server ZIP fetches originals in parallel batches of 4', zipServerJs.includes('for (let i = 0; i < files.length; i += 4)') && zipServerJs.includes('Promise.all(batch.map') && zipServerJs.includes('archive.append(objs[j].stream'));
  check('server ZIP still rejects missing files (409) and logs the zip event', zipServerJs.includes("res.status(409).json({ error: 'some photos are missing") && zipServerJs.includes("fireEvent(gallery.id, 'zip'"));
  check('zipbar has ZIP + no-ZIP buttons (no-ZIP downloads the shown photos)', zipClientJs.includes('id="zip-dl"') && zipClientJs.includes('id="nozip-dl"') && zipClientJs.includes("t('pub_nozip'") && zipClientJs.includes('downloadShownPhotos') && zipClientJs.includes('function pubShownFiles'));
  check('no-ZIP download respects the active filter (face / picks / favorites)', zipClientJs.includes('pub.faceSelected.fileIds.includes(f.id)') && zipClientJs.includes('pub.picks.has(f.id)') && zipClientJs.includes('pub.favs.has(f.id)') && /\b(const|let) files = pubShownFiles\(\)/.test(zipClientJs));
  check('ZIP click shows a preparing state and ignores further taps', zipClientJs.includes("t('pub_zip_preparing'") && zipClientJs.includes("btn.style.pointerEvents = 'none'") && zipClientJs.includes("startZipDownload"));
  check('no-ZIP download shows live progress + a done state, disabled while running', zipClientJs.includes("t('pub_nozip_progress'") && zipClientJs.includes("t('pub_nozip_done'") && zipClientJs.includes('btn.disabled = true'));
  check('no-ZIP + ZIP-preparing strings exist in AR and EN', ['pub_nozip', 'pub_zip_preparing', 'pub_nozip_progress', 'pub_nozip_done'].every((k) => (zipClientJs.match(new RegExp(k + ':', 'g')) || []).length >= 2) && zipClientJs.includes('تحميل بدون ضغط') && zipClientJs.includes('Download without ZIP') && zipClientJs.includes('جارٍ تجهيز الـ ZIP') && zipClientJs.includes('Preparing ZIP') && zipClientJs.includes('بنحمّل صورة') && zipClientJs.includes('Downloading photo'));
  // --- client-side ZIP (2026-12-08): one streamed file, one tap ---
  // The server ZIP cannot stream a big gallery in 10s (hosting plan),
  // so the browser builds ONE zip with the vendored zip.js and saves
  // it with a single click; no-ZIP goes 5 photos per tap.
  r = await fetch(`${BASE}/vendor/zip.min.js`);
  const zipVendorText = await r.text();
  check('vendored zip.js is served (200, JS, UMD zip global, ZipWriter)', r.status === 200 && (r.headers.get('content-type') || '').includes('javascript') && zipVendorText.length > 100000 && zipVendorText.includes('ZipWriter') && zipVendorText.includes('.zip={}'));
  check('client lazy-loads zip.js from /vendor (script tag, zip global)', zipClientJs.includes("s.src = '/vendor/zip.min.js'") && zipClientJs.includes('function loadZipJs') && zipClientJs.includes('window.zip') && zipClientJs.includes('window.zip.configure({ useWebWorkers: false })'));
  check('client ZIP streams through a TransformStream (STORE level, batches of 5)', zipClientJs.includes('function buildZipBlob') && zipClientJs.includes('new TransformStream()') && zipClientJs.includes('new zipLib.ZipWriter(stream.writable)') && zipClientJs.includes('{ level: 0 }') && zipClientJs.includes('new zipLib.BlobReader') && zipClientJs.includes('chunkFiles(files, ZIP_FETCH_BATCH)') && zipClientJs.includes('const ZIP_FETCH_BATCH = 5'));
  check('client ZIP saves ONE file with one click (object URL + download attr)', zipClientJs.includes('function triggerBlobDownload') && zipClientJs.includes('URL.createObjectURL(blob)') && zipClientJs.includes('a.download = filename') && zipClientJs.includes('zipFileName(coupleNames(pub.meta'));
  check('public ZIP runs the PIN + limit gate once up front, then builds in-browser', zipClientJs.includes("checkDownload('zip', pin)") && zipClientJs.includes('buildZipBlob(zipLib, files') && zipClientJs.includes("t('pub_zip_progress'") && zipClientJs.includes("t('pub_zip_done'") && zipClientJs.includes('fallbackToServerZip'));
  check('public ZIP falls back to the server ZIP link when the library cannot load', zipClientJs.includes("a.href = serverZipUrl + (pin ? '&pin='") && zipClientJs.includes("t('pub_zip_lib_fail')"));
  check('client ZIP strings exist in AR and EN', ['pub_zip_progress', 'pub_zip_done', 'pub_zip_fail', 'pub_zip_lib_fail', 'pub_nozip_more'].every((k) => (zipClientJs.match(new RegExp(k + ':', 'g')) || []).length >= 2) && zipClientJs.includes('بنجهز ملف التحميل') && zipClientJs.includes('Preparing your download') && zipClientJs.includes('في ملف واحد') && zipClientJs.includes('in one file') && zipClientJs.includes('كمّل تحميل باقي الصور') && zipClientJs.includes('remaining photos'));
  check('no-ZIP goes 5 photos per tap with a continue button (public gallery)', zipClientJs.includes('pubNozipQueue') && zipClientJs.includes('pubNozipQueue.splice(0, NOZIP_BATCH)') && zipClientJs.includes('const NOZIP_BATCH = 5') && zipClientJs.includes("t('pub_nozip_more'") && zipClientJs.includes('pubNozipQueue = []'));
  check('owner ZIP + no-ZIP use the same client-side flows', zipClientJs.includes('function downloadOwnerZip') && zipClientJs.includes('buildZipBlob(zipLib, files') && zipClientJs.includes('function downloadOwnerNozip') && zipClientJs.includes('gdNozipQueue.splice(0, NOZIP_BATCH)') && zipClientJs.includes('ownerFileUrl(g.id, f.id, false)'));
  check('PIN modal reports a cancel so download buttons never stay stuck', zipClientJs.includes('function openPinModal(kind, onOk, onCancel)') && zipClientJs.includes('close(true)') && zipClientJs.includes('withDownloadPin(kind, proceed, onCancel)'));
  // The vendored zip.js really builds a streamed ZIP: run the exact
  // flow the browser runs (TransformStream -> ZipWriter level 0 ->
  // Response().blob()) in Node with the shipped file, then read the
  // zip back and verify every photo byte-for-byte. The pure helpers
  // are extracted from public/app.js and run here, so the test covers
  // the shipped code, not a copy.
  // NOTE: the vendored file is a UMD classic script, not a module —
  // require() returns an empty namespace under this package's
  // "type": "module", so it is loaded as a classic script (the way a
  // <script> tag loads it) and read off the `zip` global.
  vm.runInThisContext(fs.readFileSync(new URL('../public/vendor/zip.min.js', import.meta.url), 'utf8'), { filename: 'zip.min.js' });
  const zipLib = globalThis.zip;
  check('vendored zip.js defines the zip global when loaded as a classic script', !!zipLib && typeof zipLib.ZipWriter === 'function' && typeof zipLib.BlobReader === 'function' && typeof zipLib.configure === 'function');
  const extractFn = (src, name) => {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) return null;
    let depth = 0;
    let i = src.indexOf('{', start);
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') { depth--; if (depth === 0) break; }
    }
    return src.slice(start, i + 1);
  };
  const zipHelpers = {};
  for (const name of ['chunkFiles', 'uniqueZipName', 'zipFileName']) {
    const code = extractFn(zipClientJs, name);
    check('client zip helper ' + name + ' is extractable from public/app.js', !!code);
    if (code) zipHelpers[name] = new Function(code + '; return ' + name + ';')();
  }
  if (zipHelpers.chunkFiles && zipHelpers.uniqueZipName && zipHelpers.zipFileName) {
    check('chunkFiles splits 12 items into 5/5/2', JSON.stringify(zipHelpers.chunkFiles([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 5)) === '[[1,2,3,4,5],[6,7,8,9,10],[11,12]]');
    check('chunkFiles of an empty list is empty, exact multiple has no empty tail', JSON.stringify(zipHelpers.chunkFiles([], 5)) === '[]' && zipHelpers.chunkFiles([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5).length === 2);
    check('zipFileName uses the couple names, else the title, else the code', zipHelpers.zipFileName('Sara & Omar', 'k3Y3e5Yc') === 'Sara & Omar.zip' && zipHelpers.zipFileName('طباعه', 'k3Y3e5Yc') === 'طباعه.zip' && zipHelpers.zipFileName('', 'k3Y3e5Yc') === 'shotak-k3Y3e5Yc.zip' && zipHelpers.zipFileName(null, 'k3Y3e5Yc') === 'shotak-k3Y3e5Yc.zip');
    check('zipFileName strips illegal filename characters', zipHelpers.zipFileName('A/B:C*D?', 'k3Y3e5Yc') === 'ABCD.zip');
    check('uniqueZipName passes a fresh name through and suffixes repeats', (() => { const s = new Set(); return zipHelpers.uniqueZipName('a.jpg', s) === 'a.jpg' && zipHelpers.uniqueZipName('a.jpg', s) === 'a (2).jpg' && zipHelpers.uniqueZipName('a.jpg', s) === 'a (3).jpg'; })());
    check('uniqueZipName keeps the extension and handles names without one', (() => { const s = new Set(); zipHelpers.uniqueZipName('pic', s); return zipHelpers.uniqueZipName('pic', s) === 'pic (2)'; })());
    const flowFiles = [
      { name: 'a.jpg', data: Buffer.alloc(100, 1) },
      { name: 'b.jpg', data: Buffer.alloc(200, 2) },
      { name: 'a.jpg', data: Buffer.alloc(50, 3) },
    ];
    const ts = new TransformStream();
    const blobPromise = new Response(ts.readable, { headers: { 'Content-Type': 'application/zip' } }).blob();
    const zw = new zipLib.ZipWriter(ts.writable);
    const seenNames = new Set();
    for (const batch of zipHelpers.chunkFiles(flowFiles, 5)) {
      const blobs = batch.map((f) => new Blob([f.data]));
      for (let j = 0; j < batch.length; j++) {
        await zw.add(zipHelpers.uniqueZipName(batch[j].name, seenNames), new zipLib.BlobReader(blobs[j]), { level: 0 });
      }
    }
    await zw.close();
    const flowBlob = await blobPromise;
    const flowBytes = new Uint8Array(await flowBlob.arrayBuffer());
    check('client ZIP flow produces a valid zip (PK magic)', flowBytes[0] === 0x50 && flowBytes[1] === 0x4b);
    const zr = new zipLib.ZipReader(new zipLib.BlobReader(flowBlob));
    const flowEntries = await zr.getEntries();
    check('client ZIP flow stores all entries uncompressed with deduped names', flowEntries.length === 3 && flowEntries.every((e) => e.compressionMethod === 0) && flowEntries[2].filename === 'a (2).jpg', flowEntries.map((e) => e.filename).join(','));
    let flowOk = true;
    for (let i = 0; i < flowEntries.length; i++) {
      const data = await flowEntries[i].getData(new zipLib.Uint8ArrayWriter());
      if (!Buffer.from(data).equals(flowFiles[i].data)) flowOk = false;
    }
    check('client ZIP flow round-trips every photo byte-for-byte', flowOk);
    await zr.close();
  }
  // Live: the parallel HEAD path must still refuse a short ZIP when a
  // photo is missing from storage. Dedicated gallery so nothing else
  // depends on its files: upload one photo, delete it from disk, ZIP.
  r = await json('POST', '/api/galleries', { title: 'فرح ناقص', password: 'abcd', expiresInDays: 30 }, token1);
  const missGal = await r.json();
  const upMiss = await uploadPhotos(missGal.id, token1, [pic('photo-missing.jpg', 2)]);
  check('missing-file fixture gallery uploads (201)', upMiss.status === 201);
  r = await json('POST', `/api/g/${missGal.code}/unlock`, { password: 'abcd' });
  const missToken = (await r.json()).token;
  for (const f of storeFiles(missGal.id)) fs.rmSync(path.join(storeDir(missGal.id), f), { force: true });
  r = await fetch(`${BASE}/api/g/${missGal.code}/zip?token=${encodeURIComponent(missToken)}`);
  const missBody = await r.json().catch(() => ({}));
  check('ZIP with a missing photo rejected (409 + missing name)', r.status === 409 && Array.isArray(missBody.missing) && missBody.missing.includes('photo-missing.jpg'), JSON.stringify(missBody));

  // --- owner ZIP + per-gallery stats (detail page rail) ---
  // The main gallery has 3 files and was unlocked + ZIP-downloaded
  // above, so opens >= 1 and zips >= 1 are real counts, not fixtures.
  r = await fetch(`${BASE}/api/galleries/${gid}/zip`, { headers: { Authorization: `Bearer ${token1}` } });
  const ownerZipBuf = Buffer.from(await r.arrayBuffer());
  check('owner ZIP download (200, PK magic, 3 files)', r.status === 200 && ownerZipBuf.subarray(0, 2).toString() === 'PK' && r.headers.get('x-file-count') === '3', `bytes=${ownerZipBuf.length}`);
  r = await fetch(`${BASE}/api/galleries/${gid}/zip`);
  check('owner ZIP without auth rejected (401)', r.status === 401);
  r = await fetch(`${BASE}/api/galleries/${gid}/zip`, { headers: { Authorization: `Bearer ${token2}` } });
  check('owner ZIP for another photographer rejected (403)', r.status === 403);
  r = await json('GET', `/api/galleries/${gid}/stats`, undefined, token1);
  const galStats = await r.json();
  check('gallery stats are real counts (opens >= 1, zips >= 1)', r.status === 200 && typeof galStats.opens === 'number' && galStats.opens >= 1 && typeof galStats.zips === 'number' && galStats.zips >= 1 && typeof galStats.downloads === 'number' && typeof galStats.opensMonth === 'number', JSON.stringify(galStats));
  r = await json('GET', `/api/galleries/${gid}/stats`, undefined, token2);
  check('gallery stats for another photographer rejected (403)', r.status === 403);

  // --- gallery rail: sharing + downloads + AI + design + analytics (2026-12-07) ---
  // Settings round-trip on the main gallery (3 photos, client token gToken).
  r = await json('PATCH', `/api/galleries/${gid}`, { show_event_date: false, show_snippets: true, allow_downloads: false, cover_style: 'magazine', theme: 'ink', grid_style: { direction: 'horizontal', size: 'large', spacing: 'large' } }, token1);
  const railPatched = await r.json();
  check('rail settings PATCH round-trips (200 + settings + cover/theme/grid)', r.status === 200 && railPatched.settings && railPatched.settings.show_snippets === true && railPatched.settings.allow_downloads === false && railPatched.settings.cover_style === 'magazine' && railPatched.settings.theme === 'ink' && railPatched.settings.grid_style.direction === 'horizontal' && railPatched.settings.grid_style.size === 'large', JSON.stringify(railPatched.settings));
  r = await json('PATCH', `/api/galleries/${gid}`, { cover_style: 'nope' }, token1);
  check('bad cover style rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${gid}`, { theme: 'nope' }, token1);
  check('bad theme rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${gid}`, { download_quality: 'web9999' }, token1);
  check('bad download quality rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${gid}`, { download_pin: '12' }, token1);
  check('bad download PIN rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${gid}`, { grid_style: { direction: 'diagonal' } }, token1);
  check('bad grid direction rejected (400)', r.status === 400);
  // Downloads off: the client token can no longer download.
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[0]}?token=` + gToken);
  check('downloads off: client file download rejected (403)', r.status === 403, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code}/zip?token=` + gToken);
  check('downloads off: client ZIP rejected (403)', r.status === 403, `got ${r.status}`);
  // Web quality: re-enable downloads, then a real 2000x1200 photo in a
  // dedicated gallery serves at 1080px wide and smaller than the original.
  r = await json('PATCH', `/api/galleries/${gid}`, { allow_downloads: true }, token1);
  check('downloads re-enabled (200)', r.status === 200);
  r = await json('POST', '/api/galleries', { title: 'web-gallery', password: 'abcd', expiresInDays: 30 }, token1);
  const webGal = await r.json();
  const upWeb = await uploadPhotos(webGal.id, token1, [{ name: 'big-web.jpg', type: 'image/jpeg', buf: bigPhoto }]);
  check('web-quality fixture gallery uploads (201)', upWeb.status === 201 && upWeb.body.added.length === 1);
  const webFileId = upWeb.body.added[0].id;
  r = await json('POST', `/api/g/${webGal.code}/unlock`, { password: 'abcd' });
  const webUn = await r.json();
  check('web-quality fixture unlocks (200)', r.status === 200 && !!webUn.token);
  r = await json('PATCH', `/api/galleries/${webGal.id}`, { download_quality: 'web1080' }, token1);
  check('web quality set (200)', r.status === 200);
  r = await fetch(`${BASE}/api/g/${webGal.code}/file/${webFileId}?token=` + webUn.token);
  const webBuf = Buffer.from(await r.arrayBuffer());
  const webMeta = await sharp(webBuf).metadata();
  check('web1080 download is a smaller JPEG (200, image/jpeg, 1080px wide)', r.status === 200 && (r.headers.get('content-type') || '').includes('image/jpeg') && webMeta.width === 1080 && webBuf.length < bigPhoto.length, `status=${r.status} bytes=${webBuf.length} orig=${bigPhoto.length} w=${webMeta.width}`);
  r = await fetch(`${BASE}/api/g/${webGal.code}/zip?token=` + webUn.token);
  const webZipBuf = Buffer.from(await r.arrayBuffer());
  check('web-quality ZIP (200, PK magic, 1 file)', r.status === 200 && webZipBuf.subarray(0, 2).toString() === 'PK' && r.headers.get('x-file-count') === '1', `bytes=${webZipBuf.length}`);
  r = await json('PATCH', `/api/galleries/${webGal.id}`, { download_quality: 'original' }, token1);
  check('web quality cleared back to original (200)', r.status === 200);
  // Guest password: a guest unlocks as level guest (view, no downloads).
  r = await json('PATCH', `/api/galleries/${gid}`, { guest_password: 'guest99' }, token1);
  check('guest password set (200)', r.status === 200);
  r = await json('POST', `/api/g/${code}/unlock`, { password: 'guest99' });
  const guestUn = await r.json();
  check('guest password unlocks as level guest (200 + level)', r.status === 200 && guestUn.level === 'guest' && !!guestUn.token, `level=${guestUn.level}`);
  const guestToken = guestUn.token;
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[0]}?token=` + guestToken);
  check('guest cannot download without a PIN (403)', r.status === 403, `got ${r.status}`);
  // Download PIN: guests need it per kind; clients only when pin_for_client.
  r = await json('PATCH', `/api/galleries/${gid}`, { download_pin_enabled: true, download_pin: '9416', pin_for_zip: true, pin_for_single: true, pin_for_client: false }, token1);
  const pinPatched = await r.json();
  check('download PIN set (200 + PIN returned)', r.status === 200 && pinPatched.download_pin === '9416', `pin=${pinPatched.download_pin}`);
  r = await fetch(`${BASE}/api/g/${code}/zip?token=` + guestToken);
  check('guest ZIP without PIN rejected (403)', r.status === 403, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code}/zip?token=` + guestToken + '&pin=0000');
  check('guest ZIP with wrong PIN rejected (403)', r.status === 403, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code}/zip?token=` + guestToken + '&pin=9416');
  const guestZipBuf = Buffer.from(await r.arrayBuffer());
  check('guest ZIP with the PIN works (200, PK magic)', r.status === 200 && guestZipBuf.subarray(0, 2).toString() === 'PK', `bytes=${guestZipBuf.length}`);
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[0]}?token=` + guestToken + '&pin=9416');
  check('guest single download with the PIN works (200)', r.status === 200, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code}/download-check?token=` + guestToken + '&kind=zip&pin=0000&ref=rail-check-1');
  check('download-check with wrong PIN rejected for a guest (403)', r.status === 403, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code}/download-check?token=` + guestToken + '&kind=zip&pin=9416&ref=rail-check-1');
  const checkOk = await r.json();
  check('download-check with the right PIN is ok (200 + remaining null when no limit)', r.status === 200 && checkOk.ok === true && checkOk.remaining === null, JSON.stringify(checkOk));
  r = await fetch(`${BASE}/api/g/${code}/zip?token=` + gToken);
  check('client ZIP without PIN works while pin_for_client is off (200)', r.status === 200, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${gid}`, { pin_for_client: true }, token1);
  check('pin_for_client on (200)', r.status === 200);
  r = await fetch(`${BASE}/api/g/${code}/zip?token=` + gToken);
  check('client ZIP without PIN rejected once pin_for_client is on (403)', r.status === 403, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code}/zip?token=` + gToken + '&pin=9416');
  check('client ZIP with the PIN works (200)', r.status === 200, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${gid}`, { download_pin_enabled: false, pin_for_client: false }, token1);
  check('PIN disabled again (200)', r.status === 200);
  r = await fetch(`${BASE}/api/g/${code}/zip?token=` + gToken);
  check('client ZIP without PIN works again once the PIN is off (200)', r.status === 200, `got ${r.status}`);
  // Download limit: 1 download per client ref, then the gate closes.
  r = await json('PATCH', `/api/galleries/${gid}`, { download_limit_enabled: true, download_limit: 1 }, token1);
  check('download limit set (200)', r.status === 200);
  r = await fetch(`${BASE}/api/g/${code}/download-check?token=` + gToken + '&kind=single&ref=rail-limit-1');
  const limitCheck1 = await r.json();
  check('download-check before the limit is ok with remaining 1', r.status === 200 && limitCheck1.ok === true && limitCheck1.remaining === 1, JSON.stringify(limitCheck1));
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[0]}?token=` + gToken + '&ref=rail-limit-1');
  check('first download inside the limit works (200)', r.status === 200, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code}/download-check?token=` + gToken + '&kind=single&ref=rail-limit-1');
  check('download-check after the limit is spent is rejected (403)', r.status === 403, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code}/file/${fileIds[1]}?token=` + gToken + '&ref=rail-limit-1');
  check('second download for the same ref is rejected (403)', r.status === 403, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code}/download-check?token=` + gToken + '&kind=single&ref=rail-limit-2');
  const limitCheck2 = await r.json();
  check('a fresh client ref still has its own allowance (remaining 1)', r.status === 200 && limitCheck2.ok === true && limitCheck2.remaining === 1, JSON.stringify(limitCheck2));
  r = await json('PATCH', `/api/galleries/${gid}`, { download_limit_enabled: false }, token1);
  check('download limit disabled again (200)', r.status === 200);
  // Snippets: pick two photos, the public teaser lists them; max 6.
  r = await json('PATCH', `/api/galleries/${gid}/photos/${fileIds[0]}/snippet`, { snippet: true }, token1);
  check('snippet picked (200)', r.status === 200 && (await r.json()).snippet === true);
  r = await json('PATCH', `/api/galleries/${gid}/photos/${fileIds[1]}/snippet`, { snippet: true }, token1);
  check('second snippet picked (200)', r.status === 200);
  r = await fetch(`${BASE}/api/g/${code}/snippets`);
  const snips = await r.json();
  check('public snippets list (200, 2 teaser thumbs, no originals)', r.status === 200 && Array.isArray(snips.snippets) && snips.snippets.length === 2 && snips.snippets.every((s) => typeof s.url === 'string' && s.url.includes('/snippet/')), JSON.stringify(snips.snippets));
  r = await json('PATCH', `/api/galleries/${gid}/photos/${fileIds[0]}/snippet`, { snippet: true }, token2);
  check('cross-owner snippet change rejected (403)', r.status === 403);
  r = await json('POST', '/api/galleries', { title: 'فرح مقتطفات', password: 'abcd', expiresInDays: 30 }, token1);
  const snipGal = await r.json();
  const upSnip = await uploadPhotos(snipGal.id, token1, [1, 2, 3, 4, 5, 6, 7].map((n) => pic(`snip-${n}.jpg`, 1)));
  check('snippet fixture gallery uploads 7 photos (201)', upSnip.status === 201 && upSnip.body.added.length === 7);
  const snipIds = upSnip.body.added.map((f) => f.id);
  for (let i = 0; i < 6; i++) {
    r = await json('PATCH', `/api/galleries/${snipGal.id}/photos/${snipIds[i]}/snippet`, { snippet: true }, token1);
    if (r.status !== 200) break;
  }
  check('6 snippets allowed (all 200)', r.status === 200, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${snipGal.id}/photos/${snipIds[6]}/snippet`, { snippet: true }, token1);
  check('7th snippet rejected (400, max 6)', r.status === 400, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${snipGal.id}`, { show_snippets: true }, token1);
  check('snippets turned on for the fixture gallery (200)', r.status === 200);
  r = await fetch(`${BASE}/api/g/${snipGal.code}/snippets`);
  const snipList = await r.json();
  check('fixture snippets list (200, 6 teaser thumbs)', r.status === 200 && Array.isArray(snipList.snippets) && snipList.snippets.length === 6, JSON.stringify(snipList.snippets?.length));
  r = await fetch(`${BASE}/api/g/${snipGal.code}/snippet/${snipIds[0]}`);
  check('snippet thumb serves (200, image/jpeg)', r.status === 200 && (r.headers.get('content-type') || '').includes('image/jpeg'), `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${snipGal.code}/snippet/${snipIds[6]}`);
  check('a non-snippet photo is not served as a snippet (404)', r.status === 404, `got ${r.status}`);
  // AI index: descriptors never leave the server; matching is server-side.
  const desc128 = Array.from({ length: 128 }, (_, i) => (i % 10) / 10);
  const farDesc = Array.from({ length: 128 }, () => 0.99);
  r = await json('PATCH', `/api/galleries/${gid}`, { ai_search_enabled: true, face_login_enabled: true, ai_index: { faces: [{ id: 'p1', descriptor: desc128, fileIds: [fileIds[0]], repThumb: 'data:image/jpeg;base64,/9j/4AAQ', repFileId: fileIds[0] }], colors: { [fileIds[0]]: 'blue', [fileIds[1]]: 'green' } } }, token1);
  check('AI index saved (200)', r.status === 200);
  r = await json('GET', `/api/galleries/${gid}`, undefined, token1);
  const ownerDetail = await r.json();
  check('owner detail carries the AI index but never the descriptors', r.status === 200 && ownerDetail.ai_index && ownerDetail.ai_index.faces[0].descriptor === undefined && ownerDetail.ai_index.faces[0].repFileId === fileIds[0] && ownerDetail.ai_index.colors[String(fileIds[0])] === 'blue', JSON.stringify(ownerDetail.ai_index?.faces?.[0] || {}));
  r = await fetch(`${BASE}/api/g/${code}`);
  const pubMeta2 = await r.json();
  check('public meta carries the AI index (faces + colors) but never descriptors', r.status === 200 && pubMeta2.ai_index && pubMeta2.ai_index.faces[0].descriptor === undefined && pubMeta2.ai_index.faces[0].thumb === 'data:image/jpeg;base64,/9j/4AAQ' && pubMeta2.ai_index.colors[String(fileIds[1])] === 'green', JSON.stringify(pubMeta2.ai_index?.faces?.[0] || {}));
  r = await json('POST', `/api/g/${code}/face-search?token=` + gToken, { descriptor: desc128 });
  const faceHit = await r.json();
  check('face search matches the same descriptor (200, p1 + file)', r.status === 200 && faceHit.person_id === 'p1' && Array.isArray(faceHit.fileIds) && faceHit.fileIds[0] === fileIds[0], JSON.stringify(faceHit));
  r = await json('POST', `/api/g/${code}/face-search?token=` + gToken, { descriptor: farDesc });
  const faceMiss = await r.json();
  check('face search with a far descriptor finds nobody (empty)', r.status === 200 && faceMiss.person_id === null && faceMiss.fileIds.length === 0, JSON.stringify(faceMiss));
  r = await json('POST', `/api/g/${code}/unlock`, { face_descriptor: desc128 });
  const faceUn = await r.json();
  check('face login unlocks as level guest (200 + level)', r.status === 200 && faceUn.level === 'guest' && !!faceUn.token, `level=${faceUn.level}`);
  r = await json('POST', `/api/g/${code}/unlock`, { face_descriptor: farDesc });
  check('face login with an unknown face rejected (401)', r.status === 401, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${gid}`, { ai_search_enabled: false }, token1);
  check('AI search switched off (200)', r.status === 200);
  r = await json('POST', `/api/g/${code}/face-search?token=` + gToken, { descriptor: desc128 });
  const faceOff = await r.json();
  check('face search is empty while AI search is off', r.status === 200 && faceOff.person_id === null && faceOff.fileIds.length === 0, JSON.stringify(faceOff));
  r = await json('PATCH', `/api/galleries/${gid}`, { ai_search_enabled: true }, token1);
  check('AI search switched back on (200)', r.status === 200);
  // Analytics + share + photographers.
  r = await json('POST', `/api/g/${code}/share?token=` + gToken, { client_ref: 'rail-share-1' });
  check('share logs (200 + ok)', r.status === 200 && (await r.json()).ok === true);
  r = await json('GET', `/api/galleries/${gid}/analytics?tab=shares&days=all`, undefined, token1);
  const anShares = await r.json();
  check('analytics shares tab counts the share (totals.shares >= 1)', r.status === 200 && anShares.totals.shares >= 1 && anShares.rows.length >= 1, JSON.stringify(anShares.totals));
  r = await json('POST', `/api/g/${code}/unlock`, { password: 'client99', client_ref: 'rail-visitor-1' });
  check('unlock with a client ref logs the visitor (200)', r.status === 200 && !!(await r.json()).token);
  r = await json('GET', `/api/galleries/${gid}/analytics?tab=views&days=all`, undefined, token1);
  const anViews = await r.json();
  check('analytics views tab has real opens (visitors >= 1, views >= 1)', r.status === 200 && anViews.totals.visitors >= 1 && anViews.totals.views >= 1, JSON.stringify(anViews.totals));
  r = await json('GET', `/api/galleries/${gid}/analytics?tab=downloads&days=all`, undefined, token1);
  const anDl = await r.json();
  check('analytics downloads tab has real downloads (downloads >= 1)', r.status === 200 && anDl.totals.downloads >= 1, JSON.stringify(anDl.totals));
  r = await json('GET', `/api/galleries/${gid}/analytics?tab=favorites&days=all`, undefined, token1);
  const anFav = await r.json();
  check('analytics favorites tab works (totals.favorites is a number)', r.status === 200 && typeof anFav.totals.favorites === 'number', JSON.stringify(anFav.totals));
  r = await json('GET', `/api/galleries/${gid}/analytics?tab=views&days=7`, undefined, token1);
  check('analytics days filter works (7d, 200)', r.status === 200 && Array.isArray((await r.json()).rows));
  r = await json('GET', `/api/galleries/${gid}/analytics?tab=nope`, undefined, token1);
  const anBadTab = await r.json();
  check('analytics unknown tab falls back to views (200)', r.status === 200 && Array.isArray(anBadTab.rows), JSON.stringify(anBadTab.totals));
  r = await json('GET', `/api/galleries/${gid}/analytics?tab=views`, undefined, token2);
  check('analytics for another photographer rejected (403)', r.status === 403);
  r = await fetch(`${BASE}/api/photographers`);
  const photogs = await r.json();
  const mePhotog = (photogs.photographers || []).find((p) => p.name === 'المصور الأول');
  check('photographers list has the test photographer (real counts, no email)', r.status === 200 && mePhotog && mePhotog.galleries >= 1 && mePhotog.photos >= 1 && !('email' in mePhotog), JSON.stringify(mePhotog));
  // Restore the main gallery to its defaults so later sections see a
  // plain gallery (client password unchanged, guest password cleared).
  r = await json('PATCH', `/api/galleries/${gid}`, { show_event_date: true, show_snippets: false, allow_downloads: true, allow_zip: true, allow_single: true, download_quality: 'original', download_pin_enabled: false, download_limit_enabled: false, ai_search_enabled: false, face_login_enabled: false, guest_password: '', cover_style: 'classic', theme: 'cream', grid_style: { direction: 'vertical', size: 'normal', spacing: 'medium' } }, token1);
  check('rail settings restored to defaults (200)', r.status === 200 && (await r.json()).settings.cover_style === 'classic');
  r = await json('POST', `/api/g/${code}/unlock`, { password: 'guest99' });
  check('guest password is cleared after restore (401)', r.status === 401, `got ${r.status}`);

  // --- delete one photo ---
  r = await json('DELETE', `/api/galleries/${gid}/photos/${fileIds[2]}`, undefined, token1);
  const delPhoto = await r.json();
  check('delete photo (200, cloud verified)', r.status === 200 && delPhoto.ok === true && delPhoto.cloudDeleted === true, JSON.stringify(delPhoto));
  check('deleted photo file gone from storage', storeFiles(gid).length === 2);
  r = await json('GET', `/api/galleries/${gid}`, undefined, token1);
  check('detail now lists 2 files', (await r.json()).files.length === 2);

  // --- single-photo cloud delete that fails is REPORTED, not hidden ---
  // (test hook: marker file "throw" makes local-driver deletes throw).
  // B15: a failed verified cloud delete answers 502 and KEEPS the DB row
  // (the photo is not lost silently) — retry once the cloud works.
  fs.mkdirSync(path.join(DATA, 'shotak'), { recursive: true });
  fs.writeFileSync(FAIL_MARKER, 'throw');
  r = await json('DELETE', `/api/galleries/${gid}/photos/${fileIds[1]}`, undefined, token1);
  const delFail = await r.json();
  fs.rmSync(FAIL_MARKER, { force: true });
  check('B15 failed cloud photo delete answers 502 (not 200)', r.status === 502 && /cloud/.test(delFail.error || ''), JSON.stringify(delFail));
  check('B15 failed photo delete keeps the DB row',
    (await (await json('GET', `/api/galleries/${gid}`, undefined, token1)).json()).files.some((f) => f.id === fileIds[1]));
  // (Cleanup: delete the photo again with the cloud working, so later
  // counts stay as the suite expects.)
  r = await json('DELETE', `/api/galleries/${gid}/photos/${fileIds[1]}`, undefined, token1);
  check('B15 photo delete succeeds once the cloud works (200)', r.status === 200 && (await r.json()).ok === true, `got ${r.status}`);

  // ---- B1: public direct=1 serves a 1080 preview, never the original ----
  // (the live check is the updated 'B1 public direct=1…' check above;
  // the owner endpoint still streams the exact original bytes.)

  // ---- B7: public testimonials list strips client_ref ----
  r = await json('POST', `/api/g/${code}/testimonials`, { name: 'T', rating: 5, text: 'lovely!', client_ref: 'audit-ref-1', token: gToken });
  check('testimonial post for B7 (201)', r.status === 201, `got ${r.status}`);
  r = await json('GET', `/api/g/${code}/testimonials?token=${gToken}`);
  const pubTestiB7 = await r.json();
  check('B7 public testimonials list has no client_ref',
    r.status === 200 && !JSON.stringify(pubTestiB7).includes('audit-ref-1')
    && pubTestiB7.testimonials.every((t) => ['id', 'client_name', 'rating', 'text', 'created_at'].every((k) => k in t)),
    JSON.stringify(pubTestiB7).slice(0, 200));
  check('B7 public testimonials average/count kept', pubTestiB7.average === 5 && pubTestiB7.count >= 1);

  // ---- B5: OG shell for an unpublished gallery is the generic card ----
  r = await json('PATCH', `/api/galleries/${gid}`, { published: false }, token1);
  check('unpublish for B5 (200)', r.status === 200, `got ${r.status}`);
  {
    const og = await (await fetch(`${BASE}/g/${code}`)).text();
    check('B5 OG for unpublished gallery is the generic site card (no names/title/count)',
      og.includes('Shotak — سلّم صورك لعملائك بسهولة') && !og.includes('Sara') && !og.includes('Omar') && !og.includes('photos · Shotak'));
  }
  r = await json('PATCH', `/api/galleries/${gid}`, { published: true }, token1);

  // ---- B9: SVG uploads rejected ----
  r = await json('POST', `/api/galleries/${gid}/upload-urls`, { files: [{ name: 'x.svg', size: 10, type: 'image/svg+xml' }] }, token1);
  check('B9 svg upload-urls rejected (415)', r.status === 415, `got ${r.status}`);
  r = await json('POST', `/api/galleries/${gid}/upload-urls`, { files: [{ name: 'x.jpg', size: 10, type: 'image/svg+xml' }] }, token1);
  check('B9 svg content-type with image name rejected (415)', r.status === 415, `got ${r.status}`);

  // ---- B14: upload-confirm dedupe + parallel HEADs ----
  {
    const up = await uploadPhotos(gid, token1, [pic('dup-a.jpg', 2)]);
    check('B14 fixture upload (201, 1 added)', up.status === 201 && up.body.added.length === 1, JSON.stringify(up.body));
    // Re-confirm via a fresh upload-urls round-trip (the confirm response
    // does not echo the key, so mint a new one and confirm it twice):
    const rr = await json('POST', `/api/galleries/${gid}/upload-urls`, { files: [{ name: 'dup-b.jpg', size: pic('dup-b.jpg', 2).buf.length, type: 'image/jpeg' }] }, token1);
    const dupUrl = (await rr.json()).urls[0];
    await fetch(dupUrl.url, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: pic('dup-b.jpg', 2).buf });
    const c1r = await json('POST', `/api/galleries/${gid}/upload-confirm`, { keys: [dupUrl.key] }, token1);
    const c1b = await c1r.json().catch(() => ({}));
    const c2r = await json('POST', `/api/galleries/${gid}/upload-confirm`, { keys: [dupUrl.key] }, token1);
    const c2b = await c2r.json().catch(() => ({}));
    check('B14 re-confirm skips already-registered, adds nothing twice',
      c1r.status === 201 && c1b.added.length === 1
      && c2r.status === 201 && c2b.added.length === 0 && c2b.skipped[0]?.reason === 'already registered',
      JSON.stringify({ c1: c1b, c2: c2b }));
  }

  // ---- M1: JSON 404 + malformed JSON + body-too-large wording ----
  r = await json('GET', '/api/definitely-not-a-route');
  check('M1 unknown /api route answers JSON 404', r.status === 404 && (await r.json()).error === 'not found', `got ${r.status}`);
  {
    const bad = await fetch(`${BASE}/api/contact`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
    check('M1 malformed JSON answers 400', bad.status === 400, `got ${bad.status}`);
    const big = await fetch(`${BASE}/api/contact`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(3 * 1024 * 1024) }) });
    const bigBody = await big.json().catch(() => ({}));
    check('M1 oversized JSON body answers 413 mentioning 2 MB (not 25 MB photo)', big.status === 413 && /2 MB/.test(bigBody.error || ''), `got ${big.status} ${JSON.stringify(bigBody)}`);
  }

  // ---- M3: expiry extension ----
  r = await json('PATCH', `/api/galleries/${gid}`, { expiresInDays: 90 }, token1);
  {
    const b = await r.json();
    check('M3 expiresInDays 90 extends expiry ~90 days and returns it',
      r.status === 200 && b.expires_at && (new Date(b.expires_at).getTime() - Date.now()) > 89 * 86400e3, `got ${r.status} ${b.expires_at}`);
  }
  r = await json('PATCH', `/api/galleries/${gid}`, { expiresInDays: 14 }, token1);
  check('M3 expiresInDays 14 rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${gid}`, { expiresInDays: 'soon' }, token1);
  check('M3 expiresInDays "soon" rejected (400)', r.status === 400, `got ${r.status}`);

  // ---- M6: brute-force guard (default 20/min per IP+target) ----
  // Placed here deliberately: no later check unlocks this gallery code,
  // so the 429 window cannot leak into another check.
  {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await json('POST', `/api/g/${code}/unlock`, { password: 'wrong' })).status;
    check('M6 21 wrong unlocks on one gallery code -> 429', last === 429, `last=${last}`);
  }

  // --- cross-owner gallery delete rejected, owner delete works ---
  r = await json('DELETE', `/api/galleries/${gid}`, undefined, token2);
  check('cross-owner gallery delete rejected (403)', r.status === 403);
  r = await json('DELETE', `/api/galleries/${gid}`, undefined, token1);
  const admDelGal = await r.json();
  check('owner deletes gallery (200, cloud verified empty)', r.status === 200 && admDelGal.ok === true && admDelGal.cloudDeleted === true && admDelGal.remainingFiles === 0, JSON.stringify(admDelGal));
  check('deleted gallery files gone from storage', !fs.existsSync(storeDir(gid)));
  r = await fetch(`${BASE}/api/g/${code}`);
  check('deleted gallery is gone (404)', r.status === 404);

  // --- expiry (410) ---
  // A fresh short-lived gallery per check: the first 410 triggers a
  // background cleanup, so a second call on the same gallery may 404.
  r = await json('POST', '/api/galleries', { title: 'ينتهي بسرعة', password: 'abcd', expiresInHours: 0.001 }, token1);
  const short = await r.json();
  check('short-lived gallery created (201)', r.status === 201, `code=${short.code}`);
  await sleep(4500);
  r = await fetch(`${BASE}/api/g/${short.code}`);
  check('expired gallery meta (410 expired)', r.status === 410 && (await r.json()).error === 'expired', `got ${r.status}`);
  r = await json('POST', '/api/galleries', { title: 'ينتهي بسرعة ٢', password: 'abcd', expiresInHours: 0.001 }, token1);
  const shortB = await r.json();
  check('second short-lived gallery created (201)', r.status === 201, `code=${shortB.code}`);
  await sleep(4500);
  r = await json('POST', `/api/g/${shortB.code}/unlock`, { password: 'abcd' });
  check('expired gallery unlock (410 expired)', r.status === 410 && (await r.json()).error === 'expired', `got ${r.status}`);

  // --- auto-delete of expired galleries (cron + lazy cleanup) ---
  check('second server up for cron tests', await waitHealth2());
  const readJson = (name) => {
    try { return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8')); } catch { return []; }
  };
  // Cron auth: no CRON_SECRET on server2 -> 503; wrong/missing -> 401.
  r = await fetch(`${BASE2}/api/cron/cleanup`);
  check('cleanup without CRON_SECRET configured (503)', r.status === 503, `got ${r.status}`);
  r = await fetch(`${BASE}/api/cron/cleanup`);
  check('cleanup without secret rejected (401)', r.status === 401, `got ${r.status}`);
  r = await fetch(`${BASE}/api/cron/cleanup`, { headers: { 'Authorization': 'Bearer wrong-secret' } });
  check('cleanup with wrong secret rejected (401)', r.status === 401, `got ${r.status}`);
  // The one-time R2 CORS fix endpoint was REMOVED (Dec 2026): the
  // app's R2 token has no PutBucketCors permission, so it could never
  // succeed live — uploads rely on the same-origin fallback instead.
  r = await fetch(`${BASE}/api/admin/fix-r2-cors`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  check('fix-r2-cors endpoint is gone (404)', r.status === 404, `got ${r.status}`);

  // Expired gallery with files + an open event + a favorite + a testimonial.
  r = await json('POST', '/api/galleries', { title: 'ينتهي ويتمسح', password: 'abcd', expiresInHours: 0.001 }, token1);
  const g3 = await r.json();
  check('cleanup gallery created (201)', r.status === 201);
  const up3 = await uploadPhotos(g3.id, token1, [pic('c1.jpg', 3), pic('c2.jpg', 2)]);
  check('cleanup gallery has 2 photos', up3.status === 201 && up3.body.added.length === 2);
  r = await json('POST', `/api/g/${g3.code}/unlock`, { password: 'abcd', client_ref: 'cleanupClient' });
  const un3 = await r.json();
  check('cleanup gallery unlocks before expiry (200)', r.status === 200 && !!un3.token);
  await json('POST', `/api/g/${g3.code}/favorites?token=${encodeURIComponent(un3.token)}`, { file_id: up3.body.added[0].id, client_ref: 'cleanupClient' });
  await json('POST', `/api/g/${g3.code}/testimonials?token=${encodeURIComponent(un3.token)}`, { text: 'شغل جميل', rating: 5, client_ref: 'cleanupClient' });
  await sleep(4500);

  // Upload batch cap: at most 200 files per batch (enforced at URL issuance).
  r = await json('POST', '/api/galleries', { title: 'سقف الرفع', password: 'abcd', expiresInDays: 30 }, token1);
  const capG = await r.json();
  check('cap-test gallery created (201)', r.status === 201);
  // First give the cap gallery 2 real photos (so the later cleanup check
  // has files to verify the gallery was left untouched).
  const capUp = await uploadPhotos(capG.id, token1, [pic('cap-1.jpg', 2), pic('cap-2.jpg', 2)]);
  check('cap-test gallery has 2 photos', capUp.status === 201 && capUp.body.added.length === 2);
  const tooMany = Array.from({ length: 201 }, (_, i) => ({ name: `big-${i}.jpg`, size: 10, type: 'image/jpeg' }));
  r = await json('POST', `/api/galleries/${capG.id}/upload-urls`, { files: tooMany }, token1);
  check('201 photos in one batch rejected (400, max 200)', r.status === 400, `got ${r.status}`);
  const okFiles = Array.from({ length: 200 }, (_, i) => ({ name: `ok-${i}.jpg`, size: 10, type: 'image/jpeg' }));
  r = await json('POST', `/api/galleries/${capG.id}/upload-urls`, { files: okFiles }, token1);
  const okUrls = await r.json();
  check('200 photos in one batch accepted (200 urls)', r.status === 200 && okUrls.urls.length === 200, `got ${r.status}`);

  // The cron deletes the expired gallery (files + rows, incl. the
  // favorites/events/testimonials cascade) and leaves live ones alone.
  r = await fetch(`${BASE}/api/cron/cleanup`, { headers: { 'Authorization': 'Bearer test-cron-secret' } });
  const clean = await r.json();
  check('cleanup deletes the expired gallery (200, counts)', r.status === 200 && clean.deletedGalleries >= 1 && clean.deletedFiles === 2 && clean.deleted.includes(g3.id) && Array.isArray(clean.pendingCloudDelete) && clean.pendingCloudDelete.length === 0, JSON.stringify(clean));
  r = await fetch(`${BASE}/api/g/${g3.code}`);
  check('cleaned gallery is gone (404)', r.status === 404);
  r = await json('GET', `/api/galleries/${g3.id}`, undefined, token1);
  check('cleaned gallery detail gone (404)', r.status === 404);
  check('cleaned gallery rows gone (files + favorites + events + testimonials)',
    !readJson('galleries.json').some((g) => g.id === g3.id)
    && !readJson('gallery_files.json').some((f) => f.gallery_id === g3.id)
    && !readJson('gallery_favorites.json').some((x) => x.gallery_id === g3.id)
    && !readJson('gallery_events.json').some((x) => x.gallery_id === g3.id)
    && !readJson('gallery_testimonials.json').some((x) => x.gallery_id === g3.id));
  check('cleaned gallery files gone from storage', !fs.existsSync(storeDir(g3.id)));
  r = await json('GET', `/api/galleries/${capG.id}`, undefined, token1);
  check('non-expired gallery untouched by cleanup (200, 2 files)', r.status === 200 && (await r.json()).files.length === 2);
  r = await fetch(`${BASE}/api/cron/cleanup`, { headers: { 'Authorization': 'Bearer test-cron-secret' } });
  const clean2 = await r.json();
  check('second cleanup run deletes nothing', r.status === 200 && clean2.deletedGalleries === 0 && clean2.deletedFiles === 0 && clean2.deleted.length === 0 && clean2.pendingCloudDelete.length === 0, JSON.stringify(clean2));

  // --- cron cloud-delete failure: gallery is KEPT + listed pending ---
  // (test hook: marker "noop" makes local-driver deletes silently do
  // nothing — the delete claims success, verification catches it).
  r = await json('POST', '/api/galleries', { title: 'سحابته بتفشل', password: 'abcd', expiresInHours: 0.001 }, token1);
  const g5 = await r.json();
  check('failing-cleanup gallery created (201)', r.status === 201);
  const up5 = await uploadPhotos(g5.id, token1, [pic('f1.jpg', 2), pic('f2.jpg', 2)]);
  check('failing-cleanup gallery has 2 photos', up5.status === 201 && up5.body.added.length === 2);
  await sleep(4500);
  fs.mkdirSync(path.join(DATA, 'shotak'), { recursive: true });
  fs.writeFileSync(FAIL_MARKER, 'noop');
  r = await fetch(`${BASE}/api/cron/cleanup`, { headers: { 'Authorization': 'Bearer test-cron-secret' } });
  const cleanFail = await r.json();
  fs.rmSync(FAIL_MARKER, { force: true });
  check('cron keeps a gallery whose cloud delete failed (pendingCloudDelete)', r.status === 200 && cleanFail.pendingCloudDelete.some((p) => p.id === g5.id && p.remainingFiles === 2) && !cleanFail.deleted.includes(g5.id), JSON.stringify(cleanFail));
  r = await json('GET', `/api/galleries/${g5.id}`, undefined, token1);
  check('failed-cleanup gallery rows kept (200, 2 files)', r.status === 200 && (await r.json()).files.length === 2);
  check('failed-cleanup gallery files still on disk', storeFiles(g5.id).length === 2);
  r = await fetch(`${BASE}/api/cron/cleanup`, { headers: { 'Authorization': 'Bearer test-cron-secret' } });
  const cleanRetry = await r.json();
  check('next cron run deletes the gallery once the cloud works again', r.status === 200 && cleanRetry.deleted.includes(g5.id) && !cleanRetry.pendingCloudDelete.some((p) => p.id === g5.id), JSON.stringify(cleanRetry));
  r = await fetch(`${BASE}/api/g/${g5.code}`);
  check('retried gallery is gone (404)', r.status === 404);
  check('retried gallery files gone from storage', !fs.existsSync(storeDir(g5.id)));

  // Lazy cleanup: accessing an expired gallery returns 404 and the
  // gallery is deleted in the background.
  r = await json('POST', '/api/galleries', { title: 'ينتهي لوحده', password: 'abcd', expiresInHours: 0.001 }, token1);
  const g4 = await r.json();
  check('lazy-cleanup gallery created (201)', r.status === 201);
  const up4 = await uploadPhotos(g4.id, token1, [pic('l1.jpg', 2)]);
  check('lazy-cleanup gallery has 1 photo', up4.status === 201 && up4.body.added.length === 1);
  await sleep(4500);
  r = await json('POST', `/api/g/${g4.code}/unlock`, { password: 'abcd' });
  check('expired gallery unlock returns 410 (and cleans up)', r.status === 410 && (await r.json()).error === 'expired', `got ${r.status}`);
  await sleep(1000); // background cleanup finishes
  check('lazy-cleaned gallery rows gone',
    !readJson('galleries.json').some((g) => g.id === g4.id)
    && !readJson('gallery_files.json').some((f) => f.gallery_id === g4.id));
  check('lazy-cleaned gallery files gone from storage', !fs.existsSync(storeDir(g4.id)));

  // --- static pages ---
  r = await fetch(`${BASE}/`);
  check('landing page serves (200)', r.status === 200);
  r = await fetch(`${BASE}/about`);
  check('about page serves (200)', r.status === 200);

  // ---- static-pages audit fixes (2026-12-08): M5 links, P2 meta/copy, P3 index ----
  const staticAuditPages = [
    { path: '/about', file: 'about.html', url: 'https://shotak.codersapp.site/about', desc: 'عن Shotak — موقع تسليم الصور للمصورين: المعرض بيوصل لعميلك بلينك وباسورد، والصور الأصلية بجودتها الكاملة.', title: 'عن Shotak — Shotak' },
    { path: '/privacy', file: 'privacy.html', url: 'https://shotak.codersapp.site/privacy', desc: 'سياسة خصوصية Shotak: إيه البيانات اللي بنجمعها، ومين يشوف صورك، وقد إيه بنحتفظ بيها.', title: 'سياسة الخصوصية — Shotak' },
    { path: '/terms', file: 'terms.html', url: 'https://shotak.codersapp.site/terms', desc: 'شروط استخدام Shotak: استخدامك للموقع، وحسابك، والمعارض والصور، وحدود الخدمة.', title: 'شروط الاستخدام — Shotak' },
  ];
  for (const p of staticAuditPages) {
    const html = fs.readFileSync(new URL('../public/' + p.file, import.meta.url), 'utf8');
    // M5: static pages link home with href="/" — no fragment-only "#/" links.
    check(`${p.path} brand + nav + back links use href="/" (no "#/")`, html.includes('class="brand" href="/"') && html.includes('<a href="/" data-i18n="nav_home">') && html.includes('<a href="/" data-i18n="back">') && !html.includes('href="#/"'));
    // P2: meta description, OG tags (logo image + own URL), canonical, favicon.
    check(`${p.path} has meta description`, html.includes('<meta name="description" content="' + p.desc + '">'));
    check(`${p.path} has OG tags (title + description + logo image + url)`, html.includes('<meta property="og:title" content="' + p.title + '">') && html.includes('<meta property="og:description" content="' + p.desc + '">') && html.includes('<meta property="og:image" content="https://shotak.codersapp.site/api/site-logo.png">') && html.includes('<meta property="og:url" content="' + p.url + '">'));
    check(`${p.path} has canonical + favicon`, html.includes('<link rel="canonical" href="' + p.url + '">') && html.includes('<link rel="icon" href="/api/site-logo.png">'));
    // P2: no banned words/hex in the static pages either.
    check(`${p.path} has no banned words/hex`, !/gold/i.test(html) && !/violet|pink/i.test(html) && !/#d4af37|#f5d67b|#9a7b1e|#6b5712|#2b2413/i.test(html));
    // P2: footer carries the canonical tagline (AR + EN dict).
    check(`${p.path} footer uses the canonical tagline`, html.includes('Shotak — سلّم صورك لعملائك بسهولة') && html.includes('Shotak — Deliver your photos to your clients, easily'));
  }
  // P2 copy (AR + EN dicts): honest third parties, face/client_ref/
  // testimonials/analytics passage, localStorage correction, auto-delete,
  // 10 GB free storage, updated date 8 December 2026.
  const privacyHtml = fs.readFileSync(new URL('../public/privacy.html', import.meta.url), 'utf8');
  check('privacy names its third-party providers (Google/Facebook auth, Supabase, R2, Google Fonts)', privacyHtml.includes('جوجل وفيسبوك لو دخلت بحسابهم، وSupabase لقاعدة البيانات، وCloudflare R2 للتخزين السحابي') && privacyHtml.includes('Google and Facebook if you sign in with their accounts, Supabase for the database, Cloudflare R2 for the cloud storage') && !privacyHtml.includes('مش بنبيع أو نشارك بياناتك مع أي طرف تالت') && !privacyHtml.includes('do not sell or share your data with any third party'));
  check('privacy covers face descriptors + client_ref + public testimonials + analytics events', privacyHtml.includes('وصف رقمي مختصر لكل وجه') && privacyHtml.includes('معرّف عشوائي بيتخزن في متصفحه') && privacyHtml.includes('رأيك واسمك ممكن يظهروا علناً على صفحة المصور') && privacyHtml.includes('بنسجّل أحداث بسيطة زي فتح المعرض والتحميل') && privacyHtml.includes('short numeric description of each face') && privacyHtml.includes('random identifier stored in their browser') && privacyHtml.includes('your opinion and name may appear publicly') && privacyHtml.includes('we record simple events like opening a gallery or downloading'));
  check('privacy localStorage covers sign-in + gallery token + visitor id', privacyHtml.includes('عشان يحفظ توكن دخول المعرض ومعرّف الزائر بتاعك') && privacyHtml.includes('to store your gallery access token and your visitor identifier') && !privacyHtml.includes('عشان يفضل مسجل دخولك بس') && !privacyHtml.includes('only to keep you signed in'));
  check('privacy says expired galleries and photos are permanently deleted', privacyHtml.includes('المعرض وصوره بيتمسحوا نهائياً بشكل تلقائي') && privacyHtml.includes('the gallery and its photos are permanently deleted automatically'));
  check('privacy last updated 8 December 2026', privacyHtml.includes('آخر تحديث: ٨ ديسمبر ٢٠٢٦') && privacyHtml.includes('Last updated: December 8, 2026'));
  const termsHtml = fs.readFileSync(new URL('../public/terms.html', import.meta.url), 'utf8');
  check('terms says expired galleries and photos are permanently deleted', termsHtml.includes('المعرض بيتقفل وبيتمسح هو وصوره نهائياً بشكل تلقائي') && termsHtml.includes('the gallery closes and is permanently deleted together with its photos'));
  check('terms last updated 8 December 2026', termsHtml.includes('آخر تحديث: ٨ ديسمبر ٢٠٢٦') && termsHtml.includes('Last updated: December 8, 2026'));
  const aboutHtml = fs.readFileSync(new URL('../public/about.html', import.meta.url), 'utf8');
  check('about states the 10 GB free storage (no "no limits on galleries")', aboutHtml.includes('والتخزين المجاني ١٠ جيجابايت مشتركة بين كل معارضك') && aboutHtml.includes('the free storage is 10 GB shared across all your galleries') && !aboutHtml.includes('مفيش حدود على عدد المعارض') && !aboutHtml.includes('no limits on the number of galleries'));
  // P3: index.html keeps "#/" (SPA) but has the canonical footer tagline
  // and twitter:card "summary" for the square logo.
  const indexHtmlPages = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  check('index keeps SPA brand link href="#/"', indexHtmlPages.includes('<a class="brand" href="#/">'));
  check('index footer tagline is the canonical tagline', indexHtmlPages.includes('<span id="ft-tag">Shotak — سلّم صورك لعملائك بسهولة</span>'));
  check('index twitter:card is summary (square logo)', indexHtmlPages.includes('<meta name="twitter:card" content="summary">') && !indexHtmlPages.includes('summary_large_image'));

  // --- static pages are bilingual (AR + EN, self-contained dictionaries) ---
  // Each page carries its own inline I18N dict + script that reads
  // localStorage 'shotak_lang' (same key as the SPA) and applies the
  // strings + lang/dir + <title>, with a toggle button in the header.
  const staticPages = [
    { path: '/about', en: ['About Shotak', 'The idea', 'What makes it different?', 'Full quality:', 'Your identity:', 'Is it free?', 'Back to home →'], ar: ['عن Shotak', 'الفكرة', 'إيه اللي يميزه؟'] },
    { path: '/privacy', en: ['Privacy Policy', 'The data we collect', 'Who sees your photos?', 'How long we keep data', 'Cookies', 'Back to home →'], ar: ['سياسة الخصوصية', 'البيانات اللي بنجمعها', 'مين يشوف صورك؟'] },
    { path: '/terms', en: ['Terms of Use', 'Using the site', 'Your account', 'Galleries and photos', 'Service limits', 'Back to home →'], ar: ['شروط الاستخدام', 'استخدامك للموقع', 'حسابك'] },
  ];
  const arabicReStatic = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
  for (const p of staticPages) {
    r = await fetch(`${BASE}${p.path}`);
    const html = await r.text();
    check(`${p.path} serves (200)`, r.status === 200);
    check(`${p.path} has EN translations (heading + body strings)`, p.en.every((s) => html.includes(s)), 'missing: ' + p.en.filter((s) => !html.includes(s)).join(', '));
    check(`${p.path} keeps the Arabic text`, p.ar.every((s) => html.includes(s)));
    check(`${p.path} has language toggle + persisted-lang script`, html.includes('id="lang-toggle"') && html.includes('class="lang-toggle"') && html.includes("var KEY = 'shotak_lang'") && html.includes('localStorage.getItem(KEY)') && html.includes('localStorage.setItem(KEY, lang)') && html.includes('data-i18n=') && html.includes("document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'"));
    // Parity: every key in the page's AR dictionary has a non-empty,
    // different EN value, and the EN dictionary contains no Arabic.
    const dictSrc = (html.match(/var I18N = \{[\s\S]*?\n  \};/) || [])[0] || '';
    const parseDictBlock = (lang) => {
      const m = dictSrc.match(new RegExp(lang + ': \\{([\\s\\S]*?)\\n    \\},?'));
      const out = {};
      if (!m) return out;
      const kv = /([A-Za-z0-9_]+):\s*'((?:[^'\\]|\\.)*)'/g;
      let kvMatch;
      while ((kvMatch = kv.exec(m[1]))) out[kvMatch[1]] = kvMatch[2];
      return out;
    };
    const arDict = parseDictBlock('ar');
    const enDict = parseDictBlock('en');
    const arKeys = Object.keys(arDict);
    const missingEn = arKeys.filter((k) => !(k in enDict));
    const emptyEn = arKeys.filter((k) => enDict[k] !== undefined && enDict[k].trim() === '');
    // Exception: 'brand' is the proper name 'Shotak' — identical in both
    // languages by design, so it is not a missing translation.
    const sameAsAr = arKeys.filter((k) => k !== 'brand' && enDict[k] !== undefined && enDict[k] === arDict[k]);
    check(`${p.path} dictionary parity: every AR key has a non-empty, different EN value`, arKeys.length > 0 && missingEn.length === 0 && emptyEn.length === 0 && sameAsAr.length === 0, `keys=${arKeys.length} missing=${missingEn.join(',')} empty=${emptyEn.join(',')} same=${sameAsAr.join(',')}`);
    check(`${p.path} EN dictionary has no Arabic text`, !arabicReStatic.test(JSON.stringify(enDict)));
  }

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
  const gCk = (r.headers.get('set-cookie') || '').split(';')[0];
  check('google start redirects to google with state', r.status === 302 && gLoc.startsWith('https://accounts.google.com/o/oauth2/v2/auth') && gLoc.includes('client_id=test-google-client-id'));
  const gState = new URL(gLoc).searchParams.get('state');
  r = await fetch(`${BASE}/api/auth/google/callback?code=testcode&state=${encodeURIComponent(gState)}`, { redirect: 'manual', headers: { Cookie: gCk } });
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
  const gCk2 = (r.headers.get('set-cookie') || '').split(';')[0];
  const gState2 = new URL(r.headers.get('location')).searchParams.get('state');
  r = await fetch(`${BASE}/api/auth/google/callback?code=testcode2&state=${encodeURIComponent(gState2)}`, { redirect: 'manual', headers: { Cookie: gCk2 } });
  check('google callback for existing email redirects to #/auth=', r.status === 302 && (r.headers.get('location') || '').startsWith('/#/auth='));
  check('existing-email oauth sign-in creates no duplicate', readPhotographers().filter((p) => p.email === 'oauth-google@example.com').length === 1);
  // Password sign-in of an OAuth-only account fails
  r = await json('POST', '/api/auth/signin', { email: 'oauth-google@example.com', password: 'whatever123' });
  check('password sign-in of oauth-only account rejected (401)', r.status === 401);
  // Bad state
  r = await fetch(`${BASE}/api/auth/google/callback?code=x&state=garbage`, { redirect: 'manual' });
  check('google callback with bad state redirects to auth-error', r.status === 302 && (r.headers.get('location') || '').includes('auth-error=bad-state'));

  // ---- B11: OAuth state nonce + browser-binding cookie ----
  // Unit (lib/oauth round-trip — the existing checks at ~1027-1032 still
  // pass unchanged with the new 3-part format):
  {
    const { createState, verifyState, getStateNonce } = await import('../lib/oauth.js');
    const st = createState('test-secret', 'google');
    check('B11 oauth state is exp.nonce.sig with a 32-hex nonce', st.split('.').length === 3 && getStateNonce(st) !== null);
    check('B11 oauth state verifies for its provider', verifyState(st, 'test-secret', 'google'));
    check('B11 old 2-part state rejected', !verifyState('1234567890.' + 'a'.repeat(64), 'test-secret', 'google'));
  }
  // HTTP: start sets the cookie; callback without it -> bad-state; with it
  // the state check passes (the stub exchange then decides the rest).
  {
    const s = await fetch(`${BASE}/api/auth/google`, { redirect: 'manual' });
    const ck = (s.headers.get('set-cookie') || '').split(';')[0];
    const st2 = new URL(s.headers.get('location')).searchParams.get('state');
    check('B11 oauth start sets HttpOnly SameSite=Lax nonce cookie', /shotak_oauth_google=/.test(s.headers.get('set-cookie') || '') && /HttpOnly/i.test(s.headers.get('set-cookie') || '') && /SameSite=Lax/i.test(s.headers.get('set-cookie') || ''));
    const noCk = await fetch(`${BASE}/api/auth/google/callback?code=testcode&state=${encodeURIComponent(st2)}`, { redirect: 'manual' });
    check('B11 callback without the nonce cookie -> bad-state', (noCk.headers.get('location') || '').includes('auth-error=bad-state'));
    const withCk = await fetch(`${BASE}/api/auth/google/callback?code=testcode&state=${encodeURIComponent(st2)}`, { redirect: 'manual', headers: { Cookie: ck } });
    check('B11 callback with the matching cookie passes the state check', withCk.status === 302 && (withCk.headers.get('location') || '').startsWith('/#/auth='));
  }

  // Facebook: start -> callback (new photographer)
  r = await fetch(`${BASE}/api/auth/facebook`, { redirect: 'manual' });
  const fLoc = r.headers.get('location') || '';
  const fCk = (r.headers.get('set-cookie') || '').split(';')[0];
  check('facebook start redirects to facebook dialog with state', r.status === 302 && fLoc.startsWith('https://www.facebook.com/v18.0/dialog/oauth') && fLoc.includes('client_id=test-fb-app-id'));
  const fState = new URL(fLoc).searchParams.get('state');
  r = await fetch(`${BASE}/api/auth/facebook/callback?code=fbcode&state=${encodeURIComponent(fState)}`, { redirect: 'manual', headers: { Cookie: fCk } });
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
  const fCk3 = (r.headers.get('set-cookie') || '').split(';')[0];
  const fState3 = new URL(r.headers.get('location')).searchParams.get('state');
  r = await fetch(`${BASE}/api/auth/facebook/callback?code=fbcode2&state=${encodeURIComponent(fState3)}`, { redirect: 'manual', headers: { Cookie: fCk3 } });
  check('facebook callback without email redirects to auth-error=no-email', r.status === 302 && (r.headers.get('location') || '').includes('auth-error=no-email'));
  stub.facebookEmail = 'oauth-fb@example.com';

  // --- favorites / activity / testimonials ---
  // Fresh gallery with 2 photos for the new features.
  r = await json('POST', '/api/galleries', { title: 'فرح التفاعلات', password: 'client77', expiresInDays: 30 }, token1);
  const g2 = await r.json();
  check('features gallery created (201)', r.status === 201);
  const gid2 = g2.id; const code2 = g2.code;
  const up2 = await uploadPhotos(gid2, token1, [pic('f1.jpg', 3), pic('f2.jpg', 2)]);
  check('features gallery has 2 photos', up2.status === 201 && up2.body.added.length === 2);
  const [fid1, fid2] = up2.body.added.map((f) => f.id);
  const CLIENT_A = 'clientA';
  const CLIENT_B = 'clientB';
  r = await json('POST', `/api/g/${code2}/unlock`, { password: 'client77', client_ref: CLIENT_A });
  const un2 = await r.json();
  check('features unlock (200, token)', r.status === 200 && !!un2.token);
  const tok2 = un2.token;

  // favorites: auth + validation
  r = await json('POST', `/api/g/${code2}/favorites`, { file_id: fid1, client_ref: CLIENT_A });
  check('favorite without token rejected (401)', r.status === 401);
  r = await json('POST', `/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}`, { file_id: fid1, client_ref: '' });
  check('favorite with empty client_ref rejected (400)', r.status === 400);
  r = await json('POST', `/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}`, { file_id: 999999, client_ref: CLIENT_A });
  check('favorite of unknown photo rejected (400)', r.status === 400);
  r = await json('POST', `/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}`, { file_id: fid1, client_ref: 'bad ref!' });
  check('favorite with invalid client_ref rejected (400)', r.status === 400);
  // toggle on
  r = await json('POST', `/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}`, { file_id: fid1, client_ref: CLIENT_A });
  let favBody = await r.json();
  check('favorite toggle on (200, favorited true, count 1)', r.status === 200 && favBody.favorited === true && favBody.count === 1);
  r = await fetch(`${BASE}/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}&client_ref=${CLIENT_A}`);
  let mine = await r.json();
  check('my favorites list the photo', r.status === 200 && mine.favorites.length === 1 && mine.favorites[0] === fid1);
  // second client favorites both photos — isolation between clients
  await json('POST', `/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}`, { file_id: fid1, client_ref: CLIENT_B });
  await json('POST', `/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}`, { file_id: fid2, client_ref: CLIENT_B });
  r = await fetch(`${BASE}/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}&client_ref=${CLIENT_B}`);
  mine = await r.json();
  check('second client favorites are isolated (2 photos)', mine.favorites.length === 2);
  r = await fetch(`${BASE}/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}&client_ref=${CLIENT_A}`);
  mine = await r.json();
  check('first client still sees only their 1 favorite', mine.favorites.length === 1);
  // owner summary
  r = await json('GET', `/api/galleries/${gid2}/favorites`, undefined, token1);
  const sum = await r.json();
  check('owner favorites summary (file1 count 2, file2 count 1)', r.status === 200 && sum.byFile.find((x) => x.file_id === fid1)?.count === 2 && sum.byFile.find((x) => x.file_id === fid2)?.count === 1, JSON.stringify(sum.byFile));
  check('owner favorites byClient lists both clients', sum.byClient.length === 2 && sum.byClient.find((c) => c.client_ref === CLIENT_B)?.file_ids.length === 2);
  r = await json('GET', `/api/galleries/${gid2}/favorites`, undefined, token2);
  check('cross-owner favorites summary rejected (403)', r.status === 403);
  // toggle off
  r = await json('POST', `/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}`, { file_id: fid1, client_ref: CLIENT_A });
  favBody = await r.json();
  check('favorite toggle off (200, favorited false, count 1)', r.status === 200 && favBody.favorited === false && favBody.count === 1);
  r = await fetch(`${BASE}/api/g/${code2}/favorites?token=${encodeURIComponent(tok2)}&client_ref=${CLIENT_A}`);
  mine = await r.json();
  check('my favorites empty after toggle off', mine.favorites.length === 0);

  // --- album picks (client's wedding-album selection, ✓) ---
  // Separate from favorites: its own list, its own per-client limit.
  // Own gallery, so its photos never disturb other blocks' file counts.
  const gACreate = await json('POST', '/api/galleries', { title: 'فرح الألبوم', password: 'album77', expires_in_days: 30 }, token1);
  const gABody = await gACreate.json();
  check('album-picks gallery created (201)', gACreate.status === 201 && gABody.id && gABody.code);
  const gidA = gABody.id;
  const codeA = gABody.code;
  const upA = await uploadPhotos(gidA, token1, [pic('a1.jpg', 2), pic('a2.jpg', 2), pic('a3.jpg', 2)]);
  check('album-picks gallery has 3 photos', upA.status === 201 && upA.body.added.length === 3);
  const [fidA1, fidA2, fidA3] = upA.body.added.map((f) => f.id);
  const unA = await json('POST', `/api/g/${codeA}/unlock`, { password: 'album77', client_ref: CLIENT_A });
  const unABody = await unA.json();
  check('album-picks gallery unlocks (200, token)', unA.status === 200 && unABody.token);
  const tokA = unABody.token;
  // auth + validation (mirror the favorites checks)
  r = await json('POST', `/api/g/${codeA}/album-picks`, { file_id: fidA1, client_ref: CLIENT_A });
  check('album pick without token rejected (401)', r.status === 401);
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA1, client_ref: '' });
  check('album pick with empty client_ref rejected (400)', r.status === 400);
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: 999999, client_ref: CLIENT_A });
  check('album pick of unknown photo rejected (400)', r.status === 400);
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA1, client_ref: 'bad ref!' });
  check('album pick with invalid client_ref rejected (400)', r.status === 400);
  // toggle on/off with no limit (null = unlimited)
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA1, client_ref: CLIENT_A });
  let pickBody = await r.json();
  check('album pick toggle on (200, picked true, count 1, limit null)', r.status === 200 && pickBody.picked === true && pickBody.count === 1 && pickBody.limit === null);
  r = await fetch(`${BASE}/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}&client_ref=${CLIENT_A}`);
  let myPicks = await r.json();
  check('my album picks list the photo (count 1, limit null)', r.status === 200 && myPicks.count === 1 && myPicks.limit === null && myPicks.picks.length === 1 && myPicks.picks[0] === fidA1);
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA1, client_ref: CLIENT_A });
  pickBody = await r.json();
  check('album pick toggle off (200, picked false, count 0)', r.status === 200 && pickBody.picked === false && pickBody.count === 0);
  // limit PATCH validation (owner only)
  r = await json('PATCH', `/api/galleries/${gidA}`, { album_pick_limit: 0 }, token1);
  check('album limit 0 rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${gidA}`, { album_pick_limit: 501 }, token1);
  check('album limit 501 rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${gidA}`, { album_pick_limit: 1.5 }, token1);
  check('album limit 1.5 rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${gidA}`, { album_pick_limit: 'abc' }, token1);
  check('album limit "abc" rejected (400)', r.status === 400);
  r = await json('PATCH', `/api/galleries/${gidA}`, { album_pick_limit: 2 }, token1);
  let limBody = await r.json();
  check('album limit 2 set (200)', r.status === 200 && limBody.album_pick_limit === 2);
  r = await json('GET', `/api/galleries/${gidA}`, undefined, token1);
  check('gallery detail carries album_pick_limit 2', (await r.json()).album_pick_limit === 2);
  r = await json('POST', `/api/g/${codeA}/unlock`, { password: 'album77', client_ref: CLIENT_A });
  check('unlock carries album_pick_limit 2', (await r.json()).album_pick_limit === 2);
  // limit enforcement: A picks 2, the 3rd is refused; B is unaffected
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA1, client_ref: CLIENT_A });
  check('album pick 1 of 2 (200, count 1, limit 2)', r.status === 200 && (await r.json()).count === 1);
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA2, client_ref: CLIENT_A });
  pickBody = await r.json();
  check('album pick 2 of 2 (200, count 2, limit 2)', r.status === 200 && pickBody.count === 2 && pickBody.limit === 2);
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA3, client_ref: CLIENT_A });
  pickBody = await r.json();
  check('album pick past the limit refused (400, album limit error)', r.status === 400 && String(pickBody.error || '').includes('album limit'), JSON.stringify(pickBody));
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA3, client_ref: CLIENT_B });
  pickBody = await r.json();
  check('other client picks under their own limit (200, count 1)', r.status === 200 && pickBody.picked === true && pickBody.count === 1);
  // removing a pick frees a slot for the same client
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA1, client_ref: CLIENT_A });
  pickBody = await r.json();
  check('album pick removed frees a slot (count 1)', r.status === 200 && pickBody.picked === false && pickBody.count === 1);
  r = await json('POST', `/api/g/${codeA}/album-picks?token=${encodeURIComponent(tokA)}`, { file_id: fidA3, client_ref: CLIENT_A });
  pickBody = await r.json();
  check('album pick after freeing a slot (200, count 2)', r.status === 200 && pickBody.picked === true && pickBody.count === 2);
  // owner list grouped by client
  r = await json('GET', `/api/galleries/${gidA}/album-picks`, undefined, token1);
  const pickSum = await r.json();
  check('owner album-picks list (limit 2, A has 2, B has 1)', r.status === 200 && pickSum.limit === 2 && pickSum.byClient.length === 2
    && pickSum.byClient.find((c) => c.client_ref === CLIENT_A)?.file_ids.length === 2
    && pickSum.byClient.find((c) => c.client_ref === CLIENT_B)?.file_ids.length === 1, JSON.stringify(pickSum.byClient));
  r = await json('GET', `/api/galleries/${gidA}/album-picks`, undefined, token2);
  check('cross-owner album-picks list rejected (403)', r.status === 403);
  // clearing the limit restores unlimited
  r = await json('PATCH', `/api/galleries/${gidA}`, { album_pick_limit: null }, token1);
  check('album limit cleared to null (200, unlimited)', r.status === 200 && (await r.json()).album_pick_limit === null);
  // client markers: check-circle top-left, counter + filter chip, dashboard section
  const clientJsAlbum = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  check('client has album-pick check button (data-pick, top-left)', clientJsAlbum.includes('data-pick=') && clientJsAlbum.includes('corner-btn tl pick-btn'));
  check('client has album counter + filter chip', clientJsAlbum.includes('pick-filter') && clientJsAlbum.includes('album-counter') && clientJsAlbum.includes('pub_album_filter'));
  check('client album-picks i18n (ar + en)', clientJsAlbum.includes('صور الألبوم') && clientJsAlbum.includes('Album photos') && clientJsAlbum.includes('pub_album_limit') && clientJsAlbum.includes('pub_no_picks'));
  check('dashboard has album-picks section + limit input', clientJsAlbum.includes('albumPicksSectionHtml') && clientJsAlbum.includes('album_pick_limit') && clientJsAlbum.includes('album-section'));
  const clientCssAlbum = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  check('css has top-left corner + picked check styles', clientCssAlbum.includes('.corner-btn.tl') && clientCssAlbum.includes('.pick-btn.on') && clientCssAlbum.includes('.album-counter'));

  // activity: unlock + download + zip are logged
  r = await fetch(`${BASE}/api/g/${code2}/file/${fid1}?token=${encodeURIComponent(tok2)}`);
  check('features file download (200)', r.status === 200);
  r = await fetch(`${BASE}/api/g/${code2}/zip?token=${encodeURIComponent(tok2)}`);
  check('features zip download (200)', r.status === 200);
  r = await json('GET', '/api/me/activity', undefined, token1);
  const act = await r.json();
  const act2 = act.events.filter((e) => e.gallery_title === 'فرح التفاعلات');
  const types2 = act2.map((e) => e.type);
  check('activity lists open/download/zip for the gallery', r.status === 200 && types2.includes('open') && types2.includes('download') && types2.includes('zip'), JSON.stringify(types2));
  check('activity download row carries the filename', act2.some((e) => e.type === 'download' && typeof e.filename === 'string' && e.filename.includes('f1')));
  check('activity open row carries the client_ref', act2.some((e) => e.type === 'open' && e.client_ref === CLIENT_A));
  // Monthly views: the dashboard's performance summary needs a real
  // count of gallery opens since the start of the current month —
  // the feed is capped at 50, so the count comes from the DB.
  check('activity returns the real monthly-views count (opens since month start)', r.status === 200 && typeof act.monthlyOpens === 'number' && act.monthlyOpens >= 1, `monthlyOpens=${act.monthlyOpens}`);
  r = await json('GET', '/api/me/activity');
  check('activity without token rejected (401)', r.status === 401);
  r = await json('GET', '/api/me/activity', undefined, token2);
  const actOther = await r.json();
  check('other photographer sees no events from my galleries', r.status === 200 && actOther.events.every((e) => e.gallery_title !== 'فرح التفاعلات'));

  // testimonials: validation
  r = await json('POST', `/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`, { text: '', client_ref: CLIENT_A });
  check('empty testimonial rejected (400)', r.status === 400);
  r = await json('POST', `/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`, { text: 'x'.repeat(501), client_ref: CLIENT_A });
  check('testimonial over 500 chars rejected (400)', r.status === 400);
  r = await json('POST', `/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`, { text: 'جميل', rating: 6, client_ref: CLIENT_A });
  check('rating 6 rejected (400)', r.status === 400);
  r = await json('POST', `/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`, { text: 'جميل', rating: 0, client_ref: CLIENT_A });
  check('rating 0 rejected (400)', r.status === 400);
  r = await json('POST', `/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`, { text: 'جميل', client_ref: '' });
  check('testimonial without client_ref rejected (400)', r.status === 400);
  r = await json('POST', `/api/g/${code2}/testimonials`, { text: 'جميل', client_ref: CLIENT_A });
  check('testimonial without token rejected (401)', r.status === 401);
  // create
  r = await json('POST', `/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`, { text: 'أحلى صور شفتها', rating: 5, name: 'أحمد', client_ref: CLIENT_A });
  let testi = await r.json();
  check('testimonial created (201)', r.status === 201 && testi.testimonial.text === 'أحلى صور شفتها' && testi.testimonial.rating === 5 && testi.testimonial.client_name === 'أحمد');
  // public landing endpoints: real stats + real opinions (no personal data)
  r = await json('GET', '/api/stats');
  const stats = await r.json();
  check('public stats (200, real gallery + photo counts)', r.status === 200 && stats.galleries >= 1 && stats.photos >= 1, JSON.stringify(stats));
  r = await fetch(`${BASE}/api/testimonials`);
  const pubTesti = await r.json();
  check('public testimonials (200, the real posted opinion, no client_ref leaked)', r.status === 200 && pubTesti.count >= 1 && pubTesti.testimonials.some((x) => x.text === 'أحلى صور شفتها' && x.rating === 5 && x.name === 'أحمد' && x.gallery) && !JSON.stringify(pubTesti).includes('client_ref'), JSON.stringify(pubTesti.testimonials?.[0] || {}));
  const tid = testi.testimonial.id;
  // upsert: same client posts again — same id, updated text
  r = await json('POST', `/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`, { text: 'تعديل: شغل ممتاز', rating: 4, client_ref: CLIENT_A });
  testi = await r.json();
  check('testimonial upsert keeps one row per client', r.status === 201 && testi.testimonial.id === tid && testi.testimonial.text === 'تعديل: شغل ممتاز' && testi.testimonial.rating === 4);
  // own testimonial fetch
  r = await fetch(`${BASE}/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}&client_ref=${CLIENT_A}`);
  const own = await r.json();
  check('own testimonial fetch returns the submitted row', r.status === 200 && own.testimonial && own.testimonial.id === tid);
  r = await fetch(`${BASE}/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}&client_ref=${CLIENT_B}`);
  const ownB = await r.json();
  check('client without testimonial gets null', r.status === 200 && ownB.testimonial === null);
  // owner list + delete
  r = await json('GET', `/api/galleries/${gid2}/testimonials`, undefined, token1);
  const tlist = await r.json();
  check('owner testimonials list (1 row)', r.status === 200 && tlist.testimonials.length === 1);
  r = await json('GET', `/api/galleries/${gid2}/testimonials`, undefined, token2);
  check('cross-owner testimonials list rejected (403)', r.status === 403);
  r = await json('DELETE', `/api/galleries/${gid2}/testimonials/${tid}`, undefined, token2);
  check('cross-owner testimonial delete rejected (403)', r.status === 403);
  r = await json('DELETE', `/api/galleries/${gid2}/testimonials/999999`, undefined, token1);
  check('delete of unknown testimonial rejected (404)', r.status === 404);
  r = await json('DELETE', `/api/galleries/${gid2}/testimonials/${tid}`, undefined, token1);
  check('owner deletes testimonial (200)', r.status === 200);
  r = await json('GET', `/api/galleries/${gid2}/testimonials`, undefined, token1);
  check('testimonials empty after delete', (await r.json()).testimonials.length === 0);
  r = await fetch(`${BASE}/api/testimonials`);
  check('public testimonials empty after the only opinion is deleted', r.status === 200 && (await r.json()).count === 0);

  // --- Pixells-inspired gallery: cover hero ---
  r = await json('GET', `/api/galleries/${gid2}`, undefined, token1);
  let det2 = await r.json();
  check('gallery detail starts with cover_file_id null', r.status === 200 && det2.cover_file_id === null, JSON.stringify({ cover: det2.cover_file_id }));
  r = await json('PATCH', `/api/galleries/${gid2}/cover`, { cover_file_id: fid1 }, token1);
  let coverBody = await r.json();
  check('owner sets cover photo (200)', r.status === 200 && coverBody.cover_file_id === fid1, JSON.stringify(coverBody));
  r = await json('GET', `/api/galleries/${gid2}`, undefined, token1);
  det2 = await r.json();
  check('detail shows the chosen cover', det2.cover_file_id === fid1);
  r = await json('PATCH', `/api/galleries/${gid2}/cover`, { cover_file_id: 999999 }, token1);
  check('cover of unknown photo rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('GET', `/api/galleries/${capG.id}`, undefined, token1);
  const capFirst = (await r.json()).files[0].id;
  r = await json('PATCH', `/api/galleries/${gid2}/cover`, { cover_file_id: capFirst }, token1);
  check('cover photo from another gallery rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${gid2}/cover`, { cover_file_id: fid1 }, token2);
  check('cross-owner cover set rejected (403)', r.status === 403, `got ${r.status}`);
  r = await json('POST', `/api/g/${code2}/unlock`, { password: 'client77' });
  const unCover = await r.json();
  check('unlock returns cover_file_id', r.status === 200 && unCover.cover_file_id === fid1, JSON.stringify({ cover: unCover.cover_file_id }));
  r = await fetch(`${BASE}/api/g/${code2}`);
  const metaCover = await r.json();
  check('public meta returns cover_file_id', r.status === 200 && metaCover.cover_file_id === fid1 && typeof metaCover.social_links === 'object', JSON.stringify({ cover: metaCover.cover_file_id }));
  r = await json('PATCH', `/api/galleries/${gid2}/cover`, { cover_file_id: null }, token1);
  coverBody = await r.json();
  check('owner clears cover (200, null)', r.status === 200 && coverBody.cover_file_id === null);
  // Default cover = first photo when none is set (client falls back).
  r = await json('PATCH', `/api/galleries/${gid2}/cover`, { cover_file_id: fid2 }, token1);
  check('cover set to second photo (200)', r.status === 200 && (await r.json()).cover_file_id === fid2);
  r = await json('DELETE', `/api/galleries/${gid2}/photos/${fid2}`, undefined, token1);
  check('cover photo deleted (200)', r.status === 200);
  r = await json('GET', `/api/galleries/${gid2}`, undefined, token1);
  det2 = await r.json();
  check('deleting the cover photo clears the cover (SET NULL)', det2.cover_file_id === null && det2.files.length === 1, JSON.stringify({ cover: det2.cover_file_id, files: det2.files.length }));

  // --- cover-photo upload flow (settings): upload a new photo, set it
  // as the cover, verify detail + unlock show it, then clear it ---
  const upCover = await uploadPhotos(gid2, token1, [pic('cover-new.jpg', 4)]);
  check('cover upload flow: upload-urls -> PUT -> confirm registers the photo', upCover.status === 201 && (upCover.body.added || []).length === 1, JSON.stringify(upCover.body));
  const coverNewId = (upCover.body.added || [])[0]?.id;
  r = await json('PATCH', `/api/galleries/${gid2}/cover`, { cover_file_id: coverNewId }, token1);
  check('uploaded photo set as cover (200)', r.status === 200 && (await r.json()).cover_file_id === coverNewId);
  r = await json('GET', `/api/galleries/${gid2}`, undefined, token1);
  det2 = await r.json();
  check('detail shows the uploaded cover (hero picks it)', det2.cover_file_id === coverNewId && det2.files.some((f) => f.id === coverNewId));
  r = await json('POST', `/api/g/${code2}/unlock`, { password: 'client77' });
  check('unlock returns the uploaded cover (hero shows it)', r.status === 200 && (await r.json()).cover_file_id === coverNewId);
  r = await json('PATCH', `/api/galleries/${gid2}/cover`, { cover_file_id: null }, token1);
  check('cover upload flow: removing the cover clears it (200, null)', r.status === 200 && (await r.json()).cover_file_id === null);

  // --- couple names + cover font ---
  r = await json('POST', '/api/galleries', { title: 'فرح تجريبي', password: 'pw1234', expiresInDays: 30, bride_name: 'Elle', groom_name: 'Matt' }, token1);
  const coupleG = await r.json();
  check('gallery created with bride & groom names (201)', r.status === 201 && coupleG.bride_name === 'Elle' && coupleG.groom_name === 'Matt' && coupleG.cover_font === 'Playfair Display', JSON.stringify(coupleG));
  r = await json('GET', `/api/galleries/${coupleG.id}`, undefined, token1);
  let detC = await r.json();
  check('detail returns couple names + default font', detC.bride_name === 'Elle' && detC.groom_name === 'Matt' && detC.cover_font === 'Playfair Display');
  r = await json('PATCH', `/api/galleries/${coupleG.id}`, { bride_name: 'Sara', groom_name: 'Omar' }, token1);
  let patchedC = await r.json();
  check('owner updates couple names (200)', r.status === 200 && patchedC.bride_name === 'Sara' && patchedC.groom_name === 'Omar', JSON.stringify(patchedC));
  r = await json('PATCH', `/api/galleries/${coupleG.id}`, { bride_name: 'x'.repeat(101) }, token1);
  check('couple name over 100 chars rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${coupleG.id}`, {}, token1);
  check('empty gallery PATCH rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${coupleG.id}`, { bride_name: 'Sara' }, token2);
  check('cross-owner gallery PATCH rejected (403)', r.status === 403, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${coupleG.id}/cover`, { cover_font: 'Not A Font' }, token1);
  check('unknown cover font rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('PATCH', `/api/galleries/${coupleG.id}/cover`, { cover_font: 'Great Vibes' }, token1);
  let fontBody = await r.json();
  check('owner sets cover font (200)', r.status === 200 && fontBody.cover_font === 'Great Vibes', JSON.stringify(fontBody));
  r = await json('GET', `/api/galleries/${coupleG.id}`, undefined, token1);
  detC = await r.json();
  check('detail shows the chosen font', detC.cover_font === 'Great Vibes');
  r = await json('PATCH', `/api/galleries/${coupleG.id}/cover`, { cover_font: 'Cinzel' }, token2);
  check('cross-owner cover font rejected (403)', r.status === 403, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${coupleG.code}`);
  const metaC = await r.json();
  check('public meta returns couple names + font', r.status === 200 && metaC.bride_name === 'Sara' && metaC.groom_name === 'Omar' && metaC.cover_font === 'Great Vibes', JSON.stringify({ bride: metaC.bride_name, groom: metaC.groom_name, font: metaC.cover_font }));
  r = await json('POST', `/api/g/${coupleG.code}/unlock`, { password: 'pw1234' });
  const unC = await r.json();
  check('unlock returns couple names + font', r.status === 200 && unC.bride_name === 'Sara' && unC.groom_name === 'Omar' && unC.cover_font === 'Great Vibes');
  r = await json('PATCH', `/api/galleries/${coupleG.id}`, { bride_name: '', groom_name: '' }, token1);
  patchedC = await r.json();
  check('clearing couple names (200, null)', r.status === 200 && patchedC.bride_name === null && patchedC.groom_name === null, JSON.stringify(patchedC));

  // --- photographer social links ---
  r = await json('PATCH', '/api/me', { instagram: '@studio', facebook: 'facebook.com/studio', tiktok: '', whatsapp: '+201001234567', website: 'studio.com' }, token1);
  let meSocial = await r.json();
  check('social links saved (200)', r.status === 200 && meSocial.photographer.social_links.instagram === '@studio' && meSocial.photographer.social_links.facebook === 'facebook.com/studio' && meSocial.photographer.social_links.whatsapp === '+201001234567' && meSocial.photographer.social_links.website === 'studio.com' && !('tiktok' in meSocial.photographer.social_links), JSON.stringify(meSocial.photographer.social_links));
  r = await json('GET', '/api/me', undefined, token1);
  meSocial = await r.json();
  check('me returns social_links', meSocial.photographer.social_links.instagram === '@studio');
  r = await json('PATCH', '/api/me', { instagram: 'has space' }, token1);
  check('social link with a space rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('PATCH', '/api/me', { instagram: 'x'.repeat(201) }, token1);
  check('social link over 200 chars rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('PATCH', '/api/me', {}, token1);
  check('empty PATCH rejected (400)', r.status === 400, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code2}`);
  const metaSocial = await r.json();
  check('public meta exposes social_links', r.status === 200 && metaSocial.social_links.instagram === '@studio', JSON.stringify(metaSocial.social_links));

  // --- public reviews / rating (reuses testimonials) ---
  r = await json('POST', `/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`, { text: 'رائع', rating: 5, name: 'أحمد', client_ref: CLIENT_A });
  check('review A submitted (201)', r.status === 201);
  r = await json('POST', `/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`, { text: 'جميل جدا', rating: 4, name: 'سارة', client_ref: CLIENT_B });
  check('review B submitted (201)', r.status === 201);
  r = await fetch(`${BASE}/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}`);
  const pubReviews = await r.json();
  check('public reviews list (count 2, average 4.5, newest first)', r.status === 200 && pubReviews.count === 2 && pubReviews.average === 4.5 && Array.isArray(pubReviews.testimonials) && pubReviews.testimonials.length === 2 && pubReviews.testimonials[0].client_name === 'سارة', JSON.stringify({ count: pubReviews.count, average: pubReviews.average }));
  r = await fetch(`${BASE}/api/g/${code2}/testimonials`);
  check('public reviews without token rejected (401)', r.status === 401, `got ${r.status}`);
  r = await fetch(`${BASE}/api/g/${code2}/testimonials?token=${encodeURIComponent(tok2)}&client_ref=${CLIENT_A}`);
  const ownA = await r.json();
  check('own testimonial still works with client_ref', r.status === 200 && ownA.testimonial && ownA.testimonial.text === 'رائع');

  // --- contact form ---
  r = await json('POST', '/api/contact', { name: '', email: 'a@b.co', message: 'hi' });
  check('contact without name rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('POST', '/api/contact', { name: 'Ali', email: 'not-an-email', message: 'hi' });
  check('contact with bad email rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('POST', '/api/contact', { name: 'Ali', email: 'a@b.co', message: '' });
  check('contact without message rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('POST', '/api/contact', { name: 'x'.repeat(101), email: 'a@b.co', message: 'hi' });
  check('contact with name over 100 chars rejected (400)', r.status === 400, `got ${r.status}`);
  r = await json('POST', '/api/contact', { name: 'Ali', email: 'a@b.co', message: 'عايز أعرف الأسعار' });
  const contactBody = await r.json();
  check('contact message saved (201)', r.status === 201 && contactBody.ok === true, `got ${r.status}`);
  check('contact message stored in the database', readJson('contact_messages.json').some((m) => m.name === 'Ali' && m.email === 'a@b.co' && m.message === 'عايز أعرف الأسعار'));

  // client code markers (favorites + activity + story cards)
  const clientJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const clientCss = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  check('client has favorites UI (heart button + filter chip)', clientJs.includes('fav-btn') && clientJs.includes('المفضلة'));
  check('client has testimonial box (رأيك يهمنا + stars)', clientJs.includes('رأيك يهمنا') && clientJs.includes('stars-pick'));
  check('client has story card + canvas PNG download (1080x1920)', clientJs.includes('story-card') && clientJs.includes('تحميل كصورة') && clientJs.includes('1080') && clientJs.includes('1920'));
  check('client has activity section on the galleries page', clientJs.includes('آخر النشاطات') && clientJs.includes('اليوم'));
  // dashboard: Pixells-style sidebar layout (welcome + quick actions + summary)
  check('dashboard has sidebar layout (shell, side nav, user chip)', clientJs.includes('dash-shell') && clientJs.includes('dash-side') && clientJs.includes('dash-nav') && clientJs.includes('dash-user') && clientJs.includes('dash-brand'));
  check('dashboard sidebar links only real routes (dashboard, galleries, examples, settings, admin)', clientJs.includes('dash-nav') && clientJs.includes('href="#/dashboard"') && clientJs.includes('href="#/galleries"') && clientJs.includes('href="#/examples"') && clientJs.includes('href="#/settings"') && clientJs.includes('href="#/admin"'));
  check('dashboard sidebar has no faked sections (no store/bookings/website builder)', !clientJs.includes('Store') && !clientJs.includes('Bookings') && !clientJs.includes('Website Builder'));
  // The sidebar sits on the inline-start side (right in Arabic, left in
  // English): no physical order/left in the dash CSS, logical
  // inset-inline-start for the mobile drawer, and an RTL flip for the
  // active-nav accent and the drawer slide direction.
  const dashCss = clientCss.slice(clientCss.indexOf('.dash-shell'), clientCss.indexOf('#dash-body'));
  check('dashboard sidebar is on the inline-start side (logical properties, RTL flip)', !dashCss.includes(' order:') && !dashCss.includes('left: 0') && dashCss.includes('inset-inline-start: 0') && dashCss.includes('[dir="rtl"] .dash-side'));
  check('dashboard sidebar is a white 248px rail (no standalone card)', dashCss.includes('flex: 0 0 248px') && dashCss.includes('background: #fff') && dashCss.includes('border-inline-end: 1px solid #ece6dd'));
  check('app shell hides the global nav (no top bar, no dash-page hack)', clientJs.includes("classList.add('app-shell')") && clientJs.includes("classList.remove('app-shell')") && clientCss.includes('body.app-shell .topbar') && !clientJs.includes('dash-page') && !clientCss.includes('dash-page') && !clientJs.includes('dash-topbar') && !clientJs.includes('dash-bell'));
  check('dashboard sidebar shows a real galleries count badge', clientJs.includes('dash-nav-count') && clientJs.includes("t('nav_galleries')"));
  check('dashboard welcome + quick actions + performance summary (active galleries + monthly views)', clientJs.includes("t('dash_welcome'") && clientJs.includes("t('dash_welcome_sub')") && clientJs.includes("t('dash_qa_title')") && clientJs.includes("t('dash_perf_title')") && clientJs.includes("t('dash_stat_active')") && clientJs.includes("t('dash_stat_views')"));
  check('dashboard quick actions are four cards incl settings/admin', clientJs.includes("t('dash_qa_settings')") && clientJs.includes("t('dash_qa_admin')"));
  check('dashboard performance stats have the big number above the label with a bark icon square', clientJs.includes('dash-stat"><span class="dash-stat-ic">') && clientJs.includes('dash-stat-num') && clientJs.includes('dash-stat-label'));
  check('dashboard storage pill uses the admin overview per-user GB (hidden otherwise)', clientJs.includes("api('/api/admin/overview')") && clientJs.includes('byUser') && clientJs.includes("t('dash_storage_of'") && clientJs.includes('dash-storage-pill'));
  check('galleries page cards show a cover thumbnail or a neutral placeholder', clientJs.includes('gal-photo') && clientJs.includes('thumb_file_id') && clientJs.includes('ownerThumbUrl') && clientJs.includes('gal-photo-empty'));
  // The dashboard overview itself is the Pixells screenshot layout:
  // welcome + storage pill on one top row, quick actions with brown
  // icon squares, two performance cards — no top bar, no gallery
  // grid on this page (the grid lives on #/galleries).
  check('dashboard matches the Pixells screenshot layout (top row, pill, QA icon squares, 2 stat cards)', clientJs.includes('dash-top-row') && clientJs.includes('dash-storage-pill') && clientJs.includes('qa-ic') && clientCss.includes('--bark: #6f3b2a') && clientCss.includes('--dash-bg: #faf9f7') && clientCss.includes('.dash-mobilebar') && !clientCss.includes('.dash-topbar'));
  check('galleries live on their own #/galleries page (sidebar route)', clientJs.includes('async function renderGalleries') && clientJs.includes("parts[0] === 'galleries'") && clientJs.includes("ensureShell('galleries')") && clientJs.includes('href="#/galleries"'));
  const serverJsDash = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  check('server gallery list carries thumb_file_id (cover or first photo) + event_date', serverJsDash.includes('thumb_file_id: cover ? cover.id : null') && serverJsDash.includes('event_date: g.event_date ?? null') && serverJsDash.includes('cleanEventDate'));
  check('galleries page filters combine search + event date + status + sort', clientJs.includes('gal-search') && clientJs.includes('gal-date') && clientJs.includes('gal-status') && clientJs.includes('gal-sort') && clientJs.includes('data-title') && clientJs.includes('data-event') && clientJs.includes("t('gal_no_results')"));
  check('galleries page has the Pixells layout (one real tab, filter row, dashed create card, photo + date + title + status dot)', clientJs.includes('gal-tabs') && clientJs.includes('gal-tab on') && clientJs.includes("t('gal_tab')") && clientJs.includes('gal-create') && clientJs.includes("t('gal_create_card')") && clientJs.includes('gal-photo') && clientJs.includes('gal-date') && clientJs.includes('gal-title') && clientJs.includes('gal-dot') && clientJs.includes('fmtEventDate') && clientCss.includes('.gal-tabs') && clientCss.includes('.gal-create') && clientCss.includes('.gal-card') && clientCss.includes('.gal-photo') && clientCss.includes('.gal-dot'));
  check('galleries page has no faked tabs (no brand-identity / trash sections)', !clientJs.includes('الهوية البصرية') && !clientJs.includes('المحذوفات'));
  check('new-gallery modal looks like the Pixells one (name + event date + create/cancel)', clientJs.includes('gal-modal-backdrop') && clientJs.includes("t('gal_modal_title')") && clientJs.includes("t('gal_modal_name')") && clientJs.includes("t('gal_modal_name_ph')") && clientJs.includes("t('gal_modal_date')") && clientJs.includes("t('gal_cancel')") && clientJs.includes("t('create_gallery')") && clientCss.includes('.gal-modal-backdrop') && clientCss.includes('.gal-modal'));
  check('gallery cards open the detail page on click, corner buttons copy / delete', clientJs.includes("location.hash = '#/gallery/' + card.getAttribute('data-id')") && clientJs.includes('gal-corner') && clientJs.includes('data-copy-link') && clientJs.includes('data-del'));
  // Gallery detail page (Pixells screenshot): top bar with title +
  // publish status + preview, toolbar, uniform grid, right rail.
  check('gallery detail has the Pixells top bar (back, editable title + date, publish status, globe, preview)', clientJs.includes('gd-topbar') && clientJs.includes('gd-title-edit') && clientJs.includes('fmtShortDate') && clientJs.includes("t('gd_status_published')") && clientJs.includes("t('gd_status_unpublished')") && clientJs.includes("t('gd_preview')") && clientJs.includes('gd-globe') && clientJs.includes('gd-status-menu'));
  check('gallery detail toolbar has upload + tile size + photo filter + add-section', clientJs.includes('gd-toolbar') && clientJs.includes("t('gd_upload_files')") && clientJs.includes('gd-size') && clientJs.includes('gd-filter') && clientJs.includes('applyGdFilter') && clientJs.includes("t('gd_add_section')") && clientJs.includes('gd-add-section'));
  check('owner photo grid is uniform tiles (grid, not masonry)', clientCss.includes('.files { display: grid') && clientCss.includes('.files .file') && clientCss.includes('aspect-ratio: 1') && clientCss.includes('.files .ph > img') && clientCss.includes('object-fit: contain') && !clientCss.includes('.files { columns:'));
  check('owner grid tiles carry filter data + a cover badge', clientJs.includes('data-fav=') && clientJs.includes('data-pick=') && clientJs.includes('data-cover=') && clientJs.includes('cover-badge') && clientJs.includes("t('gd_rail_cover_badge')"));
  check('detail page swaps the sidebar for the settings rail (shell rail mode)', clientJs.includes("ensureShell('galleries', 'rail')") && clientJs.includes('function shellHtml(mode)') && clientJs.includes('shellMode !== mode') && clientJs.includes('gd-rail-panel') && clientJs.includes('gd-rail-cover') && clientJs.includes('data-rail-tab') && clientCss.includes('.gd-rail') && clientCss.includes('.gd-rail-tabs'));
  check('rail has only real features (no store; AI search is real now)', clientJs.includes("'gd_menu_sharing'") && clientJs.includes("'gd_menu_downloads'") && clientJs.includes("'gd_menu_ai'") && clientJs.includes("'gd_menu_cover'") && clientJs.includes("t('gd_menu_gallery')") && !clientJs.includes('gd_rail_store') && !clientJs.includes('المتجر'));
  check('rail settings has publish switch + password change + owner downloads', clientJs.includes('sh-pub') && clientJs.includes('sh-pw-client') && clientJs.includes('dl-zip-btn') && clientJs.includes('dl-nozip') && clientJs.includes("t('gd_rail_dl_zip')") && clientJs.includes("'sh_pw_saved'"));
  check('rail design has cover + fonts + details form', clientJs.includes('coverPageHtml') && clientJs.includes('coverSectionHtml') && clientJs.includes('data-font') && clientJs.includes('f-edit-gallery'));
  check('rail analytics shows real per-gallery stats', clientJs.includes('analyticsPageHtml') && clientJs.includes("/analytics?tab=") && clientJs.includes('an-card') && clientJs.includes('an-table'));
  check('server publish hides the gallery everywhere public (meta, cover, unlock)', serverJsDash.includes('gallery.published === false') && serverJsDash.includes("published: g.published !== false") && serverJsDash.includes("typeof published !== 'boolean'"));
  check('server has the owner ZIP (shared stream helper, no event) + stats endpoint', serverJsDash.includes('async function streamGalleryZip') && serverJsDash.includes("app.get('/api/galleries/:id/zip'") && serverJsDash.includes("app.get('/api/galleries/:id/stats'") && serverJsDash.includes('countGalleryEvents'));
  check('server ZIP file is named after the couple (or title, else code)', serverJsDash.includes('function galleryZipName(gallery)') && serverJsDash.includes("filename*=UTF-8''") && serverJsDash.includes('galleryZipName(gallery)') && serverJsDash.includes("b + ' & ' + g"));
  check('published migration exists (Supabase) and the fresh schema has the column', fs.readFileSync(new URL('../supabase/migration-2026-12-07-gallery-published.sql', import.meta.url), 'utf8').includes('alter table galleries add column if not exists published boolean not null default true') && fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').includes('published boolean not null default true'));
  check('galleries list status understands unpublished (dot + filter option)', clientJs.includes("t('gal_status_unpublished')") && clientJs.includes('value="unpublished"') && clientJs.includes("filters.status === 'unpublished'"));
  check('event-date migration exists (Supabase) and the fresh schema has the column', fs.readFileSync(new URL('../supabase/migration-2026-12-07-event-date.sql', import.meta.url), 'utf8').includes('alter table galleries add column if not exists event_date date') && fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').includes('event_date date'));
  // Gallery sections (Pixells "إضافة قسم"): real table + photo column
  // (delete never deletes photos: ON DELETE SET NULL), server CRUD +
  // photo assignment + upload-confirm section, client toolbar button +
  // upload picker + grouped grid + modal.
  const secMigration = fs.readFileSync(new URL('../supabase/migration-2026-12-07-gallery-sections.sql', import.meta.url), 'utf8');
  const secSchema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  check('sections migration exists (table + photo column + ON DELETE SET NULL)', secMigration.includes('create table if not exists gallery_sections') && secMigration.includes('alter table gallery_files add column if not exists section_id') && secMigration.includes('on delete set null') && secSchema.includes('create table if not exists gallery_sections') && secSchema.includes('section_id bigint references gallery_sections(id) on delete set null'));
  check('server has section CRUD + photo assignment + upload-confirm section', serverJsDash.includes("app.post('/api/galleries/:id/sections'") && serverJsDash.includes("app.patch('/api/galleries/:id/sections/:sectionId'") && serverJsDash.includes("app.delete('/api/galleries/:id/sections/:sectionId'") && serverJsDash.includes("app.patch('/api/galleries/:id/photos/:fileId/section'") && serverJsDash.includes('section_id: sectionId') && serverJsDash.includes('cleanSectionTitle') && serverJsDash.includes('sections: sections.map'));
  check('section delete moves photos to uncategorized (never deletes them)', serverJsDash.includes('deleteGallerySection') && fs.readFileSync(new URL('../lib/db.js', import.meta.url), 'utf8').includes('f.section_id = null; moved++'));
  check('detail toolbar has the add-section button + upload-section picker', clientJs.includes('id="gd-add-section"') && clientJs.includes("t('gd_add_section')") && clientJs.includes('id="gd-upload-section"') && clientJs.includes("t('gd_section_upload_to')") && clientJs.includes("t('gd_section_uncategorized')") && clientJs.includes('gd-upside') && clientCss.includes('.gd-upside') && clientCss.includes('.gd-section-select-wrap'));
  check('owner grid groups photos under section headers (uncategorized first, rename + delete)', clientJs.includes('gd-group') && clientJs.includes('gd-group-head') && clientJs.includes("t('gd_section_uncategorized')") && clientJs.includes('data-sec-rename') && clientJs.includes('data-sec-delete') && clientJs.includes("t('gd_section_delete_confirm')") && clientCss.includes('.gd-group') && clientCss.includes('.gd-group-head') && clientCss.includes('.gd-group-btn'));
  check('section modal (create / rename) reuses the gallery modal pattern', clientJs.includes('id="gd-sec-modal"') && clientJs.includes("t('gd_section_create')") && clientJs.includes("t('gd_section_rename_title')") && clientJs.includes("t('gd_section_name')") && clientJs.includes("t('gd_section_name_ph')") && clientJs.includes('id="f-sec"') && clientJs.includes('openSectionModal') && clientJs.includes('bindSectionHeaders'));
  // Regression (2026-12-08): the grid controls used to bind only inside
  // renderGalleryDetail, so after a rail tab (or the rail cover) re-rendered
  // the grid through renderGdMain, add-section / tile-size / globe were dead
  // — keyboard Enter on the focused button did nothing. The bindings now
  // live in bindGdGrid, called on every grid render.
  check('grid controls re-bind on every grid render (rail navigation back to grid)', clientJs.includes("if (gdView === 'grid') { el.innerHTML = gdGridHtml(); bindGdGrid(); return; }") && clientJs.includes('function bindGdGrid()') && clientJs.includes('addSecBtn.onclick = () => openSectionModal(null)') && clientJs.includes("sizeBtn.onclick") && clientJs.includes("document.getElementById('gd-globe').onclick"));
  // ---- client audit fixes (2026-12-08) ----
  // #2: ZIP download failure toasts the reason and restores the button.
  check('ZIP download: failed check toasts + restores label/aria-disabled/pointer-events', clientJs.includes("if (!check.ok) { toast(check.message || check.error || t('pub_dl_limit')); restoreBtn(); return; }") && clientJs.includes("btn.removeAttribute('aria-disabled')") && clientJs.includes("btn.style.pointerEvents = ''"));
  // #3: single-photo download failure toasts instead of silently returning.
  check('single-photo download: failed check toasts the reason', clientJs.includes("if (!check.ok) { toast(check.message || check.error || t('pub_dl_limit')); return; }"));
  // #4: empty public gallery branches: 0 files / filter no-match / favs / picks.
  check('public empty states branch (no photos / no match / favs / picks)', clientJs.includes("pub.files.length === 0 ? t('pub_no_photos')") && clientJs.includes("t('pub_no_match')") && clientJs.includes("t('pub_no_photos')") && clientJs.includes('لسه مفيش صور في المعرض ده.') && clientJs.includes('No photos in this gallery yet.') && clientJs.includes('مفيش صور مطابقة للفلتر ده.') && clientJs.includes('No photos match this filter.'));
  // #5: no ZIP link for a 0-photo gallery; no-ZIP button already disabled when empty.
  check('ZIP link hidden for a 0-photo gallery', clientJs.includes("(canZip && pub.files.length ? '<a class=\"btn accent\" id=\"zip-dl\""));
  // #6: timeline last step uses the existing why_today key (no missing key).
  check('timeline uses why_today (no missing why_t6_y key)', clientJs.includes("t('why_today')") && !clientJs.includes("t('why_t6_y')"));
  // #7: gallery cards are keyboard-openable; corner buttons keep their own keys.
  check('gallery cards keyboard-openable (tabindex + role + Enter/Space, corners exempt)', clientJs.includes('<article class="gal-card" tabindex="0" role="link"') && clientJs.includes("grid.onkeydown") && clientJs.includes("if (e.target.closest('[data-copy-link],[data-del]')) return;"));
  // #11: signed-in user on #/signup / #/signin is sent to the dashboard.
  check('signed-in user visiting #/signup or #/signin redirects to #/dashboard', clientJs.includes("if (parts[0] === 'signup' || parts[0] === 'signin')") && clientJs.includes("if (me) { location.hash = '#/dashboard'; return; }"));
  // #13: trusted-row arrow aria-labels exist in both languages.
  check('trusted-row arrow labels exist AR+EN', clientJs.includes("land_trusted_prev: 'السابق'") && clientJs.includes("land_trusted_prev: 'Previous'") && clientJs.includes("land_trusted_next: 'التالي'") && clientJs.includes("land_trusted_next: 'Next'"));
  // #14: contact form can be sent again after success.
  check('contact form offers sending another message', clientJs.includes("id=\"contact-again\"") && clientJs.includes("t('ct_again')") && clientJs.includes("form.reset(); form.style.display = '';"));
  // #15: no malformed type attributes left on the story-card / settings buttons.
  check('no malformed type="submit"" / type="button"" attributes', !clientJs.includes('type="submit""') && !clientJs.includes('type="button""'));
  // #16: corner buttons are white-on-dark (readable on dark photos); danger override kept.
  check('photo corner buttons use white text (dark-on-dark fixed)', /\.corner-btn\s*\{[^}]*color:\s*#fff/.test(clientCss) && clientCss.includes('.corner-btn.danger { color: #fca5a5; }'));
  // #17: demo kind/sections + reviews go through t(); laptop strip shows the real count.
  check('demo kind/sections/reviews localised via t()', clientJs.includes("kind: 'ex_kind_wedding'") && clientJs.includes("kind: 'ex_kind_engagement'") && clientJs.includes("exKindLabel(d.kind)") && clientJs.includes("exSecLabel(s)") && clientJs.includes("exRevLabel(r.textKey)") && clientJs.includes("t('ex_kind_wedding')") && clientJs.includes("t('ex_kind_engagement')") && clientJs.includes("t('ex_sec_ceremony')") && clientJs.includes("t('ex_sec_photoshoot')") && clientJs.includes("t('ex_sec_engagement')") && clientJs.includes("t('ex_rev_emma')") && clientJs.includes("t('ex_rev_james')") && clientJs.includes("t('ex_rev_nour')") && clientJs.includes("textKey: 'ex_rev_emma'") && clientJs.includes("textKey: 'ex_rev_james'") && clientJs.includes("textKey: 'ex_rev_nour'"));
  check('laptop strip shows the real photo count (SHOW_PHOTOS.length)', clientJs.includes("esc(String(SHOW_PHOTOS.length)) + ' ' + esc(t('pub_photos'))") && !clientJs.includes("12 ' + esc(t('pub_photos'))"));
  check('demo gallery hero shows the real photo count', clientJs.includes("esc(String(d.photos.length)) + ' ' + esc(t('pub_photos'))"));
  // #18: rail cover is keyboard-accessible with an affordance.
  check('rail cover is keyboard-accessible (tabindex + role + aria-label + keys + pointer cursor)', clientJs.includes("coverBox.setAttribute('tabindex', '0')") && clientJs.includes("coverBox.setAttribute('role', 'button')") && clientJs.includes("coverBox.setAttribute('aria-label', t('open_gallery'))") && clientJs.includes('coverBox.onkeydown') && clientCss.includes('.gd-rail-cover {') && clientCss.includes('cursor: pointer'));
  // #19: toast sits above modal backdrops.
  check('toast z-index above modal backdrop (70 > 60)', /\.toast\s*\{[^}]*z-index:\s*70/.test(clientCss));
  // #21: opinion stars labelled; single label for the textarea only.
  check('opinion stars have aria-labels; no orphan label before them', clientJs.includes("aria-label=\"' + esc(t('testi_star', { n: n }))") && !clientJs.includes("'<label>' + esc(t('pub_opinion_text')) + '</label><div class=\"stars-pick\""));
  // #22: publish-status menu closes on Escape and returns focus to the status button.
  check('publish-status menu closes on Escape + focus returns to status button', clientJs.includes("if (ev.key !== 'Escape') return;") && clientJs.includes('statusBtn.focus();'));
  // #23: topnav galleries link points at #/galleries, not the dashboard.
  check('topnav galleries link points at #/galleries', clientJs.includes("'<a href=\"#/galleries\">' + esc(t('nav_galleries'))"));
  // #24: closed mobile drawer is visibility-hidden (not just translated away).
  check('closed mobile drawer is visibility-hidden with delayed transition', clientCss.includes('visibility: hidden; transition: transform .2s ease, visibility 0s .2s;') && clientCss.includes('.dash-side.open { transform: none; visibility: visible; transition: transform .2s ease; }'));
  // #1: language toggle inside the signed-in shell (sidebar + mobile bar).
  check('shell has a language toggle (sidebar + mobile bar) calling setLang', clientJs.includes('dashLangToggleHtml') && clientJs.includes("dash-lang-toggle-m") && clientJs.includes('bindDashLangToggles') && clientCss.includes('.dash-lang-toggle'));
  // #10: join copy is free-only; dashboard pill is storage-details wording.
  check('join copy is free-only (no upgrade wording)', clientJs.includes("pub_join_sub: 'ابدأ مجانًا — من غير أي اشتراك.'") && clientJs.includes("pub_join_sub: 'Start free — no subscription, ever.'") && !clientJs.includes('upgrade only when you need more') && !clientJs.includes('رقّ فقط عندما تحتاج المزيد'));
  check('dashboard pill relabelled to storage details', clientJs.includes("dash_upgrade: 'تفاصيل التخزين'") && clientJs.includes("dash_upgrade: 'Storage details'"));
  // Footer tagline (pages-agent follow-up): runtime ft_tag matches the canonical tagline.
  check('footer tagline is canonical (AR + EN match doc_title rendering)', clientJs.includes("ft_tag: 'Shotak — سلّم صورك لعملائك بسهولة'") && clientJs.includes("ft_tag: 'Shotak — Deliver your photos to your clients, easily'") && !clientJs.includes("ft_tag: 'Shotak — تسليم الصور للمصورين'") && !clientJs.includes("ft_tag: 'Shotak — photo delivery for photographers'"));
  // #12: expired public gallery (410 / 'expired') shows the dedicated expired message.
  check('expired public gallery shows the dedicated expired message', clientJs.includes("isExpired ? t('pub_expired_title') : t('pub_not_found')") && clientJs.includes("msg === 'expired'") && clientJs.includes("pub_expired_title: 'المعرض ده انتهت صلاحيته'") && clientJs.includes("pub_expired_title: 'This gallery has expired'"));
  // M3: expiry-extension control on Sharing & Privacy PATCHes expiresInDays.
  check('sharing page has an expiry-extension control (7/30/90 + PATCH expiresInDays)', clientJs.includes("id=\"sh-extend-days\"") && clientJs.includes("id=\"sh-extend\"") && clientJs.includes('saveGallery({ expiresInDays: days }') && clientJs.includes("t('sh_extend_title')"));
  // B15: every client delete handler surfaces the error via toast.
  check('all client delete handlers toast err.message', (clientJs.match(/catch \(err\) \{ toast\(err\.message\); \}/g) || []).length >= 6);
  check('uploads go into the selected section (confirm carries section_id)', clientJs.includes('section_id: gdSection') && clientJs.includes('gdSection = secSel.value'));
  check('photo tiles have a move-to-section control (corner button + menu, PATCH endpoint, bound on render + upload refresh)', clientJs.includes('data-movebtn') && clientJs.includes('gd-move-menu') && clientJs.includes('data-move-to') && clientJs.includes("t('gd_section_move')") && clientJs.includes("t('gd_section_moved'") && clientJs.includes('function bindFileMoves(g)') && clientJs.includes('if (!sections.length) return;') && clientJs.includes("'/photos/' + fileId + '/section'") && clientJs.includes('bindFileMoves(g)') && clientJs.includes('bindFileMoves(fresh)') && clientCss.includes('.gd-move-menu') && clientCss.includes('.corner-btn.br'));
  // The move control regroups photos: extract the owner-grid
  // renderers and run them against a fake gallery (no DOM needed).
  // A move is just a section_id change + re-render, so re-rendering
  // with the changed id proves the grouping, the counts, the
  // uncategorized return, and that filter + tile size still apply.
  {
    const start = clientJs.indexOf('function fileTileHtml(');
    const end = clientJs.indexOf('function applyGdFilter()', start);
    check('owner grid renderers extract for the move test', start !== -1 && end !== -1);
    if (start !== -1 && end !== -1) {
      const src = clientJs.slice(start, end);
      const makeGrid = (filter, compact) => new Function('t', 'esc', 'ownerThumbUrl', 'ownerFileUrl', 'ICO_DOWN', 'ICO_TRASH', 'ICO_MOVE', 'gdFilter', 'gdCompact', src + '; return { filesHtml };')((k) => k, String, () => '/t.jpg', () => '/f.jpg', 'D', 'T', 'M', filter, compact);
      const secs = [{ id: 10, title: 'التحضيرات', sort_order: 1 }, { id: 11, title: 'الحفل', sort_order: 2 }];
      const files = [
        { id: 1, filename: 'a.jpg', section_id: null },
        { id: 2, filename: 'b.jpg', section_id: 10 },
        { id: 3, filename: 'c.jpg', section_id: 11 },
      ];
      const gal = (fs, ss) => ({ id: 7, sections: ss, files: fs });
      const grid = makeGrid('all', false);
      const html = grid.filesHtml(gal(files, secs), {}, null, new Set());
      check('move control exists on tiles when sections exist (button + menu + uncategorized option)', html.includes('data-movebtn="1"') && html.includes('data-movebtn="2"') && html.includes('gd-move-menu') && html.includes('data-move-to=""') && html.includes('data-move-to="10"') && html.includes('data-move-to="11"'));
      const htmlNoSec = grid.filesHtml(gal(files, []), {}, null, new Set());
      check('no move control on tiles when the gallery has zero sections', !htmlNoSec.includes('data-movebtn=') && !htmlNoSec.includes('gd-move-menu'));
      // Move photo 1 (uncategorized) into section 10: the
      // uncategorized group disappears and التحضيرات counts 2.
      const moved = files.map((f) => f.id === 1 ? { ...f, section_id: 10 } : f);
      const html2 = grid.filesHtml(gal(moved, secs), {}, null, new Set());
      const iPrep = html2.indexOf('التحضيرات');
      const iParty = html2.indexOf('الحفل');
      const iFile1 = html2.indexOf('data-movebtn="1"');
      check('moving a photo regroups it under the new section header with correct counts', iPrep !== -1 && iParty !== -1 && iFile1 > iPrep && iFile1 < iParty && html2.includes('<span class="gd-group-count">2</span>') && !html2.includes('<h3>gd_section_uncategorized'));
      // Move photo 2 back to null: it returns to uncategorized.
      const backNull = moved.map((f) => f.id === 2 ? { ...f, section_id: null } : f);
      const html3 = grid.filesHtml(gal(backNull, secs), {}, null, new Set());
      const iUncat = html3.indexOf('<h3>gd_section_uncategorized');
      const iPrep3 = html3.indexOf('التحضيرات');
      const iFile2 = html3.indexOf('data-movebtn="2"');
      check('moving a photo to null returns it to uncategorized', iUncat !== -1 && iFile2 > iUncat && iFile2 < iPrep3);
      // Filter + tile size still apply after a move: fav filter hides
      // the two non-fav tiles, compact adds the class.
      const favHtml = makeGrid('fav', false).filesHtml(gal(moved, secs), { 1: 2 }, null, new Set());
      const before1 = favHtml.slice(0, favHtml.indexOf('data-movebtn="1"'));
      check('fav filter still hides non-matching tiles after a move', (favHtml.match(/<div class="file"[^>]* hidden>/g) || []).length === 2 && !before1.slice(before1.lastIndexOf('<div class="file"')).includes('hidden'));
      const compactHtml = makeGrid('all', true).filesHtml(gal(moved, secs), {}, null, new Set());
      check('tile-size toggle still works after a move (compact class)', compactHtml.includes('<div class="files compact">') && html2.includes('<div class="files">'));
    }
  }
  check('galleries page has the create modal + gallery cards + activity', clientJs.includes('id="f-new"') && clientJs.includes('gal-modal') && clientJs.includes('data-copy-link') && clientJs.includes('data-del') && clientJs.includes('activity-wrap') && clientJs.includes("t('act_title')"));
  check('dashboard sidebar collapses on mobile (toggle + drawer css)', clientCss.includes('.dash-side-toggle') && clientCss.includes('.dash-side.open') && clientCss.includes('.dash-shell'));
  // App shell: the sidebar renders once and survives
  // navigation between signed-in photographer pages; only the main
  // content swaps. Public pages leave the shell entirely.
  check('app shell renders once and swaps only the main content', clientJs.includes('function ensureShell') && clientJs.includes('function exitShell') && clientJs.includes('function contentEl') && clientJs.includes('id="app-content"') && clientJs.includes('if (!shellOn || shellLang !== lang || shellMode !== mode)'));
  check('app shell covers the photographer pages (dashboard, gallery, examples, settings, admin)', clientJs.includes("ensureShell('dashboard')") && clientJs.includes("ensureShell('galleries')") && clientJs.includes("ensureShell('examples')") && clientJs.includes("ensureShell('settings')") && clientJs.includes("ensureShell('admin')"));
  check('app shell exits on public pages (landing, client gallery, auth, contact)', clientJs.includes('exitShell();') && clientJs.includes("exitShell();\n      await renderPublicGallery") && clientJs.includes("exitShell();\n      renderContact();") && clientJs.includes("exitShell();\n      renderLanding();"));
  check('app shell active nav follows the route', clientJs.includes('data-shell-nav') && clientJs.includes('function setShellActive') && clientJs.includes('data-shell-nav="dashboard"') && clientJs.includes('data-shell-nav="galleries"') && clientJs.includes('data-shell-nav="examples"') && clientJs.includes('data-shell-nav="settings"') && clientJs.includes('data-shell-nav="admin"'));
  check('signed-out examples still render the public layout (no shell)', clientJs.includes("else if (me) { ensureShell('examples'); renderExamples(); }") && clientJs.includes("else { exitShell(); renderExamples(); }"));
  check('example demo stays public even when signed in (client preview)', clientJs.includes("if (parts[1]) { exitShell(); renderExampleDemo(parts[1]); }"));
  check('dashboard quick action "new gallery" opens the galleries page and its create modal', clientJs.includes('pendingOpenNew') && clientJs.includes("location.hash = '#/galleries'") && clientJs.includes('function openNewGalleryModal'));
  check('shell pages render into the shell main area, public pages into the plain view', clientJs.includes('function contentEl') && clientJs.includes("contentEl().innerHTML") && clientJs.includes("view.innerHTML = shellHtml(mode)"));
  check('css has story-card 9:16 + fav + stars styles', clientCss.includes('story-card') && clientCss.includes('9/16') && clientCss.includes('fav-btn') && clientCss.includes('stars-pick'));
  check('client caps selection at 200 and uploads directly to storage (presigned PUT, 4 concurrent, progress)', clientJs.includes('MAX_SELECT_FILES = 200') && clientJs.includes('UPLOAD_CONCURRENCY = 4') && clientJs.includes('/upload-urls') && clientJs.includes('/upload-confirm') && clientJs.includes('XMLHttpRequest') && clientJs.includes('جارٍ رفع ') && clientJs.includes('لحد ٢٠٠ صورة في المرة'));
  check('css has upload progress bar styles', clientCss.includes('up-progress') && clientCss.includes('up-progress-bar'));

  // --- Pixells-inspired gallery: client markers ---
  check('client has cover hero (pub-hero + cover upload section in settings)', clientJs.includes('pub-hero') && clientJs.includes('صورة الغلاف') && clientJs.includes('ارفع صورة غلاف') && clientJs.includes('cover_file_id') && clientJs.includes('coverId'));
  check('client falls back to the first photo when no cover is set', clientJs.includes('pub.files.find((f) => f.id === Number(pub.coverId)) || pub.files[0]'));
  check('css has masonry grid (columns, break-inside, responsive)', clientCss.includes('.pubgrid') && clientCss.includes('columns:') && clientCss.includes('break-inside') && clientCss.includes('column-gap'));
  check('client has social links (icons + href builder + settings form)', clientJs.includes('SOCIAL_ICONS') && clientJs.includes('socialHref') && clientJs.includes('روابط التواصل') && clientJs.includes('pub-social'));
  check('client has public reviews (average + cards + public note)', clientJs.includes('reviews-wrap') && clientJs.includes('pub_reviews_title') && clientJs.includes('هيظهر للكل في صفحة المعرض') && clientJs.includes('reviews-avg'));
  check('client has join banner on example demo galleries (heading + signup link)', clientJs.includes('انضم إلى أفضل المصورين') && clientJs.includes('join-banner') && clientJs.includes('#/signup'));
  const pubGalJs = clientJs.slice(clientJs.indexOf('async function renderPublicGallery'), clientJs.indexOf('function renderPubFiles'));
  check('client gallery page has no join banner (clients never see photographer marketing)', pubGalJs.length > 0 && !pubGalJs.includes('pubBannerHtml') && !pubGalJs.includes('join-banner'));
  check('public gallery cover is the big-names style (full-bleed dimmed photo, huge stacked names, password CTA)', pubGalJs.length > 0 && pubGalJs.includes('pub-hero-bignames') && pubGalJs.includes('pub-hero-bg') && pubGalJs.includes('pub-hero-content') && pubGalJs.includes("t('pub_cover_label')") && pubGalJs.includes("t('pub_cover_cta')") && pubGalJs.includes('pub-hero-cta') && pubGalJs.includes('heroTitleLines'));
  check('public gallery cover has no split-hero panel markup', pubGalJs.length > 0 && !pubGalJs.includes('pub-hero-panel') && !pubGalJs.includes('pub-hero-frame') && !pubGalJs.includes('pub-hero-scroll'));
  check('big-names cover css: dimming overlay + huge clamp title + password CTA', clientCss.includes('.pub-hero-bignames .pub-hero-bg::after') && clientCss.includes('.pub-hero-bignames .pub-hero-title') && clientCss.includes('clamp(44px, 16vw, 120px)') && clientCss.includes('.pub-hero-bignames .pub-hero-cta'));
  // --- demo cover: bigger frame + fits one viewport (no scroll) ---
  check('demo cover has a bigger framed panel (max-width + padding + larger title)', clientCss.includes('.pub-hero-demo .pub-hero-frame') && clientCss.includes('max-width: 660px') && clientCss.includes('padding: 64px 48px') && clientCss.includes('clamp(36px, 5.5vw, 68px)'));
  check('demo cover fits one viewport (exact height, badge overlays the hero corner)', clientCss.includes('.pub-hero-demo { height: calc(100vh - 60px); }') && clientCss.includes('.pub-hero-demo .ex-demo-badge') && clientJs.includes('pub-hero-demo') && clientJs.includes('<span class="badge ex-demo-badge">') && !clientJs.includes('<p><span class="badge">'));
  check('gallery covers fit one viewport (hero cancels #view top padding)', clientCss.includes('margin-top: -36px') && clientCss.includes('margin-top: -24px'));
  check('demo cover stacks on mobile (photo first, auto height)', clientCss.includes('.pub-hero-demo { height: auto; }'));
  check('public big-names cover is untouched by the demo restyle', pubGalJs.length > 0 && pubGalJs.includes('pub-hero-bignames') && !pubGalJs.includes('pub-hero-demo'));
  // --- big-names cover: text at the bottom over a black shadow ---
  const bigContentCss = clientCss.slice(clientCss.indexOf('.pub-hero-bignames .pub-hero-content {'), clientCss.indexOf('.pub-hero-bignames .pub-hero-content {') + 400);
  check('big-names cover text sits at the bottom (not centered over the photo)', bigContentCss.includes('justify-content: flex-end') && !bigContentCss.includes('justify-content: center'));
  check('big-names cover has a bottom shadow (clear on top, black at the bottom)', clientCss.includes('rgba(23, 19, 16, 0) 0%') && clientCss.includes('rgba(23, 19, 16, .92) 100%'));
  // --- hero CTA: password button while locked, down-arrow after unlock ---
  check('locked hero CTA says enter password', pubGalJs.includes("t('pub_cover_cta')") && pubGalJs.includes('pub-hero-cta') && clientJs.includes("pub_cover_cta: 'ادخل الباسوورد'"));
  const unlockJs = clientJs.slice(clientJs.indexOf('function showUnlockedPub'), clientJs.indexOf('function showUnlockedPub') + 900);
  check('unlock swaps the hero CTA to a down arrow scrolling to the photos', unlockJs.includes('pub-hero-cta') && unlockJs.includes("'⌄'") && unlockJs.includes("t('scroll_photos')") && unlockJs.includes('is-arrow') && !unlockJs.includes("t('pub_cover_cta')"));
  check('unlocked hero CTA is a round arrow button (css)', clientCss.includes('.pub-hero-bignames .pub-hero-cta.is-arrow') && clientCss.includes('border-radius: 50%'));
  check('css has join banner with animated icons', clientCss.includes('join-banner') && clientCss.includes('join-float') && clientCss.includes('@keyframes join-float'));
  check('client has i18n dictionary (ar + en) + persisted toggle + RTL flip', clientJs.includes('I18N') && clientJs.includes('shotak_lang') && clientJs.includes('lang-toggle') && clientJs.includes('document.documentElement.dir') && clientJs.includes('Deliver your photos') && clientJs.includes('Join the best photographers'));
  check('client has top bar links (home, examples, contact) + new routes', clientJs.includes("t('nav_examples')") && clientJs.includes("t('nav_contact')") && clientJs.includes('#/examples') && clientJs.includes('#/contact') && clientJs.includes('renderExamples') && clientJs.includes('renderContact'));
  check('client has examples showcase (3 styles) + contact form', clientJs.includes('ex_wedding') && clientJs.includes('ex_portrait') && clientJs.includes('ex_event') && clientJs.includes('/api/contact') && clientJs.includes('f-contact'));
  const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  check('index.html has footer ids for i18n + sticky topbar', indexHtml.includes('id="ft-tag"') && indexHtml.includes('id="ft-about"') && indexHtml.includes('class="topbar"'));

  // --- brown + grey theme (bronze accent) + Pixells-exact cover hero ---
  check('css uses light cream theme variables', clientCss.includes('--bg: #f7f2ea') && clientCss.includes('--surface: #fdfaf3') && clientCss.includes('--surface-warm: #efe7d8') && clientCss.includes('--bronze: #b08d57') && clientCss.includes('--bronze-bright: #c9a86f') && clientCss.includes('--bronze-deep: #8a6a3e') && clientCss.includes('--ink: #2b2118') && clientCss.includes('--muted: #8a7a68'));
  check('no dark-espresso background remains on the main surfaces', !clientCss.includes('--bg: #171310') && !clientCss.includes('--surface: #262019') && !clientCss.includes('--surface-warm: #2e2823') && !clientCss.includes('--ink: #e8e2d8') && !clientCss.includes('rgba(23, 19, 16, .88)'));
  const topnavCss = clientCss.slice(clientCss.indexOf('.topnav a, .topnav button {'), clientCss.indexOf('.topnav a, .topnav button {') + 200);
  check('topbar is light cream with dark nav text (black logos stay visible)', clientCss.includes('rgba(247, 242, 234, .92)') && topnavCss.includes('color: var(--ink)'));
  check('no gold/violet/pink left in css, client js or index', !/#d4af37|#f5d67b|#9a7b1e|#6b5712|#2b2413/i.test(clientCss) && !/#d4af37|#f5d67b|#9a7b1e|#6b5712|#2b2413/i.test(clientJs) && !/#d4af37|#f5d67b|#9a7b1e/i.test(indexHtml) && !/gold/i.test(clientCss) && !/gold/i.test(clientJs) && !/violet|pink/i.test(clientCss) && !/violet|pink/i.test(clientJs));
  check('bronze gradient text utility exists', clientCss.includes('bronze-text') && clientCss.includes('background-clip: text'));
  check('cover hero matches the Pixells screenshot (single thin bronze frame + eyebrow + latin spacing + full height)', clientCss.includes('.pub-hero-frame') && clientCss.includes('.pub-hero-eyebrow') && clientCss.includes('.pub-hero-title-latin') && clientCss.includes('calc(100vh - 60px)') && clientJs.includes('pub-hero-eyebrow') && clientJs.includes('pub-hero-title-latin') && clientJs.includes('coupleNames'));
  check('story cards are light cream + bronze (css + canvas)', clientCss.includes('.story-card') && clientCss.includes('background: #f7f2ea') && clientJs.includes("ctx.fillStyle = '#f7f2ea'") && clientJs.includes('bronzeGrad') && clientJs.includes('#b08d57'));

  // --- mobile hamburger menu (top nav collapses below 720px) ---
  check('header has a hamburger toggle (index.html)', indexHtml.includes('id="nav-toggle"') && indexHtml.includes('nav-toggle') && indexHtml.includes('☰') && indexHtml.includes('aria-expanded') && indexHtml.includes('aria-controls="topnav"'));
  check('css collapses the nav into a hamburger menu below 720px', clientCss.includes('.nav-toggle') && clientCss.includes('@media (max-width: 720px)') && clientCss.includes('.topnav.open') && clientCss.includes('flex-direction: column') && clientCss.includes('top: 100%'));
  check('client wires the hamburger (toggle + close on link / outside / Escape / route)', clientJs.includes('bindNavToggle') && clientJs.includes("nav.classList.toggle('open')") && clientJs.includes("e.target.closest('.topbar')") && clientJs.includes("e.target.closest('a, button')") && clientJs.includes("'Escape'") && clientJs.includes('closeNav'));
  check('desktop keeps the full horizontal nav (toggle hidden by default)', clientCss.includes('.nav-toggle {\n  display: none;') && clientCss.includes('.topnav { display: flex;'));
  check('index.html loads Playfair Display + Amiri + cover fonts', indexHtml.includes('Playfair+Display') && indexHtml.includes('Amiri') && indexHtml.includes('Cormorant+Garamond') && indexHtml.includes('Great+Vibes') && indexHtml.includes('Marcellus') && indexHtml.includes('Cinzel') && indexHtml.includes('EB+Garamond') && indexHtml.includes('Libre+Baskerville') && indexHtml.includes('Montserrat'));
  check('join banner is a mosaic with a centered card', clientJs.includes('join-mosaic') && clientJs.includes('join-card') && clientJs.includes('join-float-icon') && clientCss.includes('.join-mosaic') && clientCss.includes('.join-card') && clientCss.includes('.join-mosaic-veil'));
  check('client has font picker (allowlist + preview buttons)', clientJs.includes('COVER_FONTS') && clientJs.includes('data-font') && clientJs.includes('font-opt') && clientJs.includes('Great Vibes') && clientJs.includes('cover_font'));
  check('font change updates picker in place without re-rendering the gallery page', clientJs.includes("document.querySelectorAll('[data-font]').forEach((x) => x.classList.toggle('on', x === b))") && !clientJs.includes("toast(t('toast_font_changed'));\n          renderGalleryDetail(id);"));
  check('client has faces filter (lazy face-api load + on-device grouping + face circles)', clientJs.includes('/vendor/face-api.min.js') && clientJs.includes('cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model') && clientJs.includes('TinyFaceDetectorOptions') && clientJs.includes('groupFaceItems') && clientJs.includes('face-circle') && clientJs.includes('faceBarHtml') && clientJs.includes("t('face_btn')") && clientJs.includes("t('face_none')") && clientJs.includes('faceSelected') && clientJs.includes('loadFromUri'));
  check('face library is shipped locally (models load from CDN)', fs.existsSync(new URL('../public/vendor/face-api.min.js', import.meta.url)));
  // Face grouping is a pure function — extract it from the client bundle
  // and test it without the models (2-D stand-in descriptors).
  {
    const start = clientJs.indexOf('function groupFaceItems(items, dist) {');
    check('face grouping function exists in client', start !== -1);
    if (start !== -1) {
      let depth = 0, end = -1;
      for (let i = start; i < clientJs.length; i++) {
        if (clientJs[i] === '{') depth++;
        else if (clientJs[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
      }
      check('face grouping function parses', end !== -1);
      if (end !== -1) {
        const fn = eval('(' + clientJs.slice(start, end).replace('function groupFaceItems', 'function') + ')');
        const dist2d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        const groups = fn([
          { descriptor: [0, 0], thumb: 'a', fileId: 1 },
          { descriptor: [0.1, 0.1], thumb: 'a', fileId: 2 },
          { descriptor: [5, 5], thumb: 'b', fileId: 3 },
          { descriptor: [0.2, 0], thumb: 'a', fileId: 4 },
        ], dist2d);
        check('face grouping clusters close faces, splits far ones', groups.length === 2 && groups[0].items.length === 3 && groups[1].items.length === 1, `groups=${groups.length}`);
      }
    }
  }
  check('client has examples demo galleries (Pixells-style cards + demo view)', clientJs.includes('EX_DEMOS') && clientJs.includes('renderExampleDemo') && clientJs.includes('ex-demo') && clientJs.includes('ex-strip') && clientJs.includes('معرض تجريبي'));

  // --- real session photos + full-width layout + direct uploads ---
  check('examples + demo + join banner use real Unsplash session photos (lazy + onerror fallback)', clientJs.includes('images.unsplash.com') && clientJs.includes('UNSPLASH_IDS') && clientJs.includes('sessionImg') && clientJs.includes('loading="lazy"') && clientJs.includes('onerror="this.remove()"') && clientJs.includes('photo-1519741497674-611481863552'));
  check('css makes the site full-width (1520px containers)', clientCss.includes('.wrap { max-width: 1520px') && clientCss.includes('.pub { text-align: center; max-width: 1520px') && clientCss.includes('#view { padding: 36px 0 64px'));
  check('css gives session photos proper cover sizing in tiles/mosaic', clientCss.includes('.join-tile img') && clientCss.includes('.ex-strip-tile img') && clientCss.includes('.ex-tile img') && clientCss.includes('.ex-cover-ph img') && clientCss.includes('object-fit: cover'));
  check('css has per-file live upload progress rows', clientCss.includes('.up-active') && clientCss.includes('.up-file') && clientCss.includes('.up-file-pct') && clientJs.includes('up-active') && clientJs.includes('up-file-pct'));

  // --- direct thumbnails + onerror fallback + corner circles + masonry ---
  check('client uses direct thumbnails + onerror fallback (__shotakImgErr + data-alt-src)', clientJs.includes('__shotakImgErr') && clientJs.includes('data-alt-src') && clientJs.includes('direct=1') && clientJs.includes('onerror="__shotakImgErr(this)"') && clientJs.includes('ownerFileUrl') && clientJs.includes('cb='));
  check('photo cards have no caption under the photo and no overlay pill (corner circles only)', !clientJs.includes('class="ovl"') && !clientJs.includes('ovl-btn') && !clientJs.includes('class="fname"') && !clientJs.includes('fav-count-badge') && !clientCss.includes('.ovl') && !clientCss.includes('.fname') && !clientCss.includes('.fav-count-badge') && clientJs.includes('data-delfile') && !clientJs.includes('data-setcover') && !clientJs.includes('تعيين كغلاف') && !clientJs.includes('fbtns') && clientCss.includes('.ph {') && clientJs.includes('title="\' + esc(f.filename) + \'"'));

  // --- icon-only corner circles + cover-photo upload in settings ---
  check('corner circles: download top-right + delete/heart bottom-left, icon-only with aria-labels', clientJs.includes('corner-btn tr') && clientJs.includes('corner-btn bl') && clientJs.includes("t('aria_dl_photo')") && clientJs.includes("t('aria_del_photo')") && clientJs.includes("t('aria_fav')") && clientJs.includes("t('aria_pick_album')") && clientJs.includes('ICO_DOWN') && clientJs.includes('ICO_TRASH') && !clientJs.includes('⬇ تحميل'));
  check('css positions corner circles top-right and bottom-left (physical sides) + cover section', clientCss.includes('.corner-btn') && clientCss.includes('.corner-btn.tr') && clientCss.includes('top: 10px') && clientCss.includes('right: 10px') && clientCss.includes('.corner-btn.bl') && clientCss.includes('bottom: 10px') && clientCss.includes('left: 10px') && clientCss.includes('border-radius: 50%') && clientCss.includes('.cover-now') && clientCss.includes('.cover-actions'));
  check('client has cover-photo upload in gallery settings (upload-urls -> PUT -> confirm -> PATCH cover)', clientJs.includes('صورة الغلاف') && clientJs.includes('ارفع صورة غلاف') && clientJs.includes('إزالة الغلاف') && clientJs.includes('uploadOnePhoto') && clientJs.includes('cover-file') && clientJs.includes('cover-save') && clientJs.includes('cover-remove') && clientJs.includes('coverSectionHtml') && clientJs.includes('bindCoverUpload') && clientJs.includes('MAX_COVER_BYTES'));
  check('owner grid is uniform Pixells tiles (grid, not masonry) while the public grid stays masonry', clientCss.includes('.files { display: grid') && clientCss.includes('.files .file') && clientCss.includes('aspect-ratio: 1') && clientCss.includes('.pubgrid { columns: 2;'));
  check('public grid stays masonry with 2-4 columns by default (5-col only as the explicit very-small choice)', clientCss.includes('.pubgrid { columns: 2;') && clientCss.includes('@media (min-width: 1280px) { .pubgrid { columns: 4; } }') && !clientCss.includes('.pubgrid { columns: 5') && clientCss.includes('.pubgrid[data-grid-size="very-small"] { columns: 5; }'));
  check('hero stacks at the 720px mobile breakpoint (same as the hamburger)', clientCss.includes('@media (max-width: 720px)') && clientCss.includes('.pub-hero { grid-template-columns: 1fr;'));

  // --- upload fallback (R2 without CORS) + Content-Type hardening ---
  check('client tries direct PUT then same-origin fallback (fallbackUrl)', clientJs.includes('fallbackUrl: urls[i].fallbackUrl') && clientJs.includes('putFile(job, job.url)') && clientJs.includes('putFile(job, job.fallbackUrl)') && clientJs.includes('same-origin fallback'));
  check('client sends exactly the server-returned Content-Type', clientJs.includes('contentType: urls[i].contentType') && clientJs.includes('signed with it'));
  const serverJs = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const storageJs = fs.readFileSync(new URL('../lib/storage.js', import.meta.url), 'utf8');
  check('server issues fallbackUrl per file + fix-r2-cors endpoint fully removed + no gold on the server', serverJs.includes('fallbackUrl') && !serverJs.includes('/api/admin/fix-r2-cors') && !serverJs.includes('ADMIN_SETUP_KEY') && !serverJs.includes('R2_CORS_RULES') && !storageJs.includes('PutBucketCorsCommand') && !storageJs.includes('setBucketCors') && !/#d4af37|#f5d67b|#9a7b1e/i.test(serverJs) && !/#d4af37|#f5d67b|#9a7b1e/i.test(storageJs) && !/gold/i.test(serverJs) && !/gold/i.test(storageJs));
  check('server supports ?direct=1 streaming (helper + query-token auth for file endpoints)', serverJs.includes("req.query.direct === '1'") && serverJs.includes('streamStoredFile') && serverJs.includes('requireAuthOrQueryToken') && serverJs.includes('Cache-Control') && serverJs.includes('max-age=86400') && serverJs.includes('Content-Disposition'));

  // --- verified cloud delete (delete + list/HEAD to confirm, retry once) ---
  check('server verifies cloud deletes (helpers + pendingCloudDelete in cron)', serverJs.includes('deleteGalleryFromCloud') && serverJs.includes('deletePhotoFromCloud') && serverJs.includes('pendingCloudDelete') && serverJs.includes('remainingFiles') && serverJs.includes('cloudDeleted') && serverJs.includes('listKeys(prefix, 1)'));
  check('storage drivers can list keys under a prefix (verification)', storageJs.includes('listKeys(prefix') && storageJs.includes('ListObjectsV2Command') && storageJs.includes('MaxKeys'));
  check('client warns when a manual delete reports cloudDeleted: false', clientJs.includes('cloudDeleted === false') && clientJs.includes('تعذّر حذف بعض الصور من السحابة — ستُعاد المحاولة تلقائيًا') && clientJs.includes('تعذّر حذف الصورة من السحابة'));

  // --- owner admin panel (ADMIN_EMAIL) ---
  const sAdmin = await signup('admin@example.com', 'secret123', 'صاحب الموقع');
  check('admin account signs up (201)', sAdmin.status === 201 && !!sAdmin.body.token);
  const tokenAdmin = sAdmin.body.token;

  // ---- M4: contact messages — mark read + delete (admin) ----
  r = await json('POST', '/api/contact', { name: 'Audit', email: 'audit-m4@example.com', message: 'read me' });
  check('M4 contact posted (201)', r.status === 201, `got ${r.status}`);
  r = await json('GET', '/api/admin/overview', undefined, tokenAdmin);
  const unreadBefore = (await r.json()).unreadMessages;
  check('M4 overview unreadMessages is a number counting only unread', r.status === 200 && typeof unreadBefore === 'number' && unreadBefore >= 1, `unread=${unreadBefore}`);
  r = await json('GET', '/api/admin/messages', undefined, tokenAdmin);
  {
    const msgs = await r.json();
    const m = msgs.messages.find((x) => x.email === 'audit-m4@example.com');
    check('M4 messages list carries read=false for a new message', !!m && m.read === false, JSON.stringify(m));
    const pr = await json('PATCH', `/api/admin/contact/${m.id}`, { read: true }, tokenAdmin);
    check('M4 PATCH mark read (200, read true)', pr.status === 200 && (await pr.json()).read === true, `got ${pr.status}`);
    const ov2 = await (await json('GET', '/api/admin/overview', undefined, tokenAdmin)).json();
    check('M4 overview unread drops by exactly 1 after mark-read', ov2.unreadMessages === unreadBefore - 1, `before=${unreadBefore} after=${ov2.unreadMessages}`);
    const badRead = await json('PATCH', `/api/admin/contact/${m.id}`, { read: 'yes' }, tokenAdmin);
    check('M4 PATCH read non-boolean rejected (400)', badRead.status === 400, `got ${badRead.status}`);
    const del = await json('DELETE', `/api/admin/contact/${m.id}`, undefined, tokenAdmin);
    check('M4 DELETE message (200)', del.status === 200 && (await del.json()).ok === true, `got ${del.status}`);
    const del2 = await json('DELETE', `/api/admin/contact/${m.id}`, undefined, tokenAdmin);
    check('M4 DELETE missing message (404)', del2.status === 404, `got ${del2.status}`);
  }
  r = await json('GET', '/api/me', undefined, tokenAdmin);
  check('me marks the ADMIN_EMAIL user as admin (isAdmin true)', (await r.json()).photographer.isAdmin === true);
  r = await json('GET', '/api/me', undefined, token1);
  check('me marks a regular photographer as non-admin (isAdmin false)', (await r.json()).photographer.isAdmin === false);
  // Auth: no token 401, non-admin 403, admin 200. Server2 has no
  // ADMIN_EMAIL at all, so its admin endpoints answer 503 even
  // without a token (panel disabled, not open).
  r = await json('GET', '/api/admin/overview');
  check('admin overview without token rejected (401)', r.status === 401);
  r = await json('GET', '/api/admin/overview', undefined, token1);
  check('admin overview for a non-admin rejected (403)', r.status === 403);
  r = await fetch(`${BASE2}/api/admin/overview`);
  check('admin overview with ADMIN_EMAIL unset answers 503', r.status === 503);
  r = await json('GET', '/api/admin/overview', undefined, tokenAdmin);
  const ov = await r.json();
  check('admin overview (200 + shape)', r.status === 200 && typeof ov.totals?.users === 'number' && typeof ov.totals?.galleries === 'number' && typeof ov.totals?.photos === 'number' && typeof ov.totals?.expiredGalleries === 'number' && Array.isArray(ov.recentGalleries) && typeof ov.unreadMessages === 'number', `users=${ov.totals?.users} galleries=${ov.totals?.galleries} photos=${ov.totals?.photos}`);
  check('overview storage: free tier is 10 GB, totals are real numbers', ov.storage && ov.storage.freeTierGB === 10 && typeof ov.storage.bucketTotalGB === 'number' && ov.storage.bucketTotalGB >= 0 && typeof ov.storage.shotakGB === 'number' && typeof ov.storage.mirsalGB === 'number' && Array.isArray(ov.storage.byUser), `total=${ov.storage?.bucketTotalGB} shotak=${ov.storage?.shotakGB} mirsal=${ov.storage?.mirsalGB}`);
  const byUserSum = (ov.storage?.byUser || []).reduce((s, u) => s + (Number(u.gb) || 0), 0);
  check('overview byUser GB sums to Shotak GB (logos included on both sides)', Math.abs(byUserSum - (ov.storage?.shotakGB || 0)) < 0.001, `sum=${byUserSum} shotak=${ov.storage?.shotakGB}`);
  const photo1Row = (ov.storage?.byUser || []).find((u) => Number(u.userId) === Number(s1.body.photographer?.id));
  check('overview byUser has the photographer row the dashboard storage pill uses (numeric gb)', !!photo1Row && typeof photo1Row.gb === 'number' && photo1Row.gb >= 0 && photo1Row.photos > 0, `gb=${photo1Row?.gb} photos=${photo1Row?.photos}`);
  check('overview mirsal GB is 0 in the local test bucket (no non-shotak keys)', ov.storage?.mirsalGB === 0);
  // Storage split unit test with a fake listing: shotak/ vs other keys,
  // DB size fallback for a key missing from the bucket, logo attribution.
  const fakeUsage = computeBucketUsage(
    [
      { key: 'shotak/galleries/1/a.jpg', size: 1000 },
      { key: 'shotak/galleries/1/b.jpg', size: 2000 },
      { key: 'shotak/logos/5-x.jpg', size: 500 },
      { key: 'mirsal/share1/pic.jpg', size: 4000 },
      { key: 'other.bin', size: 100 },
    ],
    [
      { r2_key: 'shotak/galleries/1/a.jpg', gallery_id: 1, size_bytes: 1000 },
      { r2_key: 'shotak/galleries/1/b.jpg', gallery_id: 1, size_bytes: 2000 },
      { r2_key: 'shotak/galleries/1/missing.jpg', gallery_id: 1, size_bytes: 700 },
    ],
    [{ id: 1, photographer_id: 5 }],
    [{ id: 5, name: 'A', email: 'a@b.co' }],
  );
  check('bucket split: shotak vs mirsal by key prefix (fake listing)', fakeUsage.totalBytes === 7600 && fakeUsage.shotakBytes === 3500 && fakeUsage.mirsalBytes === 4100, `total=${fakeUsage.totalBytes} shotak=${fakeUsage.shotakBytes} mirsal=${fakeUsage.mirsalBytes}`);
  check('bucket split: per-user bytes use listing sizes + DB fallback + logo', fakeUsage.byUser.length === 1 && fakeUsage.byUser[0].bytes === 4200 && fakeUsage.byUser[0].photos === 3 && fakeUsage.byUser[0].galleries === 1, `bytes=${fakeUsage.byUser[0]?.bytes} photos=${fakeUsage.byUser[0]?.photos}`);
  // Admin users + galleries lists.
  r = await json('GET', '/api/admin/users', undefined, tokenAdmin);
  const adminUsers = await r.json();
  check('admin users list (200 + all photographers with gb)', r.status === 200 && adminUsers.total >= 3 && adminUsers.users.some((u) => u.email === 'photo1@example.com') && adminUsers.users.some((u) => u.email === 'admin@example.com') && adminUsers.users.every((u) => typeof u.gb === 'number' && typeof u.galleries === 'number'), `total=${adminUsers.total}`);
  r = await json('GET', '/api/admin/users', undefined, token1);
  check('admin users list for a non-admin rejected (403)', r.status === 403);
  r = await json('GET', '/api/admin/galleries', undefined, tokenAdmin);
  const adminGals = await r.json();
  check('admin galleries list (200 + paginated)', r.status === 200 && typeof adminGals.total === 'number' && Array.isArray(adminGals.galleries) && adminGals.galleries.every((g) => typeof g.gb === 'number' && typeof g.expired === 'boolean' && typeof g.link === 'string'));
  // Admin delete: a fresh gallery of photo1 with one photo — the admin
  // delete must remove the files from the (local) cloud too.
  r = await json('POST', '/api/galleries', { title: 'معرض الحذف الإداري', password: 'client99', expiresInDays: 30 }, token1);
  const adminDelGal = await r.json();
  const upDel = await uploadPhotos(adminDelGal.id, token1, [pic('del.jpg', 2)]);
  check('admin-delete fixture gallery has one photo', upDel.status === 201 && upDel.body.added.length === 1, `added=${upDel.body.added?.length}`);
  check('admin-delete fixture files exist on disk before delete', storeFiles(adminDelGal.id).length === 1);
  r = await json('DELETE', `/api/admin/galleries/${adminDelGal.id}`, undefined, token1);
  check('admin gallery delete by a non-admin rejected (403)', r.status === 403);
  r = await json('DELETE', `/api/admin/galleries/${adminDelGal.id}`, undefined, tokenAdmin);
  const delBody = await r.json();
  check('admin gallery delete (200 + verified cloud delete)', r.status === 200 && delBody.cloudDeleted === true && delBody.remainingFiles === 0, `cloudDeleted=${delBody.cloudDeleted} remaining=${delBody.remainingFiles}`);
  check('admin-deleted gallery files are gone from disk', storeFiles(adminDelGal.id).length === 0);
  r = await json('GET', `/api/galleries/${adminDelGal.id}`, undefined, token1);
  check('admin-deleted gallery is gone for its owner (404)', r.status === 404);
  r = await json('DELETE', '/api/admin/galleries/999999', undefined, tokenAdmin);
  check('admin delete of a missing gallery (404)', r.status === 404);
  // Admin messages inbox: a fresh contact message shows up newest-first.
  r = await json('POST', '/api/contact', { name: 'زائر', email: 'visitor@example.com', message: 'عايز أعرف الأسعار يا صديقي' });
  check('contact message saves (201)', r.status === 201);
  r = await json('GET', '/api/admin/messages', undefined, tokenAdmin);
  const adminMsgs = await r.json();
  check('admin messages inbox (200 + newest message first)', r.status === 200 && adminMsgs.messages.length >= 1 && adminMsgs.messages[0].email === 'visitor@example.com' && adminMsgs.messages[0].message.includes('الأسعار'), `total=${adminMsgs.total}`);
  r = await json('GET', '/api/admin/messages', undefined, token1);
  check('admin messages inbox for a non-admin rejected (403)', r.status === 403);
  // Client markers: admin route + storage bar (two segments) + tables.
  const clientJsAdmin = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const clientCssAdmin = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  // ---- B4: slug in NEW_GALLERY_COLUMNS + schema.sql ----
  {
    const dbJs = fs.readFileSync(new URL('../lib/db.js', import.meta.url), 'utf8');
    const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
    check('B4 slug is in NEW_GALLERY_COLUMNS and schema.sql (column + unique index)',
      dbJs.includes("'slug'") && schema.includes('slug text') && schema.includes('galleries_slug_key'));
  }

  // ---- M2: upload-urls refuses when the bucket is at the 10 GB cap ----
  // (Not live-tested here: reaching 10 GB locally is impractical. The
  // check is best-effort — it skips when the listing is unavailable —
  // and only fires at/over FREE_TIER_GB. Static presence check:)
  check('M2 upload-urls has the free-tier bucket-usage guard',
    fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8').includes('FREE_TIER_GB * GB'));

  // ---- M4 client: admin inbox has per-message delete + mark-read ----
  check('admin inbox renders per-message delete + mark-read buttons', clientJsAdmin.includes('data-admin-msg-del') && clientJsAdmin.includes('data-admin-msg-read') && clientJsAdmin.includes("t('adm_msg_mark_read')") && clientJsAdmin.includes("t('adm_msg_mark_unread')") && clientJsAdmin.includes("t('adm_confirm_del_msg')") && clientJsAdmin.includes('/api/admin/contact/'));
  check('client has admin route + renderAdmin + nav entry gated on isAdmin', clientJsAdmin.includes("parts[0] === 'admin'") && clientJsAdmin.includes('renderAdmin') && clientJsAdmin.includes("me.isAdmin ? '<a href=\"#/admin\">'") && clientJsAdmin.includes("t('nav_admin')") && clientJsAdmin.includes('fmtGB'));
  check('client has the storage bar (Shotak vs Mirsal segments + legend)', clientJsAdmin.includes('storage-bar') && clientJsAdmin.includes('seg-shotak') && clientJsAdmin.includes('seg-mirsal') && clientJsAdmin.includes('storage-legend') && clientCssAdmin.includes('.storage-bar') && clientCssAdmin.includes('.seg-shotak') && clientCssAdmin.includes('.seg-mirsal'));
  check('client has admin tables + stats + message cards + pager', clientJsAdmin.includes('admin-table') && clientJsAdmin.includes('admin-stats') && clientJsAdmin.includes('msg-card') && clientJsAdmin.includes('data-pager') && clientCssAdmin.includes('.admin-table') && clientCssAdmin.includes('.stat-card') && clientCssAdmin.includes('.msg-card') && clientCssAdmin.includes('.pager'));
  check('client admin delete uses the admin endpoint + confirm', clientJsAdmin.includes("'/api/admin/galleries/'") && clientJsAdmin.includes("t('adm_confirm_del_gallery')") && clientJsAdmin.includes("t('adm_toast_gallery_deleted')"));
  check('client EN strings exist for the admin panel', clientJsAdmin.includes('Admin panel') && clientJsAdmin.includes('Storage per photographer') && clientJsAdmin.includes('Contact messages') && clientJsAdmin.includes('Used {used} of {total}') && clientJsAdmin.includes('Free tier: 10 GB'));

  // --- full i18n: EN mode must translate the UI, not just flip direction ---
  // Guard: no Arabic Unicode (letters, presentation forms, Arabic-Indic
  // digits) may appear in public/app.js outside the I18N dictionary.
  // The I18N block is blanked out (same line count, so line numbers in
  // the failure output still match the file). Pure // comment lines are
  // skipped (not user-visible). ONE documented exception: the language
  // toggle itself shows 'عربي' in EN mode — it is the name of the
  // language it switches to, so it must stay Arabic.
  const i18nSrc = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const i18nStart = i18nSrc.indexOf('const I18N = {');
  const i18nClose = i18nSrc.indexOf('\n  };\n  let lang', i18nStart);
  const i18nBlock = i18nSrc.slice(i18nStart, i18nClose + '\n  };'.length);
  const i18nBlanked = i18nSrc.slice(0, i18nStart) + '\n'.repeat(i18nBlock.split('\n').length - 1) + i18nSrc.slice(i18nClose + '\n  };'.length);
  const arabicRe = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
  const badLines = [];
  i18nBlanked.split('\n').forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//')) return; // code comment, not user-visible
    if (line.includes("lang === 'ar' ? 'EN' : 'عربي'")) return; // the toggle label itself
    if (arabicRe.test(line)) badLines.push((idx + 1) + ': ' + trimmed.slice(0, 90));
  });
  check('no Arabic text outside the I18N dictionary in client js (except the عربي toggle label)', badLines.length === 0, badLines.slice(0, 3).join(' | '));
  // EN dictionary covers the dashboard / forms / toasts / settings strings
  const i18nKeys = ['pub_zip', 'pub_nozip', 'pub_zip_preparing', 'pub_zip_progress', 'pub_zip_done', 'pub_zip_fail', 'pub_zip_lib_fail', 'pub_nozip_progress', 'pub_nozip_done', 'pub_nozip_more', 'pub_no_photos', 'pub_no_match', 'pub_no_picks', 'pub_no_favs', 'pub_expired_title', 'pub_expired_text', 'land_trusted_prev', 'land_trusted_next', 'ct_again', 'testi_star', 'sh_extend_title', 'sh_extend_btn', 'ex_kind_wedding', 'ex_kind_engagement', 'ex_sec_ceremony', 'ex_sec_photoshoot', 'ex_sec_engagement', 'ex_rev_emma', 'ex_rev_james', 'ex_rev_nour', 'adm_msg_mark_read', 'adm_msg_mark_unread', 'adm_confirm_del_msg', 'adm_toast_msg_deleted', 'dash_title', 'gal_tab', 'gal_search_ph', 'gal_filter_event', 'gal_filter_status', 'gal_status_all', 'gal_status_active', 'gal_status_expired', 'gal_status_unpublished', 'gal_sort_newest', 'gal_sort_oldest', 'gal_create_card', 'gal_no_results', 'gal_modal_title', 'gal_modal_name', 'gal_modal_name_ph', 'gal_modal_date', 'gal_modal_date_bad', 'gal_cancel', 'gal_clear_date', 'dash_welcome', 'dash_welcome_sub', 'dash_qa_title', 'dash_qa_new', 'dash_qa_new_d', 'dash_qa_copy', 'dash_qa_copy_d', 'dash_qa_examples', 'dash_qa_examples_d', 'dash_qa_admin', 'dash_qa_admin_d', 'dash_perf_title', 'dash_stat_active', 'dash_stat_views', 'dash_upgrade', 'dash_storage_of', 'dash_mb_unit', 'dash_gb_unit', 'dash_load_err', 'dash_side_dash', 'f_title', 'f_groom', 'f_bride', 'create_gallery', 'toast_gallery_deleted', 'up_title', 'up_sub', 'set_social_title', 'set_save_logo', 'act_title', 'act_open', 'fav_title', 'testi_copy', 'aria_dl_photo', 'aria_pick_album', 'rel_now', 'rel_days', 'size_mb', 'size_kb', 'oauth_failed', 'doc_title', 'doc_desc', 'nav_menu', 'brand', 'loading', 'delete_btn', 'copied', 'nav_admin', 'adm_title', 'adm_sub', 'adm_denied', 'adm_denied_sub', 'adm_stat_users', 'adm_stat_galleries', 'adm_stat_photos', 'adm_stat_expired', 'adm_stat_msgs', 'adm_storage_title', 'adm_storage_used', 'adm_storage_free', 'adm_storage_shotak', 'adm_storage_mirsal', 'adm_storage_refresh', 'adm_storage_over', 'adm_storage_db_note', 'adm_per_user_title', 'adm_per_user_sub', 'adm_col_name', 'adm_col_email', 'adm_col_galleries', 'adm_col_photos', 'adm_col_gb', 'adm_col_joined', 'adm_col_title', 'adm_col_owner', 'adm_col_expires', 'adm_col_status', 'adm_col_link', 'adm_users_title', 'adm_galleries_title', 'adm_msgs_title', 'adm_msgs_empty', 'adm_no_users', 'adm_no_galleries', 'adm_status_expired', 'adm_status_active', 'adm_confirm_del_gallery', 'adm_toast_gallery_deleted', 'adm_page_prev', 'adm_page_next', 'adm_page_of', 'adm_gb_unit', 'adm_showing', 'feat_title', 'deck_prev', 'deck_next', 'deck_slide', 'how_title', 'how_sub', 'how_1_t', 'how_1_d', 'how_2_t', 'how_2_d', 'how_3_t', 'how_3_d', 'why_sub', 'why_t1_t', 'why_t1_d', 'why_t2_t', 'why_t2_d', 'why_t3_t', 'why_t3_d', 'why_t4_t', 'why_t4_d', 'why_t5_t', 'why_t5_d', 'why_t6_t', 'why_t6_d', 'testi_title', 'testi_anon', 'faq_title', 'faq_free_q', 'faq_free_a', 'faq_long_q', 'faq_long_a', 'faq_qual_q', 'faq_qual_a', 'faq_pass_q', 'faq_pass_a', 'faq_up_q', 'faq_up_a', 'cta_title', 'cta_sub', 'cta_btn', 'stats_galleries', 'stats_photos', 'nav_cta', 'auth_close', 'gd_back', 'gd_preview', 'gd_status_published', 'gd_status_unpublished', 'gd_status_hint_unpub', 'gd_upload_files', 'gd_tile_size', 'gd_filter', 'gd_filter_all', 'gd_filter_fav', 'gd_filter_picks', 'gd_filter_cover', 'gd_add_section', 'gd_section_name', 'gd_section_name_ph', 'gd_section_create', 'gd_section_rename_title', 'gd_section_rename', 'gd_section_delete', 'gd_section_uncategorized', 'gd_section_upload_to', 'gd_section_empty', 'gd_section_delete_confirm', 'gd_section_created', 'gd_section_renamed', 'gd_section_deleted', 'gd_section_name_bad', 'gd_rail_settings', 'gd_rail_design', 'gd_rail_analytics', 'gd_rail_downloads', 'gd_rail_delete', 'gd_rail_dl_zip', 'gd_rail_dl_nozip', 'gd_rail_collapse', 'gd_rail_cover_badge', 'gd_rail_no_cover', 'gd_published_toast', 'gd_unpublished_toast', 'ai_colors_empty', 'ai_colors_title', 'ai_enable', 'ai_enable_hint', 'ai_face_login', 'ai_face_login_hint', 'ai_faces_empty', 'ai_faces_title', 'ai_photos', 'ai_rep_hint', 'ai_rep_saved', 'ai_rep_title', 'ai_scan_btn', 'ai_scan_done', 'ai_scan_hint', 'ai_scan_progress', 'ai_scan_title', 'ai_title', 'an_all', 'an_col_client', 'an_col_count', 'an_col_date', 'an_col_file', 'an_col_what', 'an_csv', 'an_days', 'an_downloads', 'an_empty', 'an_favorites', 'an_shares', 'an_single', 'an_title', 'an_views', 'an_visitors', 'an_zip', 'dl_allow', 'dl_allow_hint', 'dl_limit_enable', 'dl_limit_label', 'dl_limit_title', 'dl_pin_client', 'dl_pin_copy', 'dl_pin_enable', 'dl_pin_regen', 'dl_pin_single', 'dl_pin_title', 'dl_pin_zip', 'dl_quality', 'dl_single', 'dl_title', 'dl_what', 'dl_whole', 'ds_cover_pick', 'ds_cover_title', 'ds_cover_upload_new', 'ds_desktop', 'ds_focal', 'ds_focal_hint', 'ds_font_hint', 'ds_font_title', 'ds_grid_title', 'ds_mobile', 'ds_preview', 'ds_theme_hint', 'ds_theme_more', 'ds_theme_title', 'gd_menu_gallery', 'land_demos_sub', 'land_demos_title', 'land_me_1', 'land_me_2', 'land_me_3', 'land_me_examples', 'land_me_sub', 'land_me_title', 'land_timeline_title', 'land_trusted_galleries', 'land_trusted_photos', 'land_trusted_title', 'pub_dl_disabled', 'pub_dl_limit', 'pub_face_login', 'pub_face_no_face', 'pub_face_no_match', 'pub_face_results', 'pub_face_search', 'pub_guest_note', 'pub_pin_hint', 'pub_pin_ok', 'pub_pin_title', 'pub_pin_wrong', 'pub_share', 'pub_shared', 'pub_snippets_title', 'sh_client_pw', 'sh_client_pw_hint', 'sh_guest_pw', 'sh_guest_pw_hint', 'sh_link_hint', 'sh_link_title', 'sh_passwords_title', 'sh_pw_change', 'sh_pw_new', 'sh_pw_remove', 'sh_pw_short', 'sh_save', 'sh_settings_title', 'sh_show_date', 'sh_show_date_hint', 'sh_show_gallery', 'sh_show_gallery_hint', 'sh_snippets', 'sh_snippets_full', 'sh_snippets_hint', 'sh_snippets_max', 'sh_snippets_pick', 'sh_snippets_title', 'sh_title'];
  const i18nMissing = i18nKeys.filter((k) => !i18nSrc.includes("t('" + k + "'"));
  check('EN dictionary covers dashboard + forms + toasts + settings (keys used via t())', i18nMissing.length === 0, 'missing: ' + i18nMissing.join(', '));
  check('EN strings exist for dashboard + forms (not Arabic-only UI)', i18nSrc.includes('My galleries') && i18nSrc.includes('Upload photos') && i18nSrc.includes('Cover photo') && i18nSrc.includes('Recent activity') && i18nSrc.includes('Gallery details') && i18nSrc.includes('Social links') && i18nSrc.includes('Deliver your photos') && i18nSrc.includes('Gallery not found') && i18nSrc.includes('Delete this gallery permanently'));
  // document.title + meta description switch with the language
  check('client switches document.title + meta description with the language', i18nSrc.includes("document.title = t('doc_title')") && i18nSrc.includes("querySelector('meta[name=\"description\"]')") && i18nSrc.includes("t('doc_desc')"));

  // --- rebrand: Shotak in English, no paper plane, Pinterest grid, clean share preview ---
  const brandIndexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const rebrandCss = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const rebrandLogoJs = fs.readFileSync(new URL('../lib/logo-png.js', import.meta.url), 'utf8');
  const rebrandServerJs = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const rebrandVercelJson = fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8');
  const planeRe = /طيّارة|طيارة|طياره|paper plane|✈/i;
  const rebrandStaticPages = ['about.html', 'privacy.html', 'terms.html'].map((f) => fs.readFileSync(new URL('../public/' + f, import.meta.url), 'utf8'));
  check('no paper-plane wording or plane emoji anywhere user-facing', !planeRe.test(i18nSrc) && !planeRe.test(brandIndexHtml) && !planeRe.test(rebrandCss) && !rebrandStaticPages.some((s) => planeRe.test(s)) && !planeRe.test(rebrandServerJs));
  check('brand is Shotak (English) in title, header, footer and OG tags', brandIndexHtml.includes('<span class="brand-name">Shotak</span>') && brandIndexHtml.includes('<title>Shotak') && brandIndexHtml.includes('og:site_name" content="Shotak"') && brandIndexHtml.includes('og:title" content="Shotak'));
  check('share preview tags present with the logo image', brandIndexHtml.includes('property="og:image" content="https://shotak.codersapp.site/api/site-logo.png"') && brandIndexHtml.includes('name="twitter:card" content="summary"') && !brandIndexHtml.includes('summary_large_image') && brandIndexHtml.includes('property="og:description"'));
  check('photo grids carry no titles under photos (no ex-tile-label, no title= on grid images)', !i18nSrc.includes('ex-tile-label') && !rebrandCss.includes('ex-tile-label') && !i18nSrc.includes('title="\' + esc(f.filename) + \'" onerror='));
  check('site logo is the new aperture mark (not the old plane base64)', !rebrandLogoJs.includes('paper-plane') && !rebrandLogoJs.includes('eNT6') && rebrandLogoJs.includes('bronze camera-aperture'));
  const rebrandLogoB64 = (rebrandLogoJs.match(/export default "([A-Za-z0-9+/=]+)"/) || [])[1] || '';
  const rebrandLogoBuf = Buffer.from(rebrandLogoB64, 'base64');
  check('site logo is a 512x512 PNG', rebrandLogoBuf.length > 10000 && rebrandLogoBuf.readUInt32BE(16) === 512 && rebrandLogoBuf.readUInt32BE(20) === 512);
  check('gallery links use the real path (/g/<slug>) and the OG route exists', rebrandServerJs.includes('return `${SITE_URL}/g/${g.slug || g.code}`;') && rebrandServerJs.includes("app.get('/g/:code'") && rebrandVercelJson.includes('"/g/:code"') && rebrandVercelJson.includes('"/api/index"'));
  check('gold buttons inside the public gallery keep dark readable text (not bronze-on-bronze)', /\.pub a\.btn\.accent\s*\{[^}]*color:\s*#1c130a/.test(rebrandCss));

  // --- landing: laptop showcase + professional sections ---
  check('landing deck: one slide per section in order, final CTA + auth outside the deck', (() => {
    const order = ['id="deck"', 'class="features deck-slide"', 'class="how deck-slide"', 'id="testi-sec"', 'class="faq deck-slide"', 'class="final-cta reveal"', 'id="auth"'];
    let pos = -1;
    return order.every((m) => { const i = i18nSrc.indexOf(m); if (i === -1 || i < pos) return false; pos = i; return true; });
  })());
  check('timeline is a standalone section before the deck (not a slide)', i18nSrc.includes('class="timeline reveal"') && i18nSrc.indexOf('class="timeline reveal"') < i18nSrc.indexOf('id="deck"') && !i18nSrc.includes('class="why deck-slide"'));
  check('deck has arrows, dots, counter, swipe and auto-advance', i18nSrc.includes("getElementById('deck-track')") && i18nSrc.includes("getElementById('deck-prev')") && i18nSrc.includes("getElementById('deck-next')") && i18nSrc.includes("getElementById('deck-dots')") && i18nSrc.includes("getElementById('deck-counter')") && i18nSrc.includes('pointerdown') && i18nSrc.includes('setInterval') && i18nSrc.includes('6000') && rebrandCss.includes('.deck-track') && rebrandCss.includes('.deck-dot') && rebrandCss.includes('.deck-arrow') && rebrandCss.includes('.deck-counter'));
  check('deck respects reduced motion (no auto-advance, no transition)', i18nSrc.includes("matchMedia('(prefers-reduced-motion: reduce)')") && rebrandCss.includes('.deck-track { transition: none; }'));
  check('deck skips hidden slides and refreshes when testimonials load', i18nSrc.includes('refreshDeck') && i18nSrc.includes('filter((s) => !s.hidden)') && i18nSrc.includes("typeof refreshDeck === 'function'"));
  check('deck slides use RTL-correct direction (track sign + flipped arrows)', i18nSrc.includes("document.documentElement.dir === 'rtl'") && rebrandCss.includes('[dir="rtl"] .deck-arrow.deck-prev') && rebrandCss.includes('[dir="rtl"] .deck-arrow.deck-next'));
  check('laptop showcase is scroll-linked (rAF + IntersectionObserver + reduced motion)', i18nSrc.includes("document.getElementById('laptop-strip')") && i18nSrc.includes('requestAnimationFrame') && i18nSrc.includes('IntersectionObserver') && i18nSrc.includes("matchMedia('(prefers-reduced-motion: reduce)')") && rebrandCss.includes('.laptop-strip') && rebrandCss.includes('.laptop-view') && rebrandCss.includes('.laptop-photo'));
  check('laptop is the real photo at 620px, scroll-hint subtitle removed', /\.laptop\s*\{[^}]*max-width:\s*620px/.test(rebrandCss) && i18nSrc.includes('class="laptop-photo"') && i18nSrc.includes('src="/api/laptop.png"') && /\.laptop-view\s*\{[^}]*position:\s*absolute/.test(rebrandCss) && /\.laptop-view\s*\{[^}]*left:\s*11%/.test(rebrandCss) && !rebrandCss.includes('.laptop-screen') && !rebrandCss.includes('.laptop-base') && !i18nSrc.includes('show_sub') && !i18nSrc.includes('قلّب لتحت') && !i18nSrc.includes('watch the photos move inside the laptop'));
  const laptopJs = fs.readFileSync(new URL('../lib/laptop-png.js', import.meta.url), 'utf8');
  const laptopB64 = (laptopJs.match(/export default "([A-Za-z0-9+/=]+)"/) || [])[1] || '';
  const laptopBuf = Buffer.from(laptopB64, 'base64');
  check('landing laptop photo is a transparent PNG (1000x661, RGBA) served by an endpoint', laptopBuf.length > 50000 && laptopBuf.readUInt32BE(0) === 0x89504e47 && laptopBuf.readUInt32BE(16) === 1000 && laptopBuf.readUInt32BE(20) === 661 && laptopBuf[25] === 6 && rebrandServerJs.includes("import LAPTOP_PNG from './lib/laptop-png.js'") && rebrandServerJs.includes("app.get('/api/laptop.png'"));
  check('deck auto-advance cannot stall on hover/focus (regression)', !i18nSrc.includes('hoverPause') && !i18nSrc.includes("addEventListener('mouseenter'") && !i18nSrc.includes("addEventListener('mouseleave'") && !i18nSrc.includes("addEventListener('focusin'") && !i18nSrc.includes("addEventListener('focusout'") && i18nSrc.includes('timer = setInterval(() => go(idx + 1), 6000)') && i18nSrc.includes("const restartAuto = () => { startAuto(); }"));
  check('timeline is the delivery-evolution timeline (1995→Today, Shotak last and highlighted)', i18nSrc.includes('class="why-timeline"') && i18nSrc.includes('ليه شوتك؟') && i18nSrc.includes('Why Shotak?') && /1995[\s\S]*2005[\s\S]*2015[\s\S]*2020[\s\S]*2024[\s\S]*why-step now/.test(i18nSrc) && rebrandCss.includes('.why-timeline') && rebrandCss.includes('.why-step.now') && rebrandCss.includes('@media (max-width: 720px)') && !rebrandCss.includes('.why-grid') && !rebrandCss.includes('.why-card') && !i18nSrc.includes('why_wa_t') && !i18nSrc.includes('why_dr_t') && !i18nSrc.includes('why_usb_t') && !i18nSrc.includes("t('why_fix')"));
  // Mobile landing fixes (Rafiq: layout broken on phones, 2026-12-07):
  // the deck viewport height follows the active slide (no empty gap on
  // short slides), slides keep their natural height, and the height
  // refits on slide change, resize, font load and FAQ toggle.
  check('deck viewport height follows the active slide (no empty gap)', /\.deck-track\s*\{[^}]*align-items:\s*flex-start/.test(rebrandCss) && /\.deck-viewport\s*\{[^}]*transition:\s*height/.test(rebrandCss) && i18nSrc.includes('const fitHeight') && i18nSrc.includes("viewport.style.height = active.offsetHeight + 'px'") && i18nSrc.includes('active.isConnected') && i18nSrc.includes('fitHeight();') && i18nSrc.includes("addEventListener('resize', onResize)") && i18nSrc.includes("addEventListener('toggle', onToggle, true)") && i18nSrc.includes('document.fonts.ready'));
  check('deck height transition disabled under reduced motion', /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.deck-viewport\s*\{\s*transition:\s*none/.test(rebrandCss));
  // Re-rendering the landing (hash change) used to leak the old deck's
  // interval + listeners, so two timers advanced the same deck and the
  // slides ticked faster than 6s after a click.
  check('deck timer and listeners cannot leak across re-renders', i18nSrc.includes('let deckCleanup = null') && i18nSrc.includes('if (deckCleanup) { deckCleanup(); deckCleanup = null; }') && i18nSrc.includes("removeEventListener('visibilitychange', onVis)") && i18nSrc.includes("removeEventListener('resize', onResize)") && i18nSrc.includes("removeEventListener('toggle', onToggle, true)") && i18nSrc.includes('deckCleanup = () => {'));
  // Phone widths (~360px): hero cards were 336px wide in a 328px content
  // column and got clipped; the single auth card is 520px max and fits
  // narrow phones; hero title min 44px is too big on small screens.
  check('mobile landing fits 360px (hero polaroids flex, single auth card, hero title scales)', /\.polaroid\s*\{[^}]*flex:\s*1 1 0/.test(rebrandCss) && /\.auth-card\s*\{[^}]*max-width:\s*520px/.test(rebrandCss) && /\.hero h1\s*\{[^}]*clamp\(34px/.test(rebrandCss));
  // Single auth card, shown on demand (Rafiq, 2026-12-07): no auth form
  // is visible on load; one centered card holds both forms behind tabs,
  // and the CTAs / topbar sign-in choose which form is active.
  check('landing auth is one card, hidden by default, with tabs for both forms', i18nSrc.includes('class="auth-wrap" id="auth" hidden') && i18nSrc.includes('class="card auth-card"') && i18nSrc.includes('id="tab-signup"') && i18nSrc.includes('id="tab-signin"') && i18nSrc.includes('id="panel-signup"') && i18nSrc.includes('id="panel-signin" hidden') && i18nSrc.includes('id="f-signup"') && i18nSrc.includes('id="f-signin"') && !i18nSrc.includes('auth-grid') && /\.auth-card\s*\{[^}]*max-width:\s*520px/.test(rebrandCss) && rebrandCss.includes('.auth-tab.on'));
  check('auth card opens on demand: CTAs show signup, topbar sign-in shows login', i18nSrc.includes("showAuth('signup')") && i18nSrc.includes("showAuth('signin')") && i18nSrc.includes("getElementById('cta-start')") && i18nSrc.includes("getElementById('hero-cta')") && i18nSrc.includes("getElementById('nav-signin')") && i18nSrc.includes("getElementById('nav-cta')") && i18nSrc.includes("if (parts[0] === 'signup' || parts[0] === 'signin')") && i18nSrc.includes("renderLanding(parts[0])") && i18nSrc.includes('auth.scrollIntoView'));

  // --- five small fixes (2026-12-08): one regression check each ---
  // (a) Section modal: focus returns to the button that opened it.
  check('section modal returns focus to its opener on close (regression)', i18nSrc.includes('let secModalOpener = null') && i18nSrc.includes('secModalOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null') && i18nSrc.includes('secModalOpener.isConnected') && i18nSrc.includes('secModalOpener.focus({ preventScroll: true })') && i18nSrc.includes('secModalOpener = null;'));
  // (b) Rail: on the grid no rail tab is highlighted (the Gallery menu
  // item carries the highlight); tab clicks still highlight their tab.
  check('renderRail clears the rail-tab highlight on the grid (regression)', i18nSrc.includes("classList.toggle('on', gdView !== 'grid'") && i18nSrc.includes("x.getAttribute('data-rail-tab') === railTab") && i18nSrc.includes("(gdView === 'grid' ? ' on' : '')") && i18nSrc.includes("x.classList.toggle('on', x === b)"));
  // (c) Deck: the swipe path restarts the 6s timer like every other
  // manual navigation (arrows, dots, keyboard) — no path advances
  // sooner than 6s after a manual move.
  const swipeBlock = i18nSrc.slice(i18nSrc.indexOf("viewport.addEventListener('pointerup'"), i18nSrc.indexOf("viewport.addEventListener('pointercancel'"));
  check('deck swipe restarts the 6s auto-advance timer (regression)', swipeBlock.includes('go(idx + (dx < 0 ? 1 : -1))') && swipeBlock.includes('restartAuto()') && !i18nSrc.includes('setTimeout(startAuto, 3000)') && i18nSrc.includes("b.addEventListener('click', () => { go(i); restartAuto(); })") && i18nSrc.includes("prevBtn.addEventListener('click', () => { go(idx - 1); restartAuto(); })") && i18nSrc.includes("nextBtn.addEventListener('click', () => { go(idx + 1); restartAuto(); })"));
  // (d) FAQ slide: the five existing questions share the slide in two
  // balanced columns on desktop (3 + 2), one column on phones — no new
  // questions, no new answers.
  const faqBlock = i18nSrc.slice(i18nSrc.indexOf('class="faq deck-slide"'), i18nSrc.indexOf('class="faq deck-slide"') + 1200);
  check('FAQ slide is a balanced two-column list on desktop, one column on phones (regression)', faqBlock.includes('<div class="faq-list">') && ['faq_free_q', 'faq_long_q', 'faq_qual_q', 'faq_pass_q', 'faq_up_q'].every((k) => faqBlock.includes("t('" + k + "')")) && (faqBlock.match(/faq_[a-z]+_[qa]/g) || []).length === 10 && rebrandCss.includes('.faq-list { display: grid; grid-template-columns: 1fr 1fr;') && rebrandCss.includes('@media (max-width: 720px) { .faq-list { grid-template-columns: 1fr; } }') && /\.faq\s*\{[^}]*max-width:\s*1020px/.test(rebrandCss));
  // (e) Auth card: a visible close button hides the card and clears a
  // #/signup or #/signin hash via replaceState (no back-button step,
  // no reload); the label is translated (AR + EN).
  check('auth card has a close button that hides it and clears the signup/signin hash without a history step (regression)', i18nSrc.includes('id="auth-close"') && i18nSrc.includes("t('auth_close')") && i18nSrc.includes("auth_close: 'إغلاق'") && i18nSrc.includes("auth_close: 'Close'") && i18nSrc.includes('function hideAuth()') && i18nSrc.includes("document.getElementById('auth-close').onclick = () => hideAuth();") && i18nSrc.includes("if (location.hash === '#/signup' || location.hash === '#/signin')") && i18nSrc.includes("history.replaceState(null, '', location.pathname + location.search)") && rebrandCss.includes('.auth-close') && rebrandCss.includes('.auth-head'));
  check('scroll reveal uses IntersectionObserver and respects reduced motion', i18nSrc.includes("querySelectorAll('.reveal')") && i18nSrc.includes("classList.add('in-view')") && rebrandCss.includes('.reveal.in-view') && rebrandCss.includes('@media (prefers-reduced-motion: reduce)'));
  check('topbar CTA is Start free and opens the auth card (signup)', i18nSrc.includes("t('nav_cta')") && i18nSrc.includes('class="nav-cta" id="nav-cta"') && i18nSrc.includes("showAuth('signup')"));
  check('landing testimonials come only from the public API (no invented quotes)', i18nSrc.includes("api('/api/testimonials')") && i18nSrc.includes('id="testi-sec" hidden') && i18nSrc.includes('d.testimonials.map'));
  check('public stats endpoint returns counts only (no personal data)', rebrandServerJs.includes("app.get('/api/stats'") && rebrandServerJs.includes('res.json({ galleries: galleries.length, photos: files.length })') && rebrandServerJs.includes("app.get('/api/testimonials'") && rebrandServerJs.includes('listRecentTestimonials(6)'));
  check('landing FAQ answers match real site behavior', i18nSrc.includes('٧ أو ٣٠ أو ٩٠ يوم') && i18nSrc.includes('٢٠٠ صورة') && i18nSrc.includes('٢٥ ميجا') && i18nSrc.includes('من غير أي اشتراك'));

  // --- gallery rail + design + analytics + landing rebuild (2026-12-07) ---
  const railMig = fs.readFileSync(new URL('../supabase/migration-2026-12-07-gallery-rail-design.sql', import.meta.url), 'utf8');
  check('rail migration exists with the new gallery columns', ['show_event_date', 'guest_password_hash', 'show_snippets', 'allow_downloads', 'download_quality', 'download_pin', 'ai_index', 'cover_style', 'theme', 'grid_style'].every((c) => railMig.includes(c)) && railMig.includes('gallery_files') && railMig.includes('snippet') && railMig.includes("'share'"));
  check('rail menu + sub-pages exist in the client (sharing/downloads/AI/design/analytics)', i18nSrc.includes('GD_MENU') && i18nSrc.includes('function renderRail') && i18nSrc.includes('function sharingPageHtml') && i18nSrc.includes('function downloadsPageHtml') && i18nSrc.includes('function aiPageHtml') && i18nSrc.includes('function coverPageHtml') && i18nSrc.includes('function fontPageHtml') && i18nSrc.includes('function themePageHtml') && i18nSrc.includes('function gridPageHtml') && i18nSrc.includes('function analyticsPageHtml') && i18nSrc.includes('gd-rail-menu-item'));
  check('12 cover styles in server + client, CSS rules for every non-classic style', rebrandServerJs.includes("const COVER_STYLES = ['simple', 'middle', 'classic', 'story', 'line', 'frame', 'magazine', 'divider', 'borders', 'print', 'no-cover', 'classic2']") && ['simple', 'middle', 'classic', 'story', 'line', 'frame', 'magazine', 'divider', 'borders', 'print', 'no-cover', 'classic2'].every((s) => i18nSrc.includes("id: '" + s + "'")) && ['simple', 'middle', 'story', 'line', 'frame', 'magazine', 'divider', 'borders', 'print', 'no-cover', 'classic2'].every((s) => rebrandCss.includes('data-cover-style="' + s + '"')));
  check('12 themes in server + client with matching palettes', ['cream', 'ink', 'sage', 'blush', 'slate', 'sand', 'rose', 'forest', 'ocean', 'plum', 'amber', 'charcoal'].every((t) => rebrandServerJs.includes(t + ': { bg:') && i18nSrc.includes(t + ': { bg:')) && i18nSrc.includes('function themeVars') && i18nSrc.includes('--pub-bg'));
  check('13 cover fonts (8 original + 5 Pixells fonts) in server + client', rebrandServerJs.includes("'Libre Caslon Text'") && rebrandServerJs.includes("'Bebas Neue'") && rebrandServerJs.includes("'Forum'") && rebrandServerJs.includes("'Poppins'") && i18nSrc.includes('Libre Caslon Text') && i18nSrc.includes('Bebas Neue'));
  check('grid style options (direction/size/spacing) in client + CSS', i18nSrc.includes('GRID_DIRECTIONS') && i18nSrc.includes('GRID_SIZES') && i18nSrc.includes('GRID_SPACINGS') && i18nSrc.includes('data-grid-dir') && rebrandCss.includes('.pubgrid[data-grid-dir="horizontal"]') && rebrandCss.includes('.pubgrid[data-grid-size="large"]') && rebrandCss.includes('.pubgrid[data-grid-size="very-small"]') && rebrandCss.includes('--pub-gap'));
  check('AI search page: scan + faces + colors + rep picker in the client', i18nSrc.includes('function aiPageHtml') && i18nSrc.includes('function startAiScan') && i18nSrc.includes('function clusterFacesSmart') && i18nSrc.includes('function openRepPicker') && i18nSrc.includes('ai-faces') && i18nSrc.includes('ai-colors') && i18nSrc.includes('rep-modal') && rebrandCss.includes('.ai-face') && rebrandCss.includes('.ai-dot-') && rebrandCss.includes('.rep-grid'));
  check('analytics page: 4 tabs + days filter + CSV in the client', i18nSrc.includes('function analyticsPageHtml') && i18nSrc.includes('function analyticsCsv') && i18nSrc.includes('an-csv') && i18nSrc.includes('an-days') && rebrandCss.includes('.an-cards') && rebrandCss.includes('.an-table'));
  check('public gallery: face bar with selfie search + color chips, PIN modal, share, snippets', i18nSrc.includes('pub_face_search') && i18nSrc.includes('face-selfie') && i18nSrc.includes('face-colors') && i18nSrc.includes('function openPinModal') && i18nSrc.includes('function startZipDownload') && i18nSrc.includes('function downloadSinglePhoto') && i18nSrc.includes('id="share-btn"') && i18nSrc.includes('function loadSnippets') && rebrandCss.includes('.pub-snip-grid') && rebrandCss.includes('.face-color-chip'));
  check('landing rebuild: hero polaroids, Middle East showcase, timeline, trusted photographers', i18nSrc.includes('class="hero-photos"') && i18nSrc.includes('class="polaroid p1"') && i18nSrc.includes("sessionImg(SHOW_PHOTOS[0]") && i18nSrc.includes('class="me-showcase reveal"') && i18nSrc.includes('land_me_title') && i18nSrc.includes('class="timeline reveal"') && i18nSrc.includes('land_timeline_title') && i18nSrc.includes('class="trusted reveal"') && i18nSrc.includes("api('/api/photographers')") && rebrandCss.includes('.polaroid') && rebrandCss.includes('.me-showcase') && rebrandCss.includes('.trusted-row') && rebrandCss.includes('body.landing .topbar'));
  check('dark landing nav is scoped to body.landing (other pages keep the light nav)', rebrandCss.includes("body.landing .topbar { background: rgba(43, 33, 24, .94)") && i18nSrc.includes("classList.add('landing')") && i18nSrc.includes("classList.remove('landing')"));
  // Responsive: the rail becomes a drawer, sub-pages and the design
  // preview stack vertically, tables scroll instead of overflowing.
  check('responsive: rail drawer on phones (≤720px, translate + .open)', rebrandCss.includes('@media (max-width: 720px)') && /\.dash-side\s*\{[^}]*position:\s*fixed/.test(rebrandCss) && rebrandCss.includes('.dash-side.open'));
  check('responsive: design layout stacks with the preview on top (order -1)', /\.ds-layout\s*\{[^}]*flex-direction:\s*column/.test(rebrandCss) && /\.ds-preview-col\s*\{[^}]*order:\s*-1/.test(rebrandCss));
  check('responsive: sub-page cards, analytics toolbar and tables fit phones', rebrandCss.includes('.gd-sub-block { padding: 16px; }') && /\.an-toolbar\s*\{[^}]*flex-direction:\s*column/.test(rebrandCss) && rebrandCss.includes('.an-table-wrap { overflow-x: auto;') && rebrandCss.includes('.polaroid { flex: 1 1 0;'));
  check('responsive: no fixed pixel widths on the new sub-page rows (flex + min-width 0)', !/\.gd-link-row input\s*\{[^}]*width:\s*\d+px/.test(rebrandCss) && rebrandCss.includes('.gd-link-row input { flex: 1 1 auto; min-width: 0;') && rebrandCss.includes('.gd-pw-form input { flex: 1 1 140px; min-width: 0;'));
  check('responsive: modals fit the screen with scrolling (max-height + overflow)', /\.gal-modal\s*\{[^}]*max-height:\s*calc\(100vh - 32px\)[^}]*overflow-y:\s*auto/.test(rebrandCss));
  check('responsive: split cover styles stack on phones (story 1fr, frame/borders inset)', /\.pub-hero\[data-cover-style="story"\]\s*\{[^}]*grid-template-columns:\s*1fr/.test(rebrandCss) && rebrandCss.includes('.pub-hero[data-cover-style="frame"] .pub-hero-bg { inset: 12px; }'));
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
