// Shotak — auth helpers (same scheme as Coders/Mirsal).
//
// Passwords: scrypt hash `scrypt:<salt>:<hash>`, never stored plain.
// Sessions: stateless HMAC tokens `photographerId.exp.sig` (30 days),
// sent as `Authorization: Bearer <token>`. No session table, so it works
// unchanged on Vercel serverless.
//
// Gallery access tokens: `code.level.exp.sig` where sig =
// HMAC(secret, `gallery:<code>.<level>.<exp>`), 24h expiry. Level is
// 'client' (full: view + downloads) or 'guest' (view + favorites/picks,
// NO downloads). Legacy 3-part tokens (`code.exp.sig`) are still
// accepted as 'client'. Issued by POST /api/g/:code/unlock after the
// matching password checks out, and verified by the file / zip
// download endpoints.
export const GALLERY_LEVELS = ['client', 'guest'];
import crypto from 'node:crypto';

const TOKEN_TTL_SEC = 30 * 24 * 3600; // 30 days
const GALLERY_TOKEN_TTL_SEC = 24 * 3600; // 24 hours

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function checkPassword(pw, stored) {
  if (!stored || typeof stored !== 'string') return false;
  if (!stored.startsWith('scrypt:')) return false;
  const [, salt, hex] = stored.split(':');
  const hash = crypto.scryptSync(pw, salt, 64);
  const expected = Buffer.from(hex, 'hex');
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
}

export function issueToken(photographerId, secret) {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC;
  const sig = crypto.createHmac('sha256', secret).update(`${photographerId}.${exp}`).digest('hex');
  return `${photographerId}.${exp}.${sig}`;
}

export function verifyToken(token, secret) {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const photographerId = Number(parts[0]);
  const exp = Number(parts[1]);
  if (!Number.isFinite(photographerId) || !Number.isFinite(exp) || exp < Date.now() / 1000) return null;
  const sig = crypto.createHmac('sha256', secret).update(`${photographerId}.${exp}`).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(parts[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return photographerId;
}

export function issueGalleryToken(code, secret, level = 'client') {
  const lv = GALLERY_LEVELS.includes(level) ? level : 'client';
  const exp = Math.floor(Date.now() / 1000) + GALLERY_TOKEN_TTL_SEC;
  const sig = crypto.createHmac('sha256', secret).update(`gallery:${code}.${lv}.${exp}`).digest('hex');
  return `${code}.${lv}.${exp}.${sig}`;
}

// Returns the level ('client' | 'guest') when the token is valid,
// false otherwise. Legacy 3-part tokens verify as 'client'.
export function verifyGalleryToken(code, token, secret) {
  if (!token) return false;
  const parts = String(token).split('.');
  if (parts[0] !== code) return false;
  const exp = Number(parts[parts.length - 2]);
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  const sigBuf = Buffer.from(parts[parts.length - 1]);
  if (parts.length === 4 && GALLERY_LEVELS.includes(parts[1])) {
    const sig = crypto.createHmac('sha256', secret).update(`gallery:${code}.${parts[1]}.${exp}`).digest('hex');
    const a = Buffer.from(sig);
    if (a.length !== sigBuf.length || !crypto.timingSafeEqual(a, sigBuf)) return false;
    return parts[1];
  }
  if (parts.length === 3) {
    const sig = crypto.createHmac('sha256', secret).update(`gallery:${code}.${exp}`).digest('hex');
    const a = Buffer.from(sig);
    if (a.length !== sigBuf.length || !crypto.timingSafeEqual(a, sigBuf)) return false;
    return 'client';
  }
  return false;
}

export function getSecret(env = process.env) {
  return env.SESSION_SECRET || 'dev-only-insecure-secret-change-me';
}

// Gallery codes: 8 chars from an unambiguous alphabet (no 0/O/1/l),
// same alphabet as Coders invite codes. The code is the public part of
// a gallery's share link, so it is NOT secret — the password is.
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
export function genGalleryCode() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}
export const CODE_RE = /^[A-Za-z0-9]{8}$/;
