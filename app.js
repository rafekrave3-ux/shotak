// Shotak — client-delivery photo site for photographers.
// Flow: a photographer signs up, creates a gallery (title + password +
// expiry), uploads full-quality originals, and shares a link with a
// client. The client opens the link, enters the password, and downloads
// the photos from a page branded with the photographer's own logo.
//
// Originals are kept FULL quality — no compression (that is the point
// for photographers). Storage is Cloudflare R2 (same bucket as Mirsal,
// keys namespaced under shotak/); the local driver mirrors it on disk
// for tests. Expired galleries are deleted automatically: a daily cron
// (GET /api/cron/cleanup, Bearer CRON_SECRET) plus lazy cleanup when an
// expired gallery is accessed.
import express from 'express';
import multer from 'multer';
import archiver from 'archiver';
import sharp from 'sharp';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from './lib/db.js';
import { createStorage, mimeFromName, verifyUploadToken, signUploadToken } from './lib/storage.js';
import {
  hashPassword, checkPassword, issueToken, verifyToken,
  issueGalleryToken, verifyGalleryToken, getSecret,
} from './lib/auth.js';
import { createState, verifyState, verifyStateCookie, getStateNonce, oauthStateCookieName, getOrigin, getRedirectUri } from './lib/oauth.js';
import {
  getGoogleConfig, buildAuthUrl as buildGoogleAuthUrl,
  resolveIdentity as resolveGoogleIdentity,
} from './lib/google.js';
import {
  getFacebookConfig, buildAuthUrl as buildFacebookAuthUrl,
  resolveIdentity as resolveFacebookIdentity,
} from './lib/facebook.js';
import SITE_LOGO_PNG from './lib/logo-png.js';
import LAPTOP_PNG from './lib/laptop-png.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const SITE_URL = (process.env.SITE_URL || 'https://shotak.codersapp.site').replace(/\/$/, '');
const SECRET = getSecret();
// getSecret() falls back to a public literal when SESSION_SECRET is
// unset — that must never sign real tokens in production. Local dev
// and the test suite (which never sets NODE_ENV=production) keep the
// fallback so nothing breaks outside production.
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET is not set — refusing to start in production with the dev fallback secret');
}
// Site owner (admin panel): the photographer whose email matches
// ADMIN_EMAIL. Same pattern as Coders. When unset, the admin panel is
// disabled (admin endpoints answer 503) — set ADMIN_EMAIL on Vercel.
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
function isAdminEmail(email) {
  return !!ADMIN_EMAIL && String(email || '').trim().toLowerCase() === ADMIN_EMAIL;
}
// R2 free tier: 10 GB of storage, shared with Mirsal in the same bucket.
const FREE_TIER_GB = 10;
const GB = 1024 ** 3;
const EXPIRY_DAYS = [7, 30, 90];
const DEFAULT_EXPIRY_DAYS = 30;
const MAX_UPLOAD_BATCH = 200; // photos per upload batch (selection limit)
const MAX_PHOTO_BYTES = 25 * 1024 * 1024; // 25 MB each
const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB
// Image extensions accepted for photo uploads (validated at URL issuance).
// No SVG: an SVG served inline from the site origin is stored XSS, so
// SVGs are rejected at upload and any already-uploaded one is served
// as an attachment (see streamStoredFile).
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic', 'heif', 'tif', 'tiff', 'bmp', 'raw', 'cr2', 'nef', 'dng']);
// A direct-upload key: shotak/galleries/<id>/<uuid>-<sanitized name>.
const UPLOAD_KEY_RE = /^shotak\/galleries\/(\d+)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-.+$/;
// Returns the key when it belongs to this gallery, null otherwise.
function parseUploadKey(key, galleryId) {
  const m = UPLOAD_KEY_RE.exec(String(key || ''));
  if (!m || Number(m[1]) !== Number(galleryId)) return null;
  return m[0];
}

const db = createDb();
const storage = createStorage();

const app = express();
// Behind Vercel the app sits behind the edge proxy: without trust
// proxy, req.ip is the edge IP (one shared rate-limit bucket for every
// user) and req.protocol is http (upload fallback URLs built as http://
// get blocked as mixed content). One trusted hop (the Vercel edge).
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); next(); });

// ---- tiny in-memory rate limit (200 req / 60 s per IP on /api) ----
// The direct-upload receiver (/api/upload-put) is exempt: it is
// authorized by its own short-lived HMAC token, and a 200-photo batch
// would otherwise trip the per-minute cap with its 200 PUTs.
const hits = new Map();
// Per-minute API cap per IP (200 in production; tests raise it via
// RATE_LIMIT_MAX so the growing suite doesn't trip the limiter).
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX || 200) || 200;
app.use('/api', (req, res, next) => {
  if (req.path === '/upload-put') return next();
  const now = Date.now();
  const arr = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  arr.push(now); hits.set(req.ip, arr);
  if (arr.length > RATE_LIMIT_MAX) return res.status(429).json({ error: 'too many requests, try again in a minute' });
  next();
});

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---- per-target brute-force guard (unlock / signin / contact) ----
// Tighter than the general /api limiter: 20 attempts/minute per
// IP+target (target = gallery code for unlock, email for signin and
// contact). A real user never comes close — a wrong password a few
// times, a couple of contact sends — but a password-guessing loop
// hits the wall fast. BRUTE_FORCE_MAX raises it (the test suite uses
// the default: its heaviest per-target use is well under 20).
const BRUTE_FORCE_MAX = Number(process.env.BRUTE_FORCE_MAX || 20) || 20;
const bruteHits = new Map();
function bruteForceGuard(targetOf) {
  return (req, res, next) => {
    const key = `${req.ip}::${targetOf(req)}`;
    const now = Date.now();
    const arr = (bruteHits.get(key) || []).filter((t) => now - t < 60_000);
    arr.push(now);
    bruteHits.set(key, arr);
    if (arr.length > BRUTE_FORCE_MAX) return res.status(429).json({ error: 'too many attempts, try again in a minute' });
    next();
  };
}

// Run fn over items with at most `limit` in flight; results keep input
// order. Used where a loop of storage calls used to run one by one
// (ZIP HEAD checks) so a big gallery does not pay a round-trip per file.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

function safeName(name) {
  return String(name || 'photo').replace(/[^\w.\-() ]+/g, '_').slice(0, 120) || 'photo';
}

function logoUrl(photographer) {
  if (!photographer?.logo_key) return null;
  const v = crypto.createHash('md5').update(photographer.logo_key).digest('hex').slice(0, 8);
  return `/api/logo/${photographer.id}?v=${v}`;
}

function publicPhotographer(p) {
  if (!p) return null;
  return { id: p.id, name: p.name, email: p.email, logo_url: logoUrl(p), social_links: socialLinks(p), created_at: p.created_at, isAdmin: isAdminEmail(p.email) };
}

// Cover title fonts: curated elegant English fonts for the couple names
// on the gallery cover. The client picker shows each name in its own font;
// the server only accepts names from this allowlist.
const COVER_FONTS = ['Playfair Display', 'Cormorant Garamond', 'Great Vibes', 'Marcellus', 'Cinzel', 'EB Garamond', 'Libre Baskerville', 'Montserrat', 'Libre Caslon Text', 'Archivo Narrow', 'Bebas Neue', 'Forum', 'Poppins'];
const DEFAULT_COVER_FONT = 'Playfair Display';
function validCoverFont(v) { return typeof v === 'string' && COVER_FONTS.includes(v); }

// Cover styles (Pixells design tab): 12 styles for the public hero.
// Validated server-side; the client renders the same list.
const COVER_STYLES = ['simple', 'middle', 'classic', 'story', 'line', 'frame', 'magazine', 'divider', 'borders', 'print', 'no-cover', 'classic2'];
const DEFAULT_COVER_STYLE = 'classic';
function validCoverStyle(v) { return typeof v === 'string' && COVER_STYLES.includes(v); }
// Gallery themes: named palettes (bg / surface / ink / accent). The
// public gallery applies them live via CSS vars on the .pub root.
const THEMES = {
  cream: { bg: '#f7f2ea', surface: '#fdfaf3', ink: '#2b2118', accent: '#b08d57' },
  ink: { bg: '#2b2118', surface: '#3a2d20', ink: '#f7f2ea', accent: '#c9a86f' },
  sage: { bg: '#eef0e6', surface: '#f8f9f2', ink: '#2c3325', accent: '#7d8b6a' },
  blush: { bg: '#f9efe9', surface: '#fdf8f3', ink: '#3d2723', accent: '#b76e5a' },
  slate: { bg: '#e9edf1', surface: '#f6f8fa', ink: '#232c33', accent: '#5b7a99' },
  sand: { bg: '#f1e8d8', surface: '#faf5ea', ink: '#33291c', accent: '#a9803e' },
  rose: { bg: '#f7ecec', surface: '#fdf6f6', ink: '#3a2326', accent: '#a85d6e' },
  forest: { bg: '#e9efe7', surface: '#f4f7f2', ink: '#22301f', accent: '#4f7a4a' },
  ocean: { bg: '#e6eef4', surface: '#f2f7fa', ink: '#1e2c38', accent: '#3f7ea6' },
  plum: { bg: '#f0e9f0', surface: '#f8f3f8', ink: '#2e2230', accent: '#7a5a8a' },
  amber: { bg: '#f8f0dd', surface: '#fdf8ec', ink: '#33270f', accent: '#b07d2a' },
  charcoal: { bg: '#e8e8e8', surface: '#f5f5f5', ink: '#1c1c1c', accent: '#6b6b6b' },
};
const DEFAULT_THEME = 'cream';
function validTheme(v) { return typeof v === 'string' && Object.prototype.hasOwnProperty.call(THEMES, v); }
// Grid styles (Pixells design tab): direction + tile size + spacing.
// Validated server-side; stored as JSON in galleries.grid_style.
const GRID_DIRECTIONS = ['vertical', 'horizontal'];
const GRID_SIZES = ['large', 'normal', 'very-small'];
const GRID_SPACINGS = ['small', 'medium', 'large', 'very-large'];
const DEFAULT_GRID_STYLE = { direction: 'vertical', size: 'normal', spacing: 'medium' };
function validGridStyle(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && GRID_DIRECTIONS.includes(v.direction) && GRID_SIZES.includes(v.size) && GRID_SPACINGS.includes(v.spacing);
}
function cleanGridStyle(v) {
  if (!validGridStyle(v)) return false;
  return { direction: v.direction, size: v.size, spacing: v.spacing };
}
// Download quality (Pixells downloads tab): original, or web sizes.
const DOWNLOAD_QUALITIES = ['original', 'web1080', 'web2048'];
const WEB_SIZE = { web1080: 1080, web2048: 2048 };
function validDownloadQuality(v) { return typeof v === 'string' && DOWNLOAD_QUALITIES.includes(v); }
function webFileName(name) { return String(name).replace(/\.[^.]+$/, '') + '.jpg'; }
// Cover focal point: "50% 35%" — where the cover photo centers.
function cleanCoverFocal(v) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') return false;
  const m = v.trim().match(/^(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/);
  if (!m || Number(m[1]) > 100 || Number(m[2]) > 100) return false;
  return `${Number(m[1])}% ${Number(m[2])}%`;
}
// The owner's AI face index (scanned on the photographer's device):
// faces with descriptors + rep photo + per-photo boxes, and a dominant
// color per photo. Validated shape; the client never sends descriptors
// it did not compute. Descriptors are NEVER returned to clients.
function validAiIndex(v) {
  if (v == null) return true; // null clears the index
  if (typeof v !== 'object' || Array.isArray(v)) return false;
  if (!Array.isArray(v.faces) || v.faces.length > 500) return false;
  for (const f of v.faces) {
    if (!f || typeof f !== 'object') return false;
    if (typeof f.id !== 'string' || !f.id) return false;
    if (!Array.isArray(f.fileIds)) return false;
    if (f.descriptor !== undefined && (!Array.isArray(f.descriptor) || f.descriptor.length !== 128)) return false;
    if (f.repThumb !== undefined && typeof f.repThumb !== 'string') return false;
    if (f.repThumb && f.repThumb.length > 100000) return false;
  }
  if (v.colors !== undefined && (typeof v.colors !== 'object' || Array.isArray(v.colors))) return false;
  return true;
}
function cleanAiIndex(v) {
  if (v == null) return null;
  return {
    v: 1,
    scannedAt: typeof v.scannedAt === 'string' ? v.scannedAt : new Date().toISOString(),
    photoCount: typeof v.photoCount === 'number' ? v.photoCount : 0,
    faces: v.faces.map((f) => ({
      id: String(f.id),
      repFileId: f.repFileId == null ? null : Number(f.repFileId),
      repBox: (f.repBox && typeof f.repBox === 'object') ? { x: Number(f.repBox.x) || 0, y: Number(f.repBox.y) || 0, w: Number(f.repBox.w) || 0, h: Number(f.repBox.h) || 0 } : null,
      repThumb: typeof f.repThumb === 'string' ? f.repThumb : null,
      descriptor: Array.isArray(f.descriptor) ? f.descriptor.map((n) => Math.round(Number(n) * 1000) / 1000) : null,
      fileIds: f.fileIds.map((n) => Number(n)).filter((n) => Number.isFinite(n)),
      boxes: (f.boxes && typeof f.boxes === 'object') ? f.boxes : {},
    })),
    colors: (v.colors && typeof v.colors === 'object') ? v.colors : {},
  };
}

// Bride / groom name: null = empty/clear, false = invalid (not a string,
// or longer than 100 chars after trimming), otherwise the trimmed name.
function cleanCoupleName(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return false;
  const s = value.trim();
  if (!s) return null;
  if (s.length > 100) return false;
  return s;
}

// Couple-name slugs: the public gallery link reads the couple's names
// (e.g. /g/sara-ahmed) instead of the random code. Arabic first names
// are transliterated with Egyptian pronunciation. The common-names table
// covers the names people actually use; the letter map is the fallback
// (Arabic script omits short vowels, so a rare name comes out as a
// consonant skeleton — still unique and readable enough for a slug).
const AR_NAME_LATIN = {
  'محمد': 'mohamed', 'أحمد': 'ahmed', 'احمد': 'ahmed', 'مصطفى': 'mostafa',
  'محمود': 'mahmoud', 'حسن': 'hassan', 'حسين': 'hussein', 'علي': 'ali',
  'عمر': 'omar', 'عمرو': 'amr', 'خالد': 'khaled', 'كريم': 'karim',
  'يوسف': 'youssef', 'إسلام': 'islam', 'اسلام': 'islam', 'طارق': 'tarek',
  'سامح': 'sameh', 'هاني': 'hany', 'شريف': 'sherif', 'وليد': 'waleed',
  'ماجد': 'maged', 'أيمن': 'ayman', 'ايمن': 'ayman', 'هشام': 'hesham',
  'إبراهيم': 'ibrahim', 'ابراهيم': 'ibrahim', 'عبدالله': 'abdullah',
  'عبد الله': 'abdullah', 'سيد': 'sayed', 'رمضان': 'ramadan', 'جمال': 'gamal',
  'فتحي': 'fathy', 'ناصر': 'nasser', 'عادل': 'adel', 'أشرف': 'ashraf',
  'اشرف': 'ashraf', 'حمدي': 'hamdy', 'رضا': 'reda', 'سمير': 'samir',
  'فادي': 'fady', 'مينا': 'mina', 'بيشوي': 'bishoy', 'كيرلس': 'kirollos',
  'مارك': 'mark', 'جورج': 'george', 'مريم': 'mariam', 'سارة': 'sara',
  'فاطمة': 'fatma', 'فاطمه': 'fatma', 'نور': 'nour', 'ليلى': 'layla',
  'ليلي': 'layla', 'منى': 'mona', 'هدى': 'hoda', 'إيمان': 'eman',
  'ايمان': 'eman', 'رنا': 'rana', 'دينا': 'dina', 'سلمى': 'salma',
  'ياسمين': 'yasmine', 'أسماء': 'asmaa', 'اسماء': 'asmaa', 'شيماء': 'shaimaa',
  'ميرنا': 'mirna', 'ندى': 'nada', 'ريم': 'reem', 'هبة': 'heba',
  'آلاء': 'alaa', 'الاء': 'alaa', 'علاء': 'alaa', 'آية': 'aya',
  'ايه': 'aya', 'مها': 'maha', 'نجلاء': 'naglaa', 'عبير': 'abeer',
  'ولاء': 'walaa', 'دعاء': 'doaa', 'إسراء': 'esraa', 'اسراء': 'esraa',
  'رفيق': 'rafik', 'أميرة': 'amira', 'اميرة': 'amira', 'حبيبة': 'habiba',
  'جنى': 'jana', 'ملك': 'malak', 'فرح': 'farah',
};
const AR_LETTER_LATIN = {
  'ا': 'a', 'أ': 'a', 'إ': 'a', 'آ': 'a', 'ى': 'a', 'ب': 'b', 'ت': 't',
  'ث': 'th', 'ج': 'g', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'z', 'ر': 'r',
  'ز': 'z', 'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z',
  'ع': 'a', 'غ': 'gh', 'ف': 'f', 'ق': 'q', 'ك': 'k', 'ل': 'l', 'م': 'm',
  'ن': 'n', 'ه': 'h', 'ة': 'a',
};
function slugifyNameWord(word) {
  const w = String(word || '').trim().toLowerCase();
  if (!w) return '';
  if (AR_NAME_LATIN[w]) return AR_NAME_LATIN[w];
  let out = '';
  [...w].forEach((ch, i) => {
    if (ch === 'ي') { out += i === 0 ? 'y' : 'i'; return; }
    if (ch === 'و') { out += i === 0 ? 'w' : 'ou'; return; }
    if (AR_LETTER_LATIN[ch] !== undefined) { out += AR_LETTER_LATIN[ch]; return; }
    if (/[a-z0-9]/.test(ch)) { out += ch; return; }
    // anything else (punctuation, diacritics, ء ؤ ئ) is dropped
  });
  return out;
}
function slugifyName(name) {
  if (name === undefined || name === null) return '';
  const whole = String(name).trim().toLowerCase().replace(/\s+/g, ' ');
  if (AR_NAME_LATIN[whole]) return AR_NAME_LATIN[whole];
  return whole.split(' ').map(slugifyNameWord).filter(Boolean).join('-');
}
function coupleSlug(bride, groom) {
  const parts = [slugifyName(bride), slugifyName(groom)].filter(Boolean);
  return parts.length ? parts.join('-') : null;
}
async function ensureUniqueSlug(base, excludeId) {
  for (let i = 0; i < 100; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    const taken = await db.getGalleryBySlug(candidate);
    if (!taken || Number(taken.id) === Number(excludeId)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}
// Generate + persist a slug for a gallery that has couple names but no
// slug yet (new galleries, name edits, and older galleries on first
// open). Best-effort: a failure never breaks the request. Once set, a
// slug never changes on its own, so shared links keep working.
async function ensureGallerySlug(gallery) {
  try {
    if (!gallery || gallery.slug) return gallery ? gallery.slug || null : null;
    const base = coupleSlug(gallery.bride_name, gallery.groom_name);
    if (!base) return null;
    const slug = await ensureUniqueSlug(base, gallery.id);
    await db.updateGallery(gallery.id, { slug });
    return slug;
  } catch { return gallery && gallery.slug ? gallery.slug : null; }
}
function publicGalleryLink(g) {
  return `${SITE_URL}/g/${g.slug || g.code}`;
}

// Album pick limit: null = unlimited, otherwise an integer 1-500.
// Returns undefined (not present — leave alone), null (clear/unlimited),
// the integer, or false (invalid).
function cleanAlbumPickLimit(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value === 'boolean') return false;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 500) return false;
  return n;
}

// Event date (wedding / session date): undefined = not sent, null / '' =
// clear it, a YYYY-MM-DD string with a real calendar date = keep it,
// anything else = false (rejected with 400).
function cleanEventDate(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return false;
  return value.trim();
}

// Section title: 1-100 characters after trimming, anything else =
// false (rejected with 400).
function cleanSectionTitle(value) {
  if (value === undefined || value === null) return false;
  const s = String(value).trim();
  if (s.length < 1 || s.length > 100) return false;
  return s;
}

// Photographer social links (instagram/facebook/tiktok/whatsapp/website):
// stored as given, rendered as https links client-side. Only filled
// ones are exposed — an empty profile shows nothing.
const SOCIAL_FIELDS = ['instagram', 'facebook', 'tiktok', 'whatsapp', 'website'];
function socialLinks(p) {
  const out = {};
  for (const f of SOCIAL_FIELDS) {
    const v = typeof p?.[f] === 'string' ? p[f].trim() : '';
    if (v) out[f] = v;
  }
  return out;
}

// One social field from a PATCH body: null = empty/clear, false =
// invalid (too long, whitespace, or <>"'), otherwise the trimmed value.
function cleanSocial(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (s.length > 200 || /\s/.test(s) || /[<>"']/.test(s)) return false;
  return s;
}

function isExpired(gallery) {
  return Date.now() > new Date(gallery.expires_at).getTime();
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function requireAuth(req, res, next) {
  const token = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const photographerId = verifyToken(token, SECRET);
  if (!photographerId) return res.status(401).json({ error: 'sign in required' });
  const photographer = await db.getPhotographerById(photographerId);
  if (!photographer) return res.status(401).json({ error: 'sign in required' });
  req.photographer = photographer;
  next();
}

// Same as requireAuth, but a browser <img> cannot send an Authorization
// header — so for the owner file endpoint ONLY, the session token may
// ride in ?token= instead (the public gallery already does this with
// its own gallery token). Never used by any other route.
async function requireAuthOrQueryToken(req, res, next) {
  if ((req.get('Authorization') || '').trim()) return requireAuth(req, res, next);
  const photographerId = verifyToken(String(req.query.token || ''), SECRET);
  if (!photographerId) return res.status(401).json({ error: 'sign in required' });
  const photographer = await db.getPhotographerById(photographerId);
  if (!photographer) return res.status(401).json({ error: 'sign in required' });
  req.photographer = photographer;
  next();
}

// Owner admin panel: ADMIN_EMAIL must be set (503 when it is not — the
// panel is disabled, not open), then the caller must be signed in
// (401) and the admin (403). The 503 check runs first on purpose: an
// unconfigured admin panel answers the same to everyone.
async function requireAdmin(req, res, next) {
  if (!ADMIN_EMAIL) return res.status(503).json({ error: 'admin panel is not configured (ADMIN_EMAIL)' });
  return requireAuth(req, res, () => {
    if (!isAdminEmail(req.photographer.email)) return res.status(403).json({ error: 'admin only' });
    next();
  });
}

// ---- bucket usage (admin overview) ----
// Pure function, unit-tested: split a full bucket listing into Shotak
// vs Mirsal and attribute bytes to photographers.
//   objects:      [{key, size}] — the whole bucket listing (ground truth)
//   files:        [{r2_key, gallery_id, size_bytes}] — all DB gallery files
//   galleries:    [{id, photographer_id}]
//   photographers:[{id, name, email}]
// A file's size comes from the listing when its key is there; when the
// key is missing from the bucket (orphaned DB row), the DB size_bytes
// is used instead — the per-user numbers stay honest while the totals
// always reflect the real bucket. Logo files (shotak/logos/<id>-...)
// count toward their photographer's bytes too.
// Returns { totalBytes, shotakBytes, mirsalBytes, byUser, sizeByKey }
// (byUser: [{userId, name, email, galleries, photos, bytes}]).
export function computeBucketUsage(objects, files, galleries, photographers) {
  const sizeByKey = new Map();
  let totalBytes = 0;
  let shotakBytes = 0;
  for (const o of objects || []) {
    const size = Number(o.size) || 0;
    sizeByKey.set(o.key, size);
    totalBytes += size;
    if (String(o.key).startsWith('shotak/')) shotakBytes += size;
  }
  const mirsalBytes = totalBytes - shotakBytes;
  const ownerOfGallery = new Map((galleries || []).map((g) => [Number(g.id), Number(g.photographer_id)]));
  const perUser = new Map();
  const ensureUser = (id) => {
    if (!perUser.has(id)) {
      const p = (photographers || []).find((x) => Number(x.id) === Number(id));
      perUser.set(id, { userId: Number(id), name: p?.name || null, email: p?.email || null, galleries: 0, photos: 0, bytes: 0 });
    }
    return perUser.get(id);
  };
  const galleryPhotoCount = new Map();
  const galleryBytes = new Map();
  for (const f of files || []) {
    const owner = ownerOfGallery.get(Number(f.gallery_id));
    if (owner == null) continue;
    const size = sizeByKey.has(f.r2_key) ? sizeByKey.get(f.r2_key) : (Number(f.size_bytes) || 0);
    const u = ensureUser(owner);
    u.photos += 1;
    u.bytes += size;
    galleryPhotoCount.set(Number(f.gallery_id), (galleryPhotoCount.get(Number(f.gallery_id)) || 0) + 1);
    galleryBytes.set(Number(f.gallery_id), (galleryBytes.get(Number(f.gallery_id)) || 0) + size);
  }
  for (const g of galleries || []) {
    ensureUser(Number(g.photographer_id)).galleries += 1;
  }
  // Photographer logos (shotak/logos/<photographerId>-<rand>.<ext>).
  for (const o of objects || []) {
    const m = /^shotak\/logos\/(\d+)-/.exec(String(o.key));
    if (m) ensureUser(Number(m[1])).bytes += Number(o.size) || 0;
  }
  const byUser = [...perUser.values()].sort((a, b) => b.bytes - a.bytes || a.userId - b.userId);
  return { totalBytes, shotakBytes, mirsalBytes, byUser, sizeByKey, galleryBytes };
}

// Bucket listing, cached 5 minutes in memory: listing the whole bucket
// is the slow part (one ListObjectsV2 walk), so every admin endpoint
// shares one cached listing and `?fresh=1` forces a re-list. The DB
// lists (photographers / galleries / files) are loaded fresh per call —
// only the bucket walk is cached.
let bucketListCache = { at: 0, objects: null };
const BUCKET_CACHE_MS = 5 * 60 * 1000;
async function getBucketObjects(fresh) {
  const now = Date.now();
  if (!fresh && bucketListCache.objects && now - bucketListCache.at < BUCKET_CACHE_MS) return bucketListCache.objects;
  const objects = await storage.listObjects('');
  bucketListCache = { at: now, objects };
  return objects;
}
// Full admin dataset: DB lists (fresh) + bucket usage. Returns
// { usage, source, photographers, galleries, files } — source is
// 'bucket' when the listing succeeded, 'database' when it failed and
// sizes fell back to DB size_bytes (then mirsalBytes is null: Mirsal's
// files are not in Shotak's DB).
async function getAdminUsage(fresh) {
  const [photographers, galleries, files] = await Promise.all([
    db.listPhotographers(), db.listAllGalleries(), db.listAllGalleryFiles(),
  ]);
  try {
    const objects = await getBucketObjects(fresh);
    return { usage: computeBucketUsage(objects, files, galleries, photographers), source: 'bucket', photographers, galleries, files };
  } catch {
    const totalBytes = (files || []).reduce((s, f) => s + (Number(f.size_bytes) || 0), 0);
    const usage = { ...computeBucketUsage([], files, galleries, photographers), totalBytes, shotakBytes: totalBytes, mirsalBytes: null };
    return { usage, source: 'database', photographers, galleries, files };
  }
}

// ?page= / ?limit= for the admin lists (defaults 1 / 20, limit max 100).
function parsePage(req) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  return { page, limit };
}
function paginate(rows, page, limit) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, pages);
  return {
    rows: rows.slice((safePage - 1) * limit, safePage * limit),
    page: safePage, limit, total, pages,
  };
}

// Stream a stored photo straight through the server (no presigned
// redirect): correct Content-Type, inline display, cacheable for a day.
// Used when ?direct=1 — the thumbnail path browsers can rely on.
// Defense-in-depth: an SVG is NEVER served inline from this origin
// (an SVG document can run scripts) — already-uploaded SVGs are
// forced to download as an attachment whatever disposition the
// caller asked for.
async function streamStoredFile(req, res, file, disposition) {
  const head = await storage.headObject(file.r2_key);
  if (!head.exists) return res.status(404).json({ error: 'photo not found' });
  const obj = await storage.getObject(file.r2_key);
  const contentType = obj.contentType || mimeFromName(file.filename);
  const ext = String(file.filename || '').split('.').pop().toLowerCase();
  const isSvg = ext === 'svg' || contentType === 'image/svg+xml';
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', obj.size);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('Content-Disposition', isSvg
    ? `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`
    : disposition);
  obj.stream.pipe(res);
}

// Thumbnails: small JPEGs (~800px wide) served in every grid so a
// 100-photo gallery loads in seconds instead of downloading full
// originals (up to 25MB each). Deterministic key under the gallery
// prefix, so prefix deletes and expiry cleanup cover it with no DB
// migration — and old photos get thumbs lazily on first view.
const THUMB_WIDTH = 800;
const THUMB_QUALITY = 80;
function thumbKeyFor(file) {
  return `shotak/galleries/${file.gallery_id}/thumbs/${file.id}.jpg`;
}
async function streamThumbnail(req, res, file, opts = {}) {
  const key = thumbKeyFor(file);
  const head = await storage.headObject(key).catch(() => ({ exists: false, size: 0 }));
  if (head.exists) {
    const obj = await storage.getObject(key);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', obj.size);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Content-Disposition', `inline; filename="thumb-${file.id}.jpg"`);
    return obj.stream.pipe(res);
  }
  // Lazy generation: first view of an old photo is slow once, then fast
  // forever (the thumb is cached in R2). Any failure falls back to the
  // original — a thumb problem must never break the grid.
  try {
    const orig = await storage.getObject(file.r2_key);
    const chunks = [];
    for await (const chunk of orig.stream) chunks.push(chunk);
    const buf = Buffer.concat(chunks);
    const thumb = await sharp(buf).rotate().resize({ width: THUMB_WIDTH, withoutEnlargement: true }).jpeg({ quality: THUMB_QUALITY }).toBuffer();
    await storage.putObject(key, thumb, 'image/jpeg').catch(() => {});
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', thumb.length);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Content-Disposition', `inline; filename="thumb-${file.id}.jpg"`);
    return res.end(thumb);
  } catch (err) {
    console.error('thumbnail failed, serving original', file.id, err?.message || err);
    if (opts.noOriginalFallback) {
      // Public cover: a failed thumb must NOT expose the full original.
      return res.status(503).json({ error: 'thumbnail unavailable' });
    }
    return streamStoredFile(req, res, file, `inline; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
  }
}

// The gallery's cover photo: the photographer's pick, else the first
// photo. Only ever used for the public cover thumbnail — never the
// full list.
function coverFileFor(gallery, files) {
  return files.find((f) => f.id === Number(gallery.cover_file_id)) || files[0] || null;
}

// Gallery settings with defaults: rows created before a migration (or
// on the local driver) lack the new columns — every read fills the
// defaults so the public page and the owner rail never see undefined.
// Never includes secrets (no password hash, no download PIN).
function gallerySettings(g) {
  return {
    show_event_date: g.show_event_date !== false,
    guest_password_set: !!g.guest_password_hash,
    show_snippets: g.show_snippets === true,
    allow_downloads: g.allow_downloads !== false,
    allow_zip: g.allow_zip !== false,
    allow_single: g.allow_single !== false,
    download_quality: validDownloadQuality(g.download_quality) ? g.download_quality : 'original',
    download_pin_enabled: g.download_pin_enabled === true,
    pin_for_zip: g.pin_for_zip !== false,
    pin_for_single: g.pin_for_single !== false,
    pin_for_client: g.pin_for_client === true,
    download_limit_enabled: g.download_limit_enabled === true,
    download_limit: (typeof g.download_limit === 'number' && g.download_limit >= 1 && g.download_limit <= 500) ? g.download_limit : null,
    ai_search_enabled: g.ai_search_enabled !== false,
    face_login_enabled: g.face_login_enabled === true,
    cover_style: validCoverStyle(g.cover_style) ? g.cover_style : DEFAULT_COVER_STYLE,
    cover_focal: typeof g.cover_focal === 'string' ? g.cover_focal : null,
    theme: validTheme(g.theme) ? g.theme : DEFAULT_THEME,
    grid_style: validGridStyle(g.grid_style) ? g.grid_style : DEFAULT_GRID_STYLE,
  };
}
// The public-safe AI index: faces with rep thumb + counts + file ids,
// colors per file — NEVER the descriptors (those stay server-side).
function publicAiIndex(g) {
  const idx = g.ai_index;
  if (!idx || typeof idx !== 'object' || !Array.isArray(idx.faces)) return null;
  return {
    scannedAt: idx.scannedAt || null,
    photoCount: idx.photoCount || 0,
    faces: idx.faces.map((f) => ({ id: f.id, thumb: f.repThumb || null, count: (f.fileIds || []).length, fileIds: (f.fileIds || []).map(Number) })),
    colors: (idx.colors && typeof idx.colors === 'object') ? idx.colors : {},
  };
}
// The owner-safe AI index: everything the rail needs (rep photo, boxes
// per photo, colors) — still no descriptors; matching happens server-side.
function ownerAiIndex(g) {
  const pub = publicAiIndex(g);
  if (!pub) return null;
  const idx = g.ai_index;
  return {
    ...pub,
    faces: idx.faces.map((f, i) => ({
      ...pub.faces[i],
      repFileId: f.repFileId ?? null,
      repBox: f.repBox || null,
      boxes: (f.boxes && typeof f.boxes === 'object') ? f.boxes : {},
    })),
  };
}
// Face matching (selfie search + face login): Euclidean distance
// between 128-d descriptors; < 0.6 is the same person (the same
// threshold the on-device clustering uses).
function faceDistance(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return Infinity;
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Number(a[i]) - Number(b[i]);
    if (!Number.isFinite(d)) return Infinity;
    s += d * d;
  }
  return Math.sqrt(s);
}
function matchFaceDescriptor(gallery, descriptor) {
  const idx = gallery.ai_index;
  if (!idx || !Array.isArray(idx.faces)) return null;
  if (!Array.isArray(descriptor) || descriptor.length !== 128) return null;
  for (const f of idx.faces) {
    if (!Array.isArray(f.descriptor) || f.descriptor.length !== 128) continue;
    if (faceDistance(descriptor, f.descriptor) < 0.6) return f;
  }
  return null;
}

// Web-size downloads (Pixells downloads tab): 1080px / 2048px JPEGs,
// generated lazily from the original and cached in R2 like thumbs
// (same prefix, so expiry cleanup and prefix deletes cover them).
const WEB_QUALITY = 82;
function webKeyFor(file, size) {
  return `shotak/galleries/${file.gallery_id}/web/${size}/${file.id}.jpg`;
}
async function webSizeBuffer(file, size) {
  const key = webKeyFor(file, size);
  const head = await storage.headObject(key).catch(() => ({ exists: false, size: 0 }));
  if (head.exists) {
    const obj = await storage.getObject(key);
    const chunks = [];
    for await (const chunk of obj.stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  const orig = await storage.getObject(file.r2_key);
  const chunks = [];
  for await (const chunk of orig.stream) chunks.push(chunk);
  const buf = Buffer.concat(chunks);
  const out = await sharp(buf).rotate().resize({ width: size, withoutEnlargement: true }).jpeg({ quality: WEB_QUALITY }).toBuffer();
  await storage.putObject(key, out, 'image/jpeg').catch(() => {});
  return out;
}
async function streamWebSize(req, res, file, size, opts = {}) {
  try {
    const buf = await webSizeBuffer(file, size);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', buf.length);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    // `inline` is the public ?direct=1 preview path (an <img> src);
    // downloads stay attachment. `noOriginalFallback` is the same
    // path: a failed preview must NEVER fall back to the full original
    // for a guest token — it answers 503 instead.
    const dispKind = opts.inline ? 'inline' : 'attachment';
    res.setHeader('Content-Disposition', `${dispKind}; filename*=UTF-8''${encodeURIComponent(webFileName(file.filename))}`);
    return res.end(buf);
  } catch (err) {
    console.error('web size failed', file.id, err?.message || err);
    if (opts.noOriginalFallback) return res.status(503).json({ error: 'preview unavailable' });
    return streamStoredFile(req, res, file, `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
  }
}

// Public gallery lookup: 404 unknown or unpublished. An expired
// gallery answers 410 with error 'expired' (not a plain 404) so the
// client can render a dedicated expired message. Never leaks the file
// list or the password hash. An expired gallery is deleted in the
// background (files verified gone from the cloud first, then rows) so
// its photos never linger after the deadline — the 410 is sent
// immediately either way. An unpublished gallery is NOT deleted — the
// photographer only hid it; it comes back when they publish it again.
async function loadPublicGallery(code, res) {
  // The public address accepts the couple-name slug or the original code.
  const gallery = (await db.getGalleryByCode(code)) || (await db.getGalleryBySlug(code));
  if (!gallery) { res.status(404).json({ error: 'gallery not found' }); return null; }
  if (gallery.published === false) { res.status(404).json({ error: 'gallery not found' }); return null; }
  if (isExpired(gallery)) {
    cleanupExpiredGallery(gallery);
    res.status(410).json({ error: 'expired' });
    return null;
  }
  return gallery;
}

// Verified cloud delete: delete, then LIST to confirm the prefix is
// really empty; retry once if objects remain. A delete that silently
// did nothing (or threw) must never look like success — the caller
// decides what to do with { cloudDeleted: false, remaining }.
// remaining is the number of keys still listed (capped at 1000);
// -1 when even listing failed and the state is unknown.
async function deleteGalleryFromCloud(galleryId) {
  const prefix = `shotak/galleries/${galleryId}/`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await storage.deletePrefix(prefix); } catch { /* verify below */ }
    const remaining = await storage.listKeys(prefix, 1).catch(() => null);
    if (remaining && remaining.length === 0) return { cloudDeleted: true, remaining: 0 };
  }
  const rest = await storage.listKeys(prefix, 1000).catch(() => null);
  return { cloudDeleted: false, remaining: rest ? rest.length : -1 };
}

// Same pattern for one photo: delete, then HEAD must report not-exists.
async function deletePhotoFromCloud(r2Key) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await storage.deleteObject(r2Key); } catch { /* verify below */ }
    const head = await storage.headObject(r2Key).catch(() => null);
    if (head && !head.exists) return { cloudDeleted: true };
  }
  return { cloudDeleted: false };
}

// Same pattern for a photo's cached thumbnail (no-op when no thumb was
// ever generated: deleting a missing key is fine and HEAD confirms it).
async function deleteThumbFromCloud(file) {
  const key = thumbKeyFor(file);
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await storage.deleteObject(key); } catch { /* verify below */ }
    const head = await storage.headObject(key).catch(() => null);
    if (head && !head.exists) return { cloudDeleted: true };
  }
  return { cloudDeleted: false };
}

// Delete one expired gallery's files + rows. The DB row is only
// deleted when the cloud is VERIFIED empty — otherwise the row stays
// expired and the next access / cron run retries. Never throws: a
// cleanup failure must never break the response the caller waits for.
async function cleanupExpiredGallery(gallery) {
  try {
    const cloud = await deleteGalleryFromCloud(gallery.id);
    if (!cloud.cloudDeleted) return;
    await db.deleteGallery(gallery.id);
  } catch { /* never break the caller */ }
}

// Delete every expired gallery: R2 objects first (verified), then the
// DB rows (which cascade to files, favorites, events and testimonials).
// A gallery whose cloud is NOT verified empty keeps its DB row and is
// reported in pendingCloudDelete so the next run retries it.
async function deleteExpiredGalleries() {
  const expired = await db.listExpiredGalleries();
  const deleted = [];
  const pendingCloudDelete = [];
  let deletedFiles = 0;
  for (const g of expired) {
    const files = await db.listGalleryFiles(g.id).catch(() => []);
    const cloud = await deleteGalleryFromCloud(g.id);
    if (!cloud.cloudDeleted) {
      pendingCloudDelete.push({ id: g.id, remainingFiles: cloud.remaining });
      continue;
    }
    const ok = await db.deleteGallery(g.id).catch(() => false);
    if (ok) { deleted.push(g.id); deletedFiles += files.length; }
  }
  return { deletedGalleries: deleted.length, deletedFiles, deleted, pendingCloudDelete };
}

// Anonymous client identity: a random ref the client page generates and
// keeps in localStorage (1-64 chars, letters/digits/-/_). It links one
// client's favorites + opinion across visits — no accounts for clients.
function validClientRef(ref) {
  return typeof ref === 'string' && ref.length >= 1 && ref.length <= 64 && /^[A-Za-z0-9_-]+$/.test(ref);
}

// Gallery token for the public endpoints: ?token= (links) or body.token.
function galleryTokenFrom(req) {
  return req.query?.token || req.body?.token || '';
}

// Public gallery endpoint that needs a valid gallery token (favorites /
// testimonials). Returns the gallery or sends the error itself.
async function loadTokenGallery(req, res) {
  const gallery = await loadPublicGallery(req.params.code, res);
  if (!gallery) return null;
  if (!verifyGalleryToken(gallery.code, galleryTokenFrom(req), SECRET)) {
    res.status(401).json({ error: 'access token required' });
    return null;
  }
  return gallery;
}
// The access level of the caller's gallery token ('client' | 'guest'),
// or false when the token is missing/invalid.
function tokenLevelFor(gallery, req) {
  return verifyGalleryToken(gallery.code, galleryTokenFrom(req), SECRET);
}

// Download gate (Pixells downloads tab): who may download, in what
// quality, behind which PIN, within which limit. Returns null when the
// download is allowed, or {status, error} to send. `kind` is 'zip' or
// 'single'. `fileCount` is the gallery's photo count — a ZIP consumes
// the whole allowance at once. The PIN: guests may download only with
// the PIN (when enabled for that kind); clients download freely unless
// pin_for_client is on, in which case they need the PIN too.
async function downloadGate(gallery, level, kind, pin, clientRef, fileCount) {
  const s = gallerySettings(gallery);
  if (!s.allow_downloads) return { status: 403, error: 'downloads are disabled for this gallery' };
  if (kind === 'zip' && !s.allow_zip) return { status: 403, error: 'whole-gallery downloads are disabled' };
  if (kind === 'single' && !s.allow_single) return { status: 403, error: 'single-photo downloads are disabled' };
  const pinNeeded = s.download_pin_enabled && ((kind === 'zip' && s.pin_for_zip) || (kind === 'single' && s.pin_for_single));
  if (pinNeeded) {
    const needPin = level === 'guest' || s.pin_for_client;
    if (needPin && (!pin || String(pin) !== String(gallery.download_pin || ''))) {
      return { status: 403, error: 'download PIN required' };
    }
  } else if (level !== 'client') {
    return { status: 403, error: 'downloads need the client password' };
  }
  if (s.download_limit_enabled && s.download_limit != null) {
    if (!validClientRef(clientRef)) return { status: 403, error: 'client reference required' };
    const used = await db.countDownloadsByClient(gallery.id, clientRef, fileCount);
    const cost = kind === 'zip' ? Math.max(1, Number(fileCount) || 0) : 1;
    if (used + cost > s.download_limit) return { status: 403, error: 'download limit reached' };
  }
  return null;
}

// Fire-and-forget activity log — a logging failure must never break the
// action the client actually came for (unlock / download / zip).
// Returns the write promise so the download/ZIP paths can await it
// before streaming (shrinks the parallel-download race window on the
// limit check); callers that do not await it keep the old behaviour.
function fireEvent(galleryId, type, fileId, clientRef) {
  try {
    return Promise.resolve(db.logGalleryEvent(galleryId, type, fileId || null, clientRef || null)).catch(() => {});
  } catch { return Promise.resolve(); }
}

// ---- API ----
app.get('/api/health', (req, res) => res.json({ ok: true, db: db.kind, storage: storage.kind, now: new Date().toISOString() }));

// Daily cleanup cron (see vercel.json — 03:00 UTC): deletes every
// expired gallery's photos + rows. Protected by CRON_SECRET: 503 when
// the secret is not configured, 401 when it is missing or wrong.
app.get('/api/cron/cleanup', ah(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(503).json({ error: 'cleanup is not configured' });
  const provided = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!provided || provided !== secret) return res.status(401).json({ error: 'invalid cron secret' });
  res.json(await deleteExpiredGalleries());
}));

// Site logo + favicon (bronze aperture mark). Served from base64 text;
// the ?v= hash changes only when the logo file changes.
app.get('/api/site-logo.png', (req, res) => {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.end(Buffer.from(SITE_LOGO_PNG, 'base64'));
});

// Landing showcase laptop photo (transparent PNG, the user's own laptop).
// Served from base64 text like the logo; only the landing page loads it.
app.get('/api/laptop.png', (req, res) => {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.end(Buffer.from(LAPTOP_PNG, 'base64'));
});

// Gallery share preview: Vercel rewrites /g/:code here (see vercel.json).
// Crawlers (WhatsApp, Telegram, ...) cannot run the SPA, so this returns
// a small HTML shell carrying Open Graph tags for the gallery; real
// browsers are sent on to the hash route instantly (JS + meta refresh).
// The cover photo is deliberately NOT the preview image: gallery photos
// are password-protected and have no public URL, so the site logo is
// the preview image for every gallery. Unknown or expired galleries get
// the clean site-wide card and a redirect home instead of an error page.
function ogShell({ title, desc, url, redirect }) {
  const e = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const logo = SITE_URL + '/api/site-logo.png';
  return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
    '<title>' + e(title) + '</title>' +
    '<meta property="og:type" content="website">' +
    '<meta property="og:site_name" content="Shotak">' +
    '<meta property="og:title" content="' + e(title) + '">' +
    '<meta property="og:description" content="' + e(desc) + '">' +
    '<meta property="og:url" content="' + e(url) + '">' +
    '<meta property="og:image" content="' + e(logo) + '">' +
    '<meta property="og:image:width" content="512">' +
    '<meta property="og:image:height" content="512">' +
    '<meta name="twitter:card" content="summary_large_image">' +
    '<meta name="twitter:title" content="' + e(title) + '">' +
    '<meta name="twitter:description" content="' + e(desc) + '">' +
    '<meta name="twitter:image" content="' + e(logo) + '">' +
    '<meta http-equiv="refresh" content="0; url=' + e(redirect) + '">' +
    '<link rel="canonical" href="' + e(url) + '">' +
    '</head><body><p><a href="' + e(redirect) + '">Open the gallery</a></p>' +
    '<script>location.replace(' + JSON.stringify(redirect) + ');</script>' +
    '</body></html>';
}
const SITE_OG = {
  title: 'Shotak — سلّم صورك لعملائك بسهولة',
  desc: 'Shotak — موقع تسليم الصور للمصورين: جلسة التصوير توصل لعميلك بلينك وباسورد، بسرعة وبدون وجع دماغ. الصور الأصلية بجودتها الكاملة.',
};
app.get('/g/:code', ah(async (req, res) => {
  const code = String(req.params.code || '');
  const gallery = code ? ((await db.getGalleryByCode(code)) || (await db.getGalleryBySlug(code))) : null;
  // Unknown, expired, or unpublished: the same generic site-wide card
  // (no couple names, no title, no photo count) — an unpublished
  // gallery must not leak its names through the preview.
  if (!gallery || isExpired(gallery) || gallery.published === false) {
    if (gallery && isExpired(gallery)) cleanupExpiredGallery(gallery);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(ogShell({ title: SITE_OG.title, desc: SITE_OG.desc, url: SITE_URL + '/', redirect: '/' }));
  }
  const canon = gallery.slug || gallery.code;
  const b = (gallery.bride_name || '').trim(), g = (gallery.groom_name || '').trim();
  const couple = (b && g) ? (b + ' & ' + g) : (b || g || gallery.title || 'Gallery');
  const files = await db.listGalleryFiles(gallery.id).catch(() => []);
  const title = couple + ' — Shotak';
  const desc = files.length + ' photos · Shotak — photo delivery for photographers';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(ogShell({ title, desc, url: SITE_URL + '/g/' + canon, redirect: '/#/g/' + canon }));
}));

// ---- auth ----
app.post('/api/auth/signup', ah(async (req, res) => {
  const { email, password, name } = req.body || {};
  if (!isValidEmail(email)) return res.status(400).json({ error: 'a valid email is required' });
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'password must be at least 8 characters' });
  if (!name || String(name).trim().length < 1 || String(name).length > 100) return res.status(400).json({ error: 'name is required (1-100 characters)' });
  const existing = await db.getPhotographerByEmail(String(email).toLowerCase());
  if (existing) return res.status(409).json({ error: 'this email is already registered — sign in instead' });
  let photographer;
  try {
    photographer = await db.createPhotographer({
      email: String(email).toLowerCase(),
      password_hash: hashPassword(String(password)),
      name: String(name).trim(),
    });
  } catch (e) {
    // Race with a parallel signup for the same email (unique constraint).
    if (String(e.message).includes('duplicate') || e.code === '23505') {
      return res.status(409).json({ error: 'this email is already registered — sign in instead' });
    }
    throw e;
  }
  res.status(201).json({ token: issueToken(photographer.id, SECRET), photographer: publicPhotographer(photographer) });
}));

app.post('/api/auth/signin', bruteForceGuard((req) => String(req.body?.email || '').toLowerCase() || 'unknown'), ah(async (req, res) => {
  const { email, password } = req.body || {};
  const photographer = isValidEmail(email) ? await db.getPhotographerByEmail(String(email).toLowerCase()) : null;
  if (!photographer || !checkPassword(String(password || ''), photographer.password_hash)) {
    return res.status(401).json({ error: 'wrong email or password' });
  }
  res.json({ token: issueToken(photographer.id, SECRET), photographer: publicPhotographer(photographer) });
}));

// ---- social sign-in (Google + Facebook, OAuth 2.0) ----
// Which providers are configured (client id + secret in env). The
// landing page only renders buttons for configured providers.
const OAUTH = {
  google: { getConfig: getGoogleConfig, buildAuthUrl: buildGoogleAuthUrl, resolveIdentity: resolveGoogleIdentity },
  facebook: { getConfig: getFacebookConfig, buildAuthUrl: buildFacebookAuthUrl, resolveIdentity: resolveFacebookIdentity },
};

app.get('/api/auth/providers', (req, res) => {
  const out = {};
  for (const [name, p] of Object.entries(OAUTH)) out[name] = p.getConfig().configured;
  res.json(out);
});

// Step 1: redirect to the provider. 503 when that provider is not
// configured, 404 for an unknown provider name.
app.get('/api/auth/:provider', ah(async (req, res) => {
  const p = OAUTH[req.params.provider];
  if (!p) return res.status(404).json({ error: 'unknown provider' });
  const cfg = p.getConfig();
  if (!cfg.configured) return res.status(503).json({ error: 'social sign-in is not configured for ' + req.params.provider });
  const redirectUri = getRedirectUri(req, req.params.provider);
  if (!redirectUri) return res.status(400).json({ error: 'this origin is not allowed for social sign-in' });
  const state = createState(SECRET, req.params.provider);
  // Bind this flow to this browser: the state's nonce rides in a
  // short-lived HttpOnly cookie (SameSite=Lax) and the callback only
  // accepts a state whose nonce matches it — otherwise an attacker
  // could complete a victim's browser with the attacker's own login.
  // Secure only on https origins so local http dev keeps working.
  const nonce = getStateNonce(state);
  const secure = String(getOrigin(req) || '').startsWith('https://');
  res.cookie(oauthStateCookieName(req.params.provider), nonce, {
    httpOnly: true, sameSite: 'lax', maxAge: 10 * 60 * 1000,
    path: `/api/auth/${req.params.provider}/callback`, secure,
  });
  res.redirect(p.buildAuthUrl({ ...cfg, redirectUri, state }));
}));

// Step 2 (shared by Google + Facebook): verify the state, exchange the
// code, resolve the identity, then find-or-create the photographer by
// email. An existing account signs in as-is — its password is never
// touched. A new account is created with password_hash null and
// auth_provider set. The session token rides back in the URL fragment
// (/#auth=<token>) so it never hits the server logs.
async function handleOAuthCallback(provider, req, res) {
  const p = OAUTH[provider];
  const cfg = p.getConfig();
  if (!cfg.configured) return res.redirect('/#auth-error=not-configured');
  const { code, state } = req.query || {};
  // The state must verify AND its nonce must match the cookie set when
  // this browser started the flow — a valid state alone proves nothing
  // (an attacker can mint one by starting their own flow). The cookie
  // is cleared either way so a state can never be replayed.
  res.clearCookie(oauthStateCookieName(provider), { path: `/api/auth/${provider}/callback` });
  if (!code || !verifyState(state, SECRET, provider) || !verifyStateCookie(state, req, provider)) return res.redirect('/#auth-error=bad-state');
  const redirectUri = getRedirectUri(req, provider);
  if (!redirectUri) return res.redirect('/#auth-error=bad-origin');
  let identity;
  try {
    identity = await p.resolveIdentity({ code, config: cfg, redirectUri });
  } catch (e) {
    console.error('oauth callback', provider, e.message);
    if (/no email/.test(e.message)) return res.redirect('/#auth-error=no-email');
    return res.redirect('/#auth-error=failed');
  }
  const email = String(identity.email).toLowerCase();
  let photographer = await db.getPhotographerByEmail(email);
  if (!photographer) {
    try {
      photographer = await db.createPhotographer({
        email,
        password_hash: null,
        auth_provider: provider,
        name: identity.name || email.split('@')[0],
      });
    } catch (e) {
      // Race with a parallel sign-in for the same email (unique constraint).
      if (String(e.message).includes('duplicate') || e.code === '23505') {
        photographer = await db.getPhotographerByEmail(email);
      } else throw e;
    }
  }
  if (!photographer) return res.redirect('/#auth-error=failed');
  res.redirect('/#/auth=' + issueToken(photographer.id, SECRET));
}

app.get('/api/auth/google/callback', ah(async (req, res) => handleOAuthCallback('google', req, res)));
app.get('/api/auth/facebook/callback', ah(async (req, res) => handleOAuthCallback('facebook', req, res)));

// ---- me / logo ----
app.get('/api/me', requireAuth, ah(async (req, res) => {
  res.json({ photographer: publicPhotographer(req.photographer) });
}));

app.patch('/api/me', requireAuth, ah(async (req, res) => {
  const { name } = req.body || {};
  const patch = {};
  if (name !== undefined) {
    if (!name || String(name).trim().length < 1 || String(name).length > 100) {
      return res.status(400).json({ error: 'name is required (1-100 characters)' });
    }
    patch.name = String(name).trim();
  }
  // Social links (settings): each field optional; an empty value clears
  // it, an invalid one (spaces, <>"', over 200 chars) is rejected.
  for (const f of SOCIAL_FIELDS) {
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, f)) {
      const v = cleanSocial(req.body[f]);
      if (v === false) return res.status(400).json({ error: f + ' must be a link or handle (max 200 characters, no spaces)' });
      patch[f] = v;
    }
  }
  if (!Object.keys(patch).length) {
    return res.status(400).json({ error: 'nothing to update' });
  }
  const updated = await db.updatePhotographer(req.photographer.id, patch);
  res.json({ photographer: publicPhotographer(updated) });
}));

// ---- contact form (homepage #/contact) ----
// Saved to contact_messages in the database; the owner reads them in
// the admin panel (GET /api/admin/messages).
app.post('/api/contact', bruteForceGuard((req) => String(req.body?.email || '').toLowerCase() || 'unknown'), ah(async (req, res) => {
  const { name, email, message } = req.body || {};
  if (!name || String(name).trim().length < 1 || String(name).trim().length > 100) {
    return res.status(400).json({ error: 'name is required (1-100 characters)' });
  }
  if (!isValidEmail(email)) return res.status(400).json({ error: 'a valid email is required' });
  if (!message || String(message).trim().length < 1 || String(message).trim().length > 1000) {
    return res.status(400).json({ error: 'message is required (1-1000 characters)' });
  }
  await db.createContactMessage({
    name: String(name).trim(), email: String(email).trim().toLowerCase(), message: String(message).trim(),
  });
  res.status(201).json({ ok: true });
}));

// The logo is public (it brands the client's download page). Long cache;
// the ?v= hash in the URL changes whenever the logo is replaced.
app.get('/api/logo/:photographerId', ah(async (req, res) => {
  const photographer = await db.getPhotographerById(req.params.photographerId);
  if (!photographer?.logo_key) return res.status(404).json({ error: 'no logo yet' });
  const url = await storage.presignedUrl(photographer.logo_key, 900).catch(() => null);
  if (url) return res.redirect(url);
  const head = await storage.headObject(photographer.logo_key);
  if (!head.exists) return res.status(404).json({ error: 'logo not found' });
  const obj = await storage.getObject(photographer.logo_key);
  res.setHeader('Content-Type', obj.contentType || mimeFromName(photographer.logo_key));
  res.setHeader('Content-Length', obj.size);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  obj.stream.pipe(res);
}));

const LOGO_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const uploadLogo = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_LOGO_BYTES } });
app.post('/api/me/logo', requireAuth, (req, res, next) => {
  uploadLogo.single('logo')(req, res, (err) => {
    if (err) return next(err);
    next();
  });
}, ah(async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'no logo uploaded' });
  const ext = LOGO_EXT[file.mimetype];
  if (!ext) return res.status(415).json({ error: 'logo must be a JPEG, PNG, WebP or GIF image' });
  const key = `shotak/logos/${req.photographer.id}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  await storage.putObject(key, file.buffer, file.mimetype);
  const oldKey = req.photographer.logo_key;
  const updated = await db.updatePhotographer(req.photographer.id, { logo_key: key });
  if (oldKey && oldKey !== key) await storage.deleteObject(oldKey).catch(() => {});
  res.json({ logo_url: logoUrl(updated) });
}));

// ---- galleries (owner) ----
app.get('/api/galleries', requireAuth, ah(async (req, res) => {
  const galleries = await db.listGalleriesByPhotographer(req.photographer.id);
  const withSlugs = await Promise.all(galleries.map(async (g) => {
    const files = await db.listGalleryFiles(g.id);
    const cover = coverFileFor(g, files);
    return { ...g, slug: g.slug || (await ensureGallerySlug(g)), thumb_file_id: cover ? cover.id : null };
  }));
  res.json({ galleries: withSlugs.map((g) => ({
    id: g.id, code: g.code, title: g.title, expires_at: g.expires_at,
    created_at: g.created_at, file_count: g.file_count,
    event_date: g.event_date ?? null, published: g.published !== false,
    slug: g.slug ?? null, thumb_file_id: g.thumb_file_id ?? null,
    link: publicGalleryLink(g),
  })) });
}));

app.post('/api/galleries', requireAuth, ah(async (req, res) => {
  const { title, password, expiresInDays, expiresInHours, bride_name, groom_name, event_date } = req.body || {};
  if (!title || String(title).trim().length < 1 || String(title).length > 100) {
    return res.status(400).json({ error: 'title is required (1-100 characters)' });
  }
  if (!password || String(password).length < 4 || String(password).length > 32) {
    return res.status(400).json({ error: 'gallery password must be 4-32 characters' });
  }
  const bride = cleanCoupleName(bride_name);
  const groom = cleanCoupleName(groom_name);
  if (bride === false || groom === false) {
    return res.status(400).json({ error: 'bride/groom names must be 1-100 characters' });
  }
  const eventDate = cleanEventDate(event_date);
  if (eventDate === false) {
    return res.status(400).json({ error: 'event_date must be a valid YYYY-MM-DD date' });
  }
  let days = Number(expiresInDays);
  if (!EXPIRY_DAYS.includes(days)) days = DEFAULT_EXPIRY_DAYS;
  // expiresInHours is accepted for testing / fine-grained expiry; capped at 90 days.
  let ttlMs = days * 24 * 3600 * 1000;
  if (expiresInHours && Number(expiresInHours) > 0) {
    ttlMs = Math.min(Number(expiresInHours) * 3600 * 1000, 90 * 24 * 3600 * 1000);
  }
  const gallery = await db.createGallery({
    photographer_id: req.photographer.id,
    title: String(title).trim(),
    bride_name: bride, groom_name: groom,
    event_date: eventDate === undefined ? null : eventDate,
    password_hash: hashPassword(String(password)),
    expires_at: new Date(Date.now() + ttlMs).toISOString(),
  });
  const slug = await ensureGallerySlug(gallery);
  res.status(201).json({
    id: gallery.id, code: gallery.code, title: gallery.title,
    bride_name: gallery.bride_name ?? null, groom_name: gallery.groom_name ?? null,
    event_date: gallery.event_date ?? null,
    cover_font: gallery.cover_font || DEFAULT_COVER_FONT,
    expires_at: gallery.expires_at, slug: slug ?? null,
    link: publicGalleryLink({ ...gallery, slug }),
  });
}));

async function loadOwnedGallery(req, res) {
  const gallery = await db.getGalleryById(req.params.id);
  if (!gallery) { res.status(404).json({ error: 'gallery not found' }); return null; }
  if (Number(gallery.photographer_id) !== Number(req.photographer.id)) {
    res.status(403).json({ error: 'this gallery belongs to another photographer' });
    return null;
  }
  return gallery;
}

app.get('/api/galleries/:id', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const slug = await ensureGallerySlug(gallery);
  const files = await db.listGalleryFiles(gallery.id);
  const sections = await db.listGallerySections(gallery.id);
  res.json({
    id: gallery.id, code: gallery.code, title: gallery.title,
    bride_name: gallery.bride_name ?? null, groom_name: gallery.groom_name ?? null,
    event_date: gallery.event_date ?? null,
    cover_font: gallery.cover_font || DEFAULT_COVER_FONT,
    expires_at: gallery.expires_at, created_at: gallery.created_at,
    published: gallery.published !== false,
    cover_file_id: gallery.cover_file_id ?? null,
    album_pick_limit: gallery.album_pick_limit ?? null,
    slug: slug ?? null,
    link: publicGalleryLink({ ...gallery, slug }),
    settings: gallerySettings(gallery),
    download_pin: gallery.download_pin ?? null,
    ai_index: ownerAiIndex(gallery),
    sections: sections.map((s) => ({ id: s.id, title: s.title, sort_order: s.sort_order })),
    files: files.map((f) => ({ id: f.id, filename: f.filename, size_bytes: f.size_bytes, created_at: f.created_at, section_id: f.section_id ?? null, snippet: f.snippet === true })),
  });
}));

// Edit a gallery's title / bride & groom names / album pick limit /
// publish state / client password (owner only). At least one field
// must be present; names are optional and clearable (empty = null);
// the limit is null (unlimited) or an integer 1-500; published must
// be a boolean; a new password must be 4-32 characters — anything
// else is rejected.
app.patch('/api/galleries/:id', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const { title, bride_name, groom_name, album_pick_limit, event_date, published, password, expiresInDays,
    show_event_date, guest_password, show_snippets,
    allow_downloads, allow_zip, allow_single, download_quality,
    download_pin_enabled, download_pin, pin_for_zip, pin_for_single, pin_for_client,
    download_limit_enabled, download_limit,
    ai_search_enabled, face_login_enabled, ai_index,
    cover_style, cover_focal, theme, grid_style } = req.body || {};
  const patch = {};
  if (title !== undefined) {
    if (!title || String(title).trim().length < 1 || String(title).length > 100) {
      return res.status(400).json({ error: 'title is required (1-100 characters)' });
    }
    patch.title = String(title).trim();
  }
  if (bride_name !== undefined) {
    const v = cleanCoupleName(bride_name);
    if (v === false) return res.status(400).json({ error: 'bride name must be 1-100 characters' });
    patch.bride_name = v;
  }
  if (groom_name !== undefined) {
    const v = cleanCoupleName(groom_name);
    if (v === false) return res.status(400).json({ error: 'groom name must be 1-100 characters' });
    patch.groom_name = v;
  }
  if (album_pick_limit !== undefined) {
    const v = cleanAlbumPickLimit(album_pick_limit);
    if (v === false) return res.status(400).json({ error: 'album limit must be 1-500 (or empty for unlimited)' });
    patch.album_pick_limit = v;
  }
  if (event_date !== undefined) {
    const v = cleanEventDate(event_date);
    if (v === false) return res.status(400).json({ error: 'event_date must be a valid YYYY-MM-DD date' });
    patch.event_date = v;
  }
  // Extend the expiry: only 7, 30 or 90 days, counted from now.
  // Anything else (14, 'soon', a past date) is a 400 — the client
  // offers exactly those three choices.
  if (expiresInDays !== undefined) {
    const days = Number(expiresInDays);
    if (!EXPIRY_DAYS.includes(days)) return res.status(400).json({ error: 'expiresInDays must be 7, 30 or 90' });
    patch.expires_at = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
  }
  if (published !== undefined) {
    if (typeof published !== 'boolean') return res.status(400).json({ error: 'published must be a boolean' });
    patch.published = published;
  }
  if (password !== undefined) {
    if (!password || String(password).length < 4 || String(password).length > 32) {
      return res.status(400).json({ error: 'gallery password must be 4-32 characters' });
    }
    patch.password_hash = hashPassword(String(password));
  }
  // ---- Sharing & privacy (rail) ----
  if (show_event_date !== undefined) {
    if (typeof show_event_date !== 'boolean') return res.status(400).json({ error: 'show_event_date must be a boolean' });
    patch.show_event_date = show_event_date;
  }
  if (guest_password !== undefined) {
    if (guest_password == null || guest_password === '') {
      patch.guest_password_hash = null;
    } else if (String(guest_password).length < 4 || String(guest_password).length > 32) {
      return res.status(400).json({ error: 'guest password must be 4-32 characters' });
    } else {
      patch.guest_password_hash = hashPassword(String(guest_password));
    }
  }
  if (show_snippets !== undefined) {
    if (typeof show_snippets !== 'boolean') return res.status(400).json({ error: 'show_snippets must be a boolean' });
    patch.show_snippets = show_snippets;
  }
  // ---- Downloads (rail) ----
  for (const [key, val] of [['allow_downloads', allow_downloads], ['allow_zip', allow_zip], ['allow_single', allow_single], ['download_pin_enabled', download_pin_enabled], ['pin_for_zip', pin_for_zip], ['pin_for_single', pin_for_single], ['pin_for_client', pin_for_client], ['download_limit_enabled', download_limit_enabled]]) {
    if (val !== undefined) {
      if (typeof val !== 'boolean') return res.status(400).json({ error: `${key} must be a boolean` });
      patch[key] = val;
    }
  }
  if (download_quality !== undefined) {
    if (!validDownloadQuality(download_quality)) return res.status(400).json({ error: 'download_quality must be original, web1080 or web2048' });
    patch.download_quality = download_quality;
  }
  if (download_pin !== undefined) {
    if (download_pin == null || download_pin === '') {
      patch.download_pin = null;
    } else if (!/^\d{4}$/.test(String(download_pin))) {
      return res.status(400).json({ error: 'download PIN must be 4 digits' });
    } else {
      patch.download_pin = String(download_pin);
    }
  }
  if (download_limit !== undefined) {
    if (download_limit == null || download_limit === '') {
      patch.download_limit = null;
    } else if (!Number.isInteger(download_limit) || download_limit < 1 || download_limit > 500) {
      return res.status(400).json({ error: 'download_limit must be 1-500 (or empty for unlimited)' });
    } else {
      patch.download_limit = download_limit;
    }
  }
  // Enabling the PIN without providing one generates a random 4-digit
  // PIN and returns it — the owner is the only one who ever sees it.
  if (download_pin_enabled === true && download_pin === undefined && !gallery.download_pin) {
    patch.download_pin = String(1000 + Math.floor(Math.random() * 9000));
  }
  // ---- AI search (rail) ----
  if (ai_search_enabled !== undefined) {
    if (typeof ai_search_enabled !== 'boolean') return res.status(400).json({ error: 'ai_search_enabled must be a boolean' });
    patch.ai_search_enabled = ai_search_enabled;
  }
  if (face_login_enabled !== undefined) {
    if (typeof face_login_enabled !== 'boolean') return res.status(400).json({ error: 'face_login_enabled must be a boolean' });
    patch.face_login_enabled = face_login_enabled;
  }
  if (ai_index !== undefined) {
    if (!validAiIndex(ai_index)) return res.status(400).json({ error: 'ai_index is not a valid face index' });
    patch.ai_index = cleanAiIndex(ai_index);
  }
  // ---- Design (rail) ----
  if (cover_style !== undefined) {
    if (!validCoverStyle(cover_style)) return res.status(400).json({ error: 'unknown cover style' });
    patch.cover_style = cover_style;
  }
  if (cover_focal !== undefined) {
    const v = cleanCoverFocal(cover_focal);
    if (v === false) return res.status(400).json({ error: 'cover_focal must be "X% Y%"' });
    patch.cover_focal = v;
  }
  if (theme !== undefined) {
    if (!validTheme(theme)) return res.status(400).json({ error: 'unknown theme' });
    patch.theme = theme;
  }
  if (grid_style !== undefined) {
    const v = cleanGridStyle(grid_style);
    if (v === false) return res.status(400).json({ error: 'grid_style is not valid' });
    patch.grid_style = v;
  }
  if (!Object.keys(patch).length) {
    return res.status(400).json({ error: 'nothing to update' });
  }
  const updated = await db.updateGallery(gallery.id, patch);
  let slug = updated.slug || null;
  if ((bride_name !== undefined || groom_name !== undefined) && !slug) {
    slug = await ensureGallerySlug(updated);
  }
  res.json({
    id: updated.id, code: updated.code, title: updated.title,
    bride_name: updated.bride_name ?? null, groom_name: updated.groom_name ?? null,
    event_date: updated.event_date ?? null, published: updated.published !== false,
    expires_at: updated.expires_at,
    cover_font: updated.cover_font || DEFAULT_COVER_FONT,
    album_pick_limit: updated.album_pick_limit ?? null,
    slug: slug ?? null,
    settings: gallerySettings(updated),
    download_pin: updated.download_pin ?? null,
    ai_index: ownerAiIndex(updated),
  });
}));

// Gallery cover hero: pick one photo as the album cover (or clear it
// with cover_file_id null to fall back to the first photo), and/or pick
// the font of the couple names on the cover (must be from COVER_FONTS).
// Owner only; the photo must belong to this gallery.
app.patch('/api/galleries/:id/cover', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const { cover_file_id, cover_font } = req.body || {};
  let updated = gallery;
  if (cover_font !== undefined) {
    if (!validCoverFont(cover_font)) {
      return res.status(400).json({ error: 'unknown cover font' });
    }
    updated = await db.updateGallery(gallery.id, { cover_font });
  }
  if (cover_file_id !== null && cover_file_id !== undefined && cover_file_id !== '') {
    const file = await db.getGalleryFile(cover_file_id);
    if (!file || Number(file.gallery_id) !== Number(gallery.id)) {
      return res.status(400).json({ error: 'photo not found in this gallery' });
    }
    updated = await db.setGalleryCover(gallery.id, Number(cover_file_id));
    return res.json({ cover_file_id: updated.cover_file_id ?? null, cover_font: updated.cover_font || DEFAULT_COVER_FONT });
  }
  if (cover_file_id === null) {
    updated = await db.setGalleryCover(gallery.id, null);
  }
  res.json({ cover_file_id: updated.cover_file_id ?? null, cover_font: updated.cover_font || DEFAULT_COVER_FONT });
}));

// ---- gallery sections (Pixells-style "إضافة قسم") ----
// A section is only a label on photos. Owner only, scoped to the
// gallery: a section id from another gallery is a 404, never a leak.
// Deleting a section NEVER deletes photos — they move back to
// uncategorized (section_id null).
async function loadOwnedSection(gallery, sectionId, res) {
  const section = await db.getGallerySection(sectionId);
  if (!section || Number(section.gallery_id) !== Number(gallery.id)) {
    res.status(404).json({ error: 'section not found' });
    return null;
  }
  return section;
}

app.post('/api/galleries/:id/sections', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const title = cleanSectionTitle(req.body?.title);
  if (title === false) return res.status(400).json({ error: 'section title must be 1-100 characters' });
  let section;
  try {
    section = await db.createGallerySection(gallery.id, title);
  } catch (err) {
    if (/missing \(run the migration\)/.test(err.message)) return res.status(503).json({ error: 'sections are not available yet' });
    throw err;
  }
  res.status(201).json({ id: section.id, title: section.title, sort_order: section.sort_order });
}));

app.patch('/api/galleries/:id/sections/:sectionId', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const section = await loadOwnedSection(gallery, req.params.sectionId, res);
  if (!section) return;
  const title = cleanSectionTitle(req.body?.title);
  if (title === false) return res.status(400).json({ error: 'section title must be 1-100 characters' });
  const updated = await db.updateGallerySection(section.id, { title });
  res.json({ id: updated.id, title: updated.title, sort_order: updated.sort_order });
}));

app.delete('/api/galleries/:id/sections/:sectionId', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const section = await loadOwnedSection(gallery, req.params.sectionId, res);
  if (!section) return;
  const deleted = await db.deleteGallerySection(section.id);
  res.json({ ok: true, moved: deleted ? deleted.moved : 0 });
}));

// Move one photo into a section (or back to uncategorized with
// section_id null). The photo and the section must both belong to
// this gallery.
app.patch('/api/galleries/:id/photos/:fileId/section', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const file = await db.getGalleryFile(req.params.fileId);
  if (!file || Number(file.gallery_id) !== Number(gallery.id)) {
    return res.status(404).json({ error: 'photo not found' });
  }
  const sectionId = req.body?.section_id;
  if (sectionId !== null && sectionId !== undefined && sectionId !== '') {
    const section = await loadOwnedSection(gallery, sectionId, res);
    if (!section) return;
  }
  let updated;
  try {
    updated = await db.setGalleryFileSection(file.id, sectionId == null || sectionId === '' ? null : Number(sectionId));
  } catch (err) {
    if (/missing \(run the migration\)/.test(err.message)) return res.status(503).json({ error: 'sections are not available yet' });
    throw err;
  }
  res.json({ id: updated.id, section_id: updated.section_id ?? null });
}));

// Snippet photos: the few photos shown before the password when
// show_snippets is on (max 6 — a teaser, not the gallery). Owner only.
app.patch('/api/galleries/:id/photos/:fileId/snippet', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const file = await db.getGalleryFile(req.params.fileId);
  if (!file || Number(file.gallery_id) !== Number(gallery.id)) {
    return res.status(404).json({ error: 'photo not found' });
  }
  const snippet = req.body?.snippet === true;
  if (snippet && !file.snippet) {
    const count = await db.countSnippets(gallery.id);
    if (count >= 6) return res.status(400).json({ error: 'at most 6 snippet photos' });
  }
  let updated;
  try {
    updated = await db.setGalleryFileSnippet(file.id, snippet);
  } catch (err) {
    if (/missing \(run the migration\)/.test(err.message)) return res.status(503).json({ error: 'snippets are not available yet' });
    throw err;
  }
  res.json({ id: updated.id, snippet: updated.snippet === true });
}));

app.delete('/api/galleries/:id', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  // Cloud first (verified): when the cloud delete fails the DB row
  // STAYS and the request answers 502 — deleting the row while the
  // originals are still in storage would tell the user "deleted"
  // about photos that are still there. The client toasts err.message.
  const cloud = await deleteGalleryFromCloud(gallery.id);
  if (!cloud.cloudDeleted) {
    return res.status(502).json({ error: 'could not delete the gallery photos from the cloud — please try again', remainingFiles: cloud.remaining });
  }
  await db.deleteGallery(gallery.id);
  res.json({ ok: true, cloudDeleted: true, remainingFiles: 0 });
}));

// ---- direct-to-storage photo uploads (fast) ----
// The client uploads each photo STRAIGHT to storage — 4 at a time —
// instead of proxying every byte through the serverless function:
//   1. POST /upload-urls  -> one presigned PUT URL per photo
//   2. client PUTs the files directly to those URLs
//   3. POST /upload-confirm -> the server checks each key exists in
//      storage, then registers it in the database.
// The old multipart /photos endpoint is gone — this is the only upload
// path now (the logo still uses a small multipart upload, see above).

// Direct-upload receiver (local driver only in practice): the client
// PUTs a file here with the short-lived HMAC token issued by
// /upload-urls. R2 uploads go to the presigned R2 URL instead and never
// touch this route. The token — not a login — is the authorization.
app.put('/api/upload-put', express.raw({ type: '*/*', limit: '26mb' }), ah(async (req, res) => {
  const { key, exp, sig } = req.query || {};
  if (!verifyUploadToken(key, exp, sig, SECRET)) {
    return res.status(401).json({ error: 'invalid or expired upload token' });
  }
  if (!UPLOAD_KEY_RE.test(String(key))) return res.status(400).json({ error: 'invalid upload key' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    return res.status(400).json({ error: 'empty upload' });
  }
  await storage.putObject(key, req.body, mimeFromName(key));
  res.json({ ok: true, key });
}));

// Step 1: issue a presigned PUT URL per photo (owner only). Validates
// the batch (1-200 files), each file's extension + declared type
// (images only) and size (<= 25 MB) — the 200-per-batch and 25 MB caps
// are enforced here, at URL issuance, not at upload time.
app.post('/api/galleries/:id/upload-urls', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  if (isExpired(gallery)) return res.status(410).json({ error: 'this gallery has expired' });
  const files = req.body?.files;
  if (!Array.isArray(files) || !files.length) return res.status(400).json({ error: 'select at least one photo' });
  if (files.length > MAX_UPLOAD_BATCH) return res.status(400).json({ error: `too many photos in one batch (max ${MAX_UPLOAD_BATCH})` });
  // Free-tier guard: the 10 GB R2 tier is shared with Mirsal, so when
  // the bucket is already at (or over) the cap, no new upload URLs are
  // issued. Best-effort: when the bucket listing is unavailable the
  // check is skipped rather than blocking uploads. The listing is
  // cached 5 minutes (same cache as the admin overview).
  try {
    const objects = await getBucketObjects(false);
    const usage = computeBucketUsage(objects, [], [], []);
    if (usage.totalBytes >= FREE_TIER_GB * GB) {
      return res.status(413).json({ error: 'storage is full (10 GB free tier) — delete a gallery or contact support' });
    }
  } catch { /* listing unavailable: skip the check */ }
  const urls = [];
  for (const f of files) {
    const name = typeof f?.name === 'string' ? f.name.trim() : '';
    if (!name) return res.status(400).json({ error: 'each photo needs a file name' });
    const ext = name.split('.').pop().toLowerCase();
    if (!IMAGE_EXTS.has(ext)) return res.status(415).json({ error: 'only images are accepted' });
    if (f.type && typeof f.type === 'string' && (!f.type.startsWith('image/') || f.type === 'image/svg+xml')) {
      return res.status(415).json({ error: 'only images are accepted' });
    }
    const size = Number(f.size);
    if (!Number.isFinite(size) || size < 1) return res.status(400).json({ error: 'each photo needs a file size' });
    if (size > MAX_PHOTO_BYTES) return res.status(413).json({ error: 'file is too large (max 25 MB per photo)' });
    const contentType = (typeof f.type === 'string' && f.type.startsWith('image/')) ? f.type : mimeFromName(name);
    const key = `shotak/galleries/${gallery.id}/${crypto.randomUUID()}-${safeName(name)}`;
    const url = await storage.presignedPutUrl(key, contentType, 900, {
      baseUrl: `${req.protocol}://${req.get('host')}`, secret: SECRET,
    }).catch(() => null);
    if (!url) return res.status(503).json({ error: 'uploads are not configured' });
    // Same-origin fallback: an HMAC-signed PUT back to this app's
    // /api/upload-put receiver (server-side putObject — no CORS
    // involved). The client tries the direct URL first and retries a
    // failed file once through this one, so uploads keep working even
    // when the R2 bucket has no CORS configuration.
    const fallbackExp = Math.floor(Date.now() / 1000) + 900;
    const { sig: fallbackSig } = signUploadToken(key, fallbackExp, SECRET);
    const fallbackUrl = `${req.protocol}://${req.get('host')}/api/upload-put?key=${encodeURIComponent(key)}&exp=${fallbackExp}&sig=${fallbackSig}`;
    urls.push({ name, key, url, fallbackUrl, contentType, size });
  }
  res.json({ urls });
}));

// Step 3: confirm direct uploads. Every key must belong to this gallery
// (prefix + uuid pattern) and exist in storage (HeadObject, 8 at a time
// — a 200-photo batch used to pay 200 serial round-trips). A key
// already registered for this gallery is skipped, never duplicated,
// and an object over 25 MB is skipped as 'too large' and removed
// best-effort (the URL-issuance cap is declared size only, so a lying
// client could otherwise smuggle an oversized file in).
app.post('/api/galleries/:id/upload-confirm', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  if (isExpired(gallery)) return res.status(410).json({ error: 'this gallery has expired' });
  const keys = req.body?.keys;
  if (!Array.isArray(keys) || !keys.length) return res.status(400).json({ error: 'no uploaded photos to confirm' });
  if (keys.length > MAX_UPLOAD_BATCH) return res.status(400).json({ error: `too many photos in one batch (max ${MAX_UPLOAD_BATCH})` });
  // New uploads land in the selected section (null = uncategorized).
  // A section id from another gallery is rejected, never trusted.
  let sectionId = null;
  const rawSection = req.body?.section_id;
  if (rawSection !== null && rawSection !== undefined && rawSection !== '') {
    const section = await loadOwnedSection(gallery, rawSection, res);
    if (!section) return;
    sectionId = Number(section.id);
  }
  // Keys this gallery already has: re-confirming them must not create
  // duplicate rows (client retries, double submits).
  const already = new Set((await db.listGalleryFiles(gallery.id)).map((f) => f.r2_key));
  const rows = [];
  const skipped = [];
  const checked = await mapLimit(keys, 8, async (key) => {
    if (!parseUploadKey(key, gallery.id)) return { key: String(key), reason: 'not part of this gallery' };
    if (already.has(key)) return { key, reason: 'already registered' };
    const head = await storage.headObject(key).catch(() => ({ exists: false, size: 0 }));
    if (!head.exists) return { key, reason: 'not found in storage' };
    if (head.size > MAX_PHOTO_BYTES) {
      await storage.deleteObject(key).catch(() => {});
      return { key, reason: 'too large' };
    }
    const filename = String(key).split('/').pop().replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/, '');
    return { row: { r2_key: key, filename, size_bytes: head.size, section_id: sectionId } };
  });
  for (const c of checked) {
    if (c.row) {
      // Same key twice in one batch: keep the first, skip the second.
      if (already.has(c.row.r2_key)) { skipped.push({ key: c.row.r2_key, reason: 'already registered' }); continue; }
      already.add(c.row.r2_key);
      rows.push(c.row);
    } else {
      skipped.push({ key: c.key, reason: c.reason });
    }
  }
  const saved = rows.length ? await db.addGalleryFiles(gallery.id, rows) : [];
  res.status(201).json({
    added: saved.map((f) => ({ id: f.id, filename: f.filename, size_bytes: f.size_bytes, created_at: f.created_at, section_id: f.section_id ?? null })),
    skipped,
  });
}));

app.delete('/api/galleries/:id/photos/:fileId', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const file = await db.getGalleryFile(req.params.fileId);
  if (!file || Number(file.gallery_id) !== Number(gallery.id)) {
    return res.status(404).json({ error: 'photo not found' });
  }
  const cloud = await deletePhotoFromCloud(file.r2_key);
  const thumbCloud = await deleteThumbFromCloud(file);
  // When the cloud delete fails the DB row STAYS and the request
  // answers 502 — deleting the row while the original is still in
  // storage would tell the user "deleted" about a photo that is still
  // there. The client toasts err.message.
  if (!cloud.cloudDeleted || !thumbCloud.cloudDeleted) {
    return res.status(502).json({ error: 'could not delete the photo from the cloud — please try again' });
  }
  await db.deleteGalleryFile(file.id);
  res.json({ ok: true, cloudDeleted: true });
}));

// Owner preview of one of their own photos (drives the file grid in the
// gallery detail page). Not a public route: owner auth required — via the
// Authorization header (fetch) or ?token= (browser <img> tags).
// ?direct=1 skips the presigned redirect and streams the file straight
// through the server: thumbnails use this (no redirect, no presigned URL
// in the thumbnail path).
app.get('/api/galleries/:id/file/:fileId', requireAuthOrQueryToken, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const file = await db.getGalleryFile(req.params.fileId);
  if (!file || Number(file.gallery_id) !== Number(gallery.id)) {
    return res.status(404).json({ error: 'photo not found' });
  }
  const inline = `inline; filename*=UTF-8''${encodeURIComponent(file.filename)}`;
  if (req.query.thumb === '1') return streamThumbnail(req, res, file);
  if (req.query.direct === '1') return streamStoredFile(req, res, file, inline);
  const url = await storage.presignedUrl(file.r2_key, 900).catch(() => null);
  if (url) return res.redirect(url);
  return streamStoredFile(req, res, file, inline);
}));

// ---- public client flow ----
app.get('/api/g/:code', ah(async (req, res) => {
  const gallery = await loadPublicGallery(req.params.code, res);
  if (!gallery) return;
  const photographer = await db.getPhotographerById(gallery.photographer_id);
  const files = await db.listGalleryFiles(gallery.id);
  const cover = coverFileFor(gallery, files);
  res.json({
    code: gallery.code, title: gallery.title,
    bride_name: gallery.bride_name ?? null, groom_name: gallery.groom_name ?? null,
    cover_font: gallery.cover_font || DEFAULT_COVER_FONT,
    photographer_name: photographer?.name || '',
    logo_url: photographer ? logoUrl(photographer) : null,
    social_links: socialLinks(photographer),
    cover_file_id: gallery.cover_file_id ?? null,
    cover_url: cover ? `/api/g/${gallery.slug || gallery.code}/cover` : null,
    expires_at: gallery.expires_at, fileCount: files.length,
    event_date: gallery.event_date ?? null,
    settings: gallerySettings(gallery),
    ai_index: publicAiIndex(gallery),
  });
}));

// Public cover thumbnail: the ONE photo a locked gallery shows in its
// hero, before the password. No token, no file list, no full originals
// — only the cover file's cached thumbnail (404 when the gallery has
// no photos yet, 503 when the thumbnail cannot be generated).
app.get('/api/g/:code/cover', ah(async (req, res) => {
  const gallery = await loadPublicGallery(req.params.code, res);
  if (!gallery) return;
  const files = await db.listGalleryFiles(gallery.id);
  const cover = coverFileFor(gallery, files);
  if (!cover) return res.status(404).json({ error: 'no photos yet' });
  return streamThumbnail(req, res, cover, { noOriginalFallback: true });
}));

// Snippet photos: the teaser shown before the password when the
// photographer turned show_snippets on. Public, no token — only the
// flagged photos' thumbnails, never the originals.
app.get('/api/g/:code/snippets', ah(async (req, res) => {
  const gallery = await loadPublicGallery(req.params.code, res);
  if (!gallery) return;
  if (!gallerySettings(gallery).show_snippets) return res.json({ snippets: [] });
  const files = await db.listSnippetFiles(gallery.id);
  res.json({ snippets: files.map((f) => ({ id: f.id, url: `/api/g/${gallery.slug || gallery.code}/snippet/${f.id}` })) });
}));
app.get('/api/g/:code/snippet/:fileId', ah(async (req, res) => {
  const gallery = await loadPublicGallery(req.params.code, res);
  if (!gallery) return;
  if (!gallerySettings(gallery).show_snippets) return res.status(404).json({ error: 'snippets are disabled' });
  const file = await db.getGalleryFile(req.params.fileId);
  if (!file || Number(file.gallery_id) !== Number(gallery.id) || !file.snippet) {
    return res.status(404).json({ error: 'photo not found' });
  }
  return streamThumbnail(req, res, file, { noOriginalFallback: true });
}));

app.post('/api/g/:code/unlock', bruteForceGuard((req) => String(req.params.code || '')), ah(async (req, res) => {
  const gallery = await loadPublicGallery(req.params.code, res);
  if (!gallery) return;
  const settings = gallerySettings(gallery);
  const pw = String(req.body?.password || '');
  let level = null;
  if (pw && checkPassword(pw, gallery.password_hash)) {
    level = 'client';
  } else if (pw && gallery.guest_password_hash && checkPassword(pw, gallery.guest_password_hash)) {
    level = 'guest';
  } else if (settings.face_login_enabled && req.body?.face_descriptor) {
    // Face login: a selfie whose descriptor matches a scanned person
    // unlocks as a guest (view + favorites, no downloads).
    if (matchFaceDescriptor(gallery, req.body.face_descriptor)) level = 'guest';
  }
  if (!level) {
    return res.status(401).json({ error: 'wrong password' });
  }
  const token = issueGalleryToken(gallery.code, SECRET, level);
  fireEvent(gallery.id, 'open', null, validClientRef(req.body?.client_ref) ? req.body.client_ref : null);
  const files = await db.listGalleryFiles(gallery.id);
  res.json({
    token, level,
    settings,
    ai_index: publicAiIndex(gallery),
    cover_file_id: gallery.cover_file_id ?? null,
    cover_font: gallery.cover_font || DEFAULT_COVER_FONT,
    album_pick_limit: gallery.album_pick_limit ?? null,
    bride_name: gallery.bride_name ?? null, groom_name: gallery.groom_name ?? null,
    files: files.map((f) => ({
      id: f.id, filename: f.filename, size_bytes: f.size_bytes,
      url: `/api/g/${gallery.code}/file/${f.id}?token=${encodeURIComponent(token)}`,
    })),
  });
}));

app.get('/api/g/:code/file/:fileId', ah(async (req, res) => {
  const gallery = await loadPublicGallery(req.params.code, res);
  if (!gallery) return;
  const level = tokenLevelFor(gallery, req);
  if (!level) {
    return res.status(401).json({ error: 'access token required' });
  }
  const file = await db.getGalleryFile(req.params.fileId);
  if (!file || Number(file.gallery_id) !== Number(gallery.id)) {
    return res.status(404).json({ error: 'photo not found' });
  }
  const disposition = `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`;
  // ?thumb=1 is the grid path: small cached JPEG, inline, and — like
  // ?direct=1 — no download event (a preview is not a download).
  // A failed thumb must NOT expose the full original on a public route.
  if (req.query.thumb === '1') {
    return streamThumbnail(req, res, file, { noOriginalFallback: true });
  }
  // ?direct=1 is the thumbnail/preview path: a 1080px web-size JPEG,
  // inline — NEVER the full original. A guest (view-only) token could
  // otherwise download every photo one by one through this path. The
  // client only uses it as an <img> error fallback (hero cover + grid
  // tiles), so the 1080 preview keeps it working. A failed preview
  // answers 503 rather than falling back to the original.
  if (req.query.direct === '1') {
    return streamWebSize(req, res, file, WEB_SIZE.web1080, { inline: true, noOriginalFallback: true });
  }
  // A real download: the downloads tab decides who may download, in
  // what quality, behind which PIN, within which limit.
  const clientRef = validClientRef(req.query.ref) ? req.query.ref : null;
  const files = await db.listGalleryFiles(gallery.id);
  const gate = await downloadGate(gallery, level, 'single', req.query.pin, clientRef, files.length);
  if (gate) return res.status(gate.status).json({ error: gate.error });
  // Await the event write before streaming: the download-limit check
  // above reads these rows, so two parallel downloads must not both
  // pass on the same stale count.
  await fireEvent(gallery.id, 'download', file.id, clientRef);
  const quality = gallerySettings(gallery).download_quality;
  if (quality !== 'original' && WEB_SIZE[quality]) {
    return streamWebSize(req, res, file, WEB_SIZE[quality]);
  }
  const url = await storage.presignedUrl(file.r2_key, 900, { ResponseContentDisposition: disposition }).catch(() => null);
  if (url) return res.redirect(url);
  return streamStoredFile(req, res, file, disposition);
}));

// The ZIP file name: the couple's names when set ("Sara & Omar.zip"),
// else the gallery title, else shotak-<code>.zip — the same rule as the
// client-side ZIP (zipFileName in public/app.js). Illegal filename
// characters are stripped so the name is safe on phones.
function galleryZipName(gallery) {
  const b = (gallery.bride_name || '').trim(), g = (gallery.groom_name || '').trim();
  const couple = (b && g) ? (b + ' & ' + g) : (b || g || gallery.title || '');
  const clean = String(couple).replace(/[\/\\:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
  return (clean || ('shotak-' + gallery.code)) + '.zip';
}

// Stream one gallery as a ZIP: HEAD-check every photo first (the
// 409 missing-file check is unchanged: a short ZIP is never
// delivered silently), then fetch originals in small parallel
// batches and append them as they land. Shared by the public
// download (gallery token) and the owner download (signed in).
// `log` fires the 'zip' activity event — only for client downloads;
// the owner's own download is not client activity. `quality` is the
// downloads-tab quality: 'original' or a web size (the ZIP then holds
// web-size JPEGs instead of originals).
async function streamGalleryZip(res, gallery, log, { quality = 'original', clientRef = null } = {}) {
  const files = await db.listGalleryFiles(gallery.id);
  // HEAD checks run 8 at a time (was: one by one, a round-trip per
  // photo before the ZIP even started).
  const heads = await mapLimit(files, 8, (f) => storage.headObject(f.r2_key));
  const missing = [];
  let totalBytes = 0;
  heads.forEach((h, i) => { if (!h.exists) missing.push(files[i].filename); else totalBytes += h.size; });
  if (missing.length) {
    res.status(409).json({ error: 'some photos are missing on the server and were not included', missing, expectedCount: files.length });
    return;
  }
  if (log) await fireEvent(gallery.id, 'zip', null, clientRef);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(galleryZipName(gallery))}`);
  if (quality === 'original') res.setHeader('X-Total-Bytes', String(totalBytes));
  res.setHeader('X-File-Count', String(files.length));
  const archive = archiver('zip', { zlib: { level: 1 } }); // store-ish: photos are already compressed
  archive.on('error', (err) => { console.error(err); if (!res.headersSent) res.status(500).end(); else res.end(); });
  archive.pipe(res);
  // Originals are fetched in small parallel batches of 4 and appended
  // as each batch lands (was: one fetch at a time). Streams are lazy —
  // only the batch in flight holds open R2 streams. Web quality
  // fetches the cached web-size JPEGs instead (buffers, not streams).
  // A mid-ZIP storage failure must end the response cleanly (destroy
  // the archive, end the stream) instead of hanging forever — the
  // generic error handler does nothing once headers are sent.
  const webSize = quality !== 'original' ? WEB_SIZE[quality] : null;
  try {
    for (let i = 0; i < files.length; i += 4) {
      const batch = files.slice(i, i + 4);
      if (webSize) {
        const bufs = await Promise.all(batch.map((f) => webSizeBuffer(f, webSize)));
        for (let j = 0; j < batch.length; j++) archive.append(bufs[j], { name: webFileName(batch[j].filename) });
      } else {
        const objs = await Promise.all(batch.map((f) => storage.getObject(f.r2_key)));
        for (let j = 0; j < batch.length; j++) archive.append(objs[j].stream, { name: batch[j].filename });
      }
    }
    await archive.finalize();
  } catch (err) {
    console.error('zip streaming failed', gallery.id, err?.message || err);
    try { archive.destroy(); } catch { /* already gone */ }
    if (!res.writableEnded) res.end();
  }
}

// Download all as ONE zip. Before streaming, every file is checked; if
// any is missing the request fails with the missing names instead of
// silently delivering a short zip.
app.get('/api/g/:code/zip', ah(async (req, res) => {
  const gallery = await loadPublicGallery(req.params.code, res);
  if (!gallery) return;
  const level = tokenLevelFor(gallery, req);
  if (!level) {
    return res.status(401).json({ error: 'access token required' });
  }
  const clientRef = validClientRef(req.query.ref) ? req.query.ref : null;
  const files = await db.listGalleryFiles(gallery.id);
  const gate = await downloadGate(gallery, level, 'zip', req.query.pin, clientRef, files.length);
  if (gate) return res.status(gate.status).json({ error: gate.error });
  await streamGalleryZip(res, gallery, true, { quality: gallerySettings(gallery).download_quality, clientRef });
}));

// Check whether a download is allowed (PIN / limits) without starting
// it — the client verifies the PIN before navigating to the ZIP link,
// so a wrong PIN shows a friendly error instead of a JSON error page.
// Returns the remaining download allowance when a limit is set.
app.get('/api/g/:code/download-check', ah(async (req, res) => {
  const gallery = await loadPublicGallery(req.params.code, res);
  if (!gallery) return;
  const level = tokenLevelFor(gallery, req);
  if (!level) return res.status(401).json({ error: 'access token required' });
  const kind = req.query.kind === 'single' ? 'single' : 'zip';
  const clientRef = validClientRef(req.query.ref) ? req.query.ref : null;
  const files = await db.listGalleryFiles(gallery.id);
  const gate = await downloadGate(gallery, level, kind, req.query.pin, clientRef, files.length);
  if (gate) return res.status(gate.status).json({ error: gate.error });
  const s = gallerySettings(gallery);
  let remaining = null;
  if (s.download_limit_enabled && s.download_limit != null && clientRef) {
    const used = await db.countDownloadsByClient(gallery.id, clientRef, files.length);
    remaining = Math.max(0, s.download_limit - used);
  }
  res.json({ ok: true, remaining });
}));

// Selfie search: the visitor uploads a selfie, the browser computes
// its face descriptor, and the server matches it against the owner's
// scanned index — the descriptor never leaves the gallery, and the
// match returns only the person's photo ids.
app.post('/api/g/:code/face-search', ah(async (req, res) => {
  const gallery = await loadTokenGallery(req, res);
  if (!gallery) return;
  if (!gallerySettings(gallery).ai_search_enabled) return res.json({ person_id: null, fileIds: [] });
  const person = matchFaceDescriptor(gallery, req.body?.descriptor);
  if (!person) return res.json({ person_id: null, fileIds: [] });
  res.json({ person_id: person.id, fileIds: (person.fileIds || []).map(Number) });
}));

// Instant share: a visitor shared the gallery link (analytics tab).
app.post('/api/g/:code/share', ah(async (req, res) => {
  const gallery = await loadTokenGallery(req, res);
  if (!gallery) return;
  fireEvent(gallery.id, 'share', null, validClientRef(req.body?.client_ref) ? req.body.client_ref : null);
  res.json({ ok: true });
}));

// Owner download-all: the same ZIP as the public one, but for the
// signed-in photographer — no gallery token needed, and no activity
// event (the owner's own download is not client activity). The
// session token may ride in ?token= because the download starts
// from a plain link, which cannot send an Authorization header
// (same reason as the owner file endpoint).
app.get('/api/galleries/:id/zip', requireAuthOrQueryToken, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  await streamGalleryZip(res, gallery, false);
}));

// ---- favorites (client picks) ----
// The client is anonymous: client_ref (localStorage) identifies one
// client's picks. Toggling is idempotent — the same call twice undoes it.
app.post('/api/g/:code/favorites', ah(async (req, res) => {
  const gallery = await loadTokenGallery(req, res);
  if (!gallery) return;
  const { file_id, client_ref } = req.body || {};
  if (!validClientRef(client_ref)) return res.status(400).json({ error: 'client_ref is required (1-64 letters, digits, - or _)' });
  const file = await db.getGalleryFile(file_id);
  if (!file || Number(file.gallery_id) !== Number(gallery.id)) {
    return res.status(400).json({ error: 'photo not found in this gallery' });
  }
  const { favorited } = await db.toggleFavorite(gallery.id, file.id, client_ref);
  const summary = await db.getFavoriteSummary(gallery.id);
  const count = summary.byFile.find((x) => x.file_id === Number(file.id))?.count || 0;
  res.json({ favorited, file_id: Number(file.id), count });
}));

app.get('/api/g/:code/favorites', ah(async (req, res) => {
  const gallery = await loadTokenGallery(req, res);
  if (!gallery) return;
  const clientRef = String(req.query.client_ref || '');
  if (!validClientRef(clientRef)) return res.status(400).json({ error: 'client_ref is required' });
  res.json({ favorites: await db.getFavoriteFileIds(gallery.id, clientRef) });
}));

app.get('/api/galleries/:id/favorites', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  res.json(await db.getFavoriteSummary(gallery.id));
}));

// ---- album picks (client's wedding-album selection) ----
// Separate from favorites (heart): the client marks the photos they
// want in their album (✓). Per-client limit on the gallery
// (album_pick_limit: null = unlimited, 1-500 = max picks per client).
// Lowering the limit never removes existing picks — it only blocks new
// ones past the limit.
app.post('/api/g/:code/album-picks', ah(async (req, res) => {
  const gallery = await loadTokenGallery(req, res);
  if (!gallery) return;
  const { file_id, client_ref } = req.body || {};
  if (!validClientRef(client_ref)) return res.status(400).json({ error: 'client_ref is required (1-64 letters, digits, - or _)' });
  const file = await db.getGalleryFile(file_id);
  if (!file || Number(file.gallery_id) !== Number(gallery.id)) {
    return res.status(400).json({ error: 'photo not found in this gallery' });
  }
  const limit = gallery.album_pick_limit ?? null;
  const mine = await db.getAlbumPickFileIds(gallery.id, client_ref);
  const already = mine.map(Number).includes(Number(file.id));
  if (!already && limit != null && mine.length >= limit) {
    return res.status(400).json({ error: `album limit reached (${limit} photos)` });
  }
  const { picked } = await db.toggleAlbumPick(gallery.id, file.id, client_ref);
  const count = (await db.getAlbumPickFileIds(gallery.id, client_ref)).length;
  res.json({ picked, file_id: Number(file.id), count, limit });
}));

app.get('/api/g/:code/album-picks', ah(async (req, res) => {
  const gallery = await loadTokenGallery(req, res);
  if (!gallery) return;
  const clientRef = String(req.query.client_ref || '');
  if (!validClientRef(clientRef)) return res.status(400).json({ error: 'client_ref is required' });
  const picks = await db.getAlbumPickFileIds(gallery.id, clientRef);
  res.json({ picks, count: picks.length, limit: gallery.album_pick_limit ?? null });
}));

app.get('/api/galleries/:id/album-picks', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const summary = await db.getAlbumPickSummary(gallery.id);
  res.json({ limit: gallery.album_pick_limit ?? null, byClient: summary.byClient });
}));

// ---- activity (photographer notifications, in-app only) ----
// The activity feed (last 50 events) plus the exact monthly-views
// count (gallery opens since the start of the current month) for the
// dashboard's performance summary. The feed alone is capped at 50,
// so the count is a real DB count, not derived from the feed.
app.get('/api/me/activity', requireAuth, ah(async (req, res) => {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  res.json({ events: await db.listActivity(req.photographer.id, 50), monthlyOpens: await db.countOpensSince(req.photographer.id, monthStart) });
}));

// Per-gallery analytics for the detail page's rail: real counts from
// gallery_events (opens, opens since month start, downloads, ZIPs).
// Zero when nothing happened yet — never invented.
app.get('/api/galleries/:id/stats', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const [opens, opensMonth, downloads, zips] = await Promise.all([
    db.countGalleryEvents(gallery.id, 'open'),
    db.countGalleryEvents(gallery.id, 'open', monthStart),
    db.countGalleryEvents(gallery.id, 'download'),
    db.countGalleryEvents(gallery.id, 'zip'),
  ]);
  res.json({ opens, opensMonth, downloads, zips });
}));

// Analytics & reports (rail): real rows per tab — views (opens),
// downloads (single + ZIP), favorites (per photo), instant shares.
// `days` filters by recency (7/30/90/all). Zero when nothing
// happened yet — never invented.
app.get('/api/galleries/:id/analytics', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const tab = ['views', 'downloads', 'favorites', 'shares'].includes(req.query.tab) ? req.query.tab : 'views';
  const days = ['7', '30', '90', 'all'].includes(String(req.query.days)) ? String(req.query.days) : 'all';
  const since = days === 'all' ? null : new Date(Date.now() - Number(days) * 24 * 3600 * 1000).toISOString();
  const files = await db.listGalleryFiles(gallery.id);
  const nameOf = new Map(files.map((f) => [f.id, f.filename]));
  const [opens, downloads, shares] = await Promise.all([
    db.listGalleryEvents(gallery.id, ['open'], { since }),
    db.listGalleryEvents(gallery.id, ['download', 'zip'], { since }),
    db.listGalleryEvents(gallery.id, ['share'], { since }),
  ]);
  const favSummary = await db.getFavoriteSummary(gallery.id);
  const visitors = new Set(opens.map((e) => e.client_ref).filter(Boolean)).size;
  const totals = {
    visitors,
    views: opens.length,
    downloads: downloads.filter((e) => e.type === 'download').length,
    zips: downloads.filter((e) => e.type === 'zip').length,
    favorites: favSummary.byFile.reduce((n, x) => n + x.count, 0),
    shares: shares.length,
  };
  let rows = [];
  if (tab === 'views') {
    rows = opens.map((e) => ({ at: e.created_at, client_ref: e.client_ref || null }));
  } else if (tab === 'downloads') {
    rows = downloads.map((e) => ({ at: e.created_at, type: e.type, file_id: e.file_id ?? null, filename: e.file_id == null ? null : (nameOf.get(Number(e.file_id)) || null), client_ref: e.client_ref || null }));
  } else if (tab === 'favorites') {
    rows = favSummary.byFile
      .map((x) => ({ file_id: x.file_id, filename: nameOf.get(Number(x.file_id)) || null, count: x.count, clients: x.clients.length }))
      .sort((a, b) => b.count - a.count);
  } else {
    rows = shares.map((e) => ({ at: e.created_at, client_ref: e.client_ref || null }));
  }
  res.json({ tab, days, totals, rows });
}));

// ---- owner admin panel (ADMIN_EMAIL only) ----
// The overview's storage numbers come from a REAL bucket listing
// (cached 5 minutes, ?fresh=1 re-lists) — never estimates. GB values
// are raw floats (bytes / 1024^3); the client formats them to 2
// decimals. unreadMessages counts only messages not marked read —
// when the `read` column does not exist yet (pre-migration), every
// message counts as unread.
app.get('/api/admin/overview', requireAdmin, ah(async (req, res) => {
  const fresh = req.query.fresh === '1';
  const { usage, source, photographers, galleries, files } = await getAdminUsage(fresh);
  const now = Date.now();
  const expiredGalleries = galleries.filter((g) => new Date(g.expires_at).getTime() < now).length;
  const ownerOf = new Map(photographers.map((p) => [Number(p.id), p]));
  const recentGalleries = galleries.slice(0, 10).map((g) => {
    const owner = ownerOf.get(Number(g.photographer_id));
    return {
      id: g.id, title: g.title, owner_name: owner?.name || null, owner_email: owner?.email || null,
      file_count: g.file_count, gb: (usage.galleryBytes.get(Number(g.id)) || 0) / GB,
      expires_at: g.expires_at, created_at: g.created_at,
    };
  });
  res.json({
    totals: {
      users: photographers.length,
      galleries: galleries.length,
      photos: files.length,
      expiredGalleries,
    },
    storage: {
      bucketTotalGB: usage.totalBytes / GB,
      freeTierGB: FREE_TIER_GB,
      shotakGB: usage.shotakBytes / GB,
      mirsalGB: usage.mirsalBytes == null ? null : usage.mirsalBytes / GB,
      source,
      byUser: usage.byUser.map((u) => ({
        userId: u.userId, name: u.name, email: u.email,
        galleries: u.galleries, photos: u.photos, gb: u.bytes / GB,
      })),
    },
    recentGalleries,
    unreadMessages: (await db.listContactMessages(100000).catch(() => [])).filter((m) => m.read !== true).length,
  });
}));

// Paginated list of every photographer with their galleries, photos
// and storage (GB from the same bucket size map as the overview;
// 0 when a size is unknown).
app.get('/api/admin/users', requireAdmin, ah(async (req, res) => {
  const fresh = req.query.fresh === '1';
  const { usage, photographers, galleries, files } = await getAdminUsage(fresh);
  const counts = new Map();
  for (const g of galleries) {
    const c = counts.get(Number(g.photographer_id)) || { galleries: 0, photos: 0 };
    c.galleries += 1;
    c.photos += g.file_count || 0;
    counts.set(Number(g.photographer_id), c);
  }
  const byUser = new Map(usage.byUser.map((u) => [Number(u.userId), u]));
  const rows = photographers.map((p) => {
    const c = counts.get(Number(p.id)) || { galleries: 0, photos: 0 };
    const u = byUser.get(Number(p.id));
    return {
      id: p.id, name: p.name, email: p.email, created_at: p.created_at,
      galleries: c.galleries, photos: c.photos, gb: (u?.bytes || 0) / GB,
    };
  });
  const { page, limit } = parsePage(req);
  const pg = paginate(rows, page, limit);
  res.json({ users: pg.rows, page: pg.page, limit: pg.limit, total: pg.total, pages: pg.pages });
}));

// Paginated list of ALL galleries (every photographer): owner, file
// count, storage, expiry. The admin can delete any gallery — the same
// verified cloud delete as the owner flow (files confirmed gone from
// R2, reported as {cloudDeleted, remainingFiles}).
app.get('/api/admin/galleries', requireAdmin, ah(async (req, res) => {
  const fresh = req.query.fresh === '1';
  const { usage, photographers, galleries } = await getAdminUsage(fresh);
  const ownerOf = new Map(photographers.map((p) => [Number(p.id), p]));
  const now = Date.now();
  const rows = galleries.map((g) => {
    const owner = ownerOf.get(Number(g.photographer_id));
    return {
      id: g.id, title: g.title,
      owner_name: owner?.name || null, owner_email: owner?.email || null,
      file_count: g.file_count, gb: (usage.galleryBytes.get(Number(g.id)) || 0) / GB,
      expires_at: g.expires_at, expired: new Date(g.expires_at).getTime() < now,
      link: publicGalleryLink(g), created_at: g.created_at,
    };
  });
  const { page, limit } = parsePage(req);
  const pg = paginate(rows, page, limit);
  res.json({ galleries: pg.rows, page: pg.page, limit: pg.limit, total: pg.total, pages: pg.pages });
}));

app.delete('/api/admin/galleries/:id', requireAdmin, ah(async (req, res) => {
  const gallery = await db.getGalleryById(req.params.id);
  if (!gallery) return res.status(404).json({ error: 'gallery not found' });
  // Cloud first (verified): when the cloud delete fails the DB row
  // STAYS and the request answers 502 (same rule as the owner delete).
  const cloud = await deleteGalleryFromCloud(gallery.id);
  if (!cloud.cloudDeleted) {
    return res.status(502).json({ error: 'could not delete the gallery photos from the cloud — please try again', remainingFiles: cloud.remaining });
  }
  await db.deleteGallery(gallery.id);
  res.json({ ok: true, cloudDeleted: true, remainingFiles: 0 });
}));

// Contact-form inbox, newest first.
app.get('/api/admin/messages', requireAdmin, ah(async (req, res) => {
  const { page, limit } = parsePage(req);
  const all = await db.listContactMessages(100000);
  const pg = paginate(all, page, limit);
  res.json({
    messages: pg.rows.map((m) => ({ id: m.id, name: m.name, email: m.email, message: m.message, read: m.read === true, created_at: m.created_at })),
    page: pg.page, limit: pg.limit, total: pg.total, pages: pg.pages,
  });
}));

// Delete one contact message (admin only).
app.delete('/api/admin/contact/:id', requireAdmin, ah(async (req, res) => {
  const deleted = await db.deleteContactMessage(req.params.id);
  if (!deleted) return res.status(404).json({ error: 'message not found' });
  res.json({ ok: true });
}));

// Mark a contact message read (or unread again). { read: boolean } —
// anything else is a 400. When the `read` column has not been
// migrated yet the route answers 503 instead of failing silently.
app.patch('/api/admin/contact/:id', requireAdmin, ah(async (req, res) => {
  const { read } = req.body || {};
  if (typeof read !== 'boolean') return res.status(400).json({ error: 'read must be a boolean' });
  let updated;
  try {
    updated = await db.updateContactMessage(req.params.id, { read });
  } catch (err) {
    if (/missing \(run the migration\)/.test(err.message)) return res.status(503).json({ error: 'message read state is not available yet' });
    throw err;
  }
  if (!updated) return res.status(404).json({ error: 'message not found' });
  res.json({ id: updated.id, read: updated.read === true });
}));

// ---- public landing page: real stats + real client opinions ----
// Both are aggregate / already-public data only: gallery + photo counts
// (no personal data) and opinions that are already public on the gallery
// pages (name, stars, text, gallery title — no client_ref, no emails).
// The landing page shows the stats bar and the testimonials section only
// when these return data; empty means the sections stay hidden.
app.get('/api/stats', ah(async (req, res) => {
  const galleries = await db.listAllGalleries();
  const files = await db.listAllGalleryFiles();
  res.json({ galleries: galleries.length, photos: files.length });
}));

// Landing "trusted photographers": photographers with at least one
// published gallery — name + gallery/photo counts, no email.
app.get('/api/photographers', ah(async (req, res) => {
  res.json({ photographers: await db.listPublicPhotographers() });
}));

app.get('/api/testimonials', ah(async (req, res) => {
  const testimonials = await db.listRecentTestimonials(6);
  res.json({ testimonials, count: testimonials.length });
}));

// ---- testimonials (client opinion) ----
// A client reads their own opinion with the gallery token + client_ref;
// the owner reads the whole list. One opinion per client — re-submitting
// updates the same row.
//
// Without client_ref the same endpoint serves the PUBLIC reviews list
// shown under the gallery: {testimonials, average, count} — the
// testimonials table is reused, no new table.
app.get('/api/g/:code/testimonials', ah(async (req, res) => {
  const gallery = await loadTokenGallery(req, res);
  if (!gallery) return;
  const clientRef = String(req.query.client_ref || '');
  if (!clientRef) {
    const list = await db.listTestimonials(gallery.id);
    const rated = list.filter((x) => x.rating != null);
    const average = rated.length
      ? Math.round((rated.reduce((s, x) => s + x.rating, 0) / rated.length) * 10) / 10
      : null;
    // Public list: only the public fields. client_ref is the ONLY
    // credential for a client's favorites / picks / opinion — it must
    // never leak to other visitors. (The owner list and the
    // per-client read keep the full row.)
    const testimonials = list.map((t) => ({ id: t.id, client_name: t.client_name ?? null, rating: t.rating ?? null, text: t.text, created_at: t.created_at }));
    return res.json({ testimonials, average, count: list.length });
  }
  if (!validClientRef(clientRef)) return res.status(400).json({ error: 'client_ref is required' });
  res.json({ testimonial: await db.getTestimonialByClient(gallery.id, clientRef) });
}));

app.post('/api/g/:code/testimonials', ah(async (req, res) => {
  const gallery = await loadTokenGallery(req, res);
  if (!gallery) return;
  const { name, rating, text, client_ref } = req.body || {};
  if (!validClientRef(client_ref)) return res.status(400).json({ error: 'client_ref is required (1-64 letters, digits, - or _)' });
  const cleanText = String(text || '').trim();
  if (cleanText.length < 1 || cleanText.length > 500) {
    return res.status(400).json({ error: 'opinion must be 1-500 characters' });
  }
  let cleanRating = null;
  if (rating !== undefined && rating !== null && rating !== '') {
    cleanRating = Number(rating);
    if (!Number.isInteger(cleanRating) || cleanRating < 1 || cleanRating > 5) {
      return res.status(400).json({ error: 'rating must be 1-5 stars' });
    }
  }
  const cleanName = String(name || '').trim().slice(0, 100) || null;
  const testimonial = await db.upsertTestimonial(gallery.id, {
    client_name: cleanName, rating: cleanRating, text: cleanText, client_ref,
  });
  res.status(201).json({ testimonial });
}));

app.get('/api/galleries/:id/testimonials', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  res.json({ testimonials: await db.listTestimonials(gallery.id) });
}));

app.delete('/api/galleries/:id/testimonials/:testimonialId', requireAuth, ah(async (req, res) => {
  const gallery = await loadOwnedGallery(req, res);
  if (!gallery) return;
  const list = await db.listTestimonials(gallery.id);
  if (!list.some((t) => Number(t.id) === Number(req.params.testimonialId))) {
    return res.status(404).json({ error: 'testimonial not found' });
  }
  await db.deleteTestimonial(req.params.testimonialId);
  res.json({ ok: true });
}));

// ---- errors (incl. multer size/type errors) ----
// Unknown /api/* routes answer JSON 404 (registered after every /api
// route, before the static middleware) so an API client never gets
// the SPA's HTML 404.
app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

app.use((err, req, res, next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'file is too large (max 2 MB for the logo)' });
  }
  if (err?.code === 'LIMIT_UNEXPECTED_FILE' || err?.code === 'LIMIT_FILE_COUNT') {
    return res.status(400).json({ error: 'too many files in one request' });
  }
  // Malformed JSON body: a 400, not a generic 500.
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400 && 'body' in err)) {
    return res.status(400).json({ error: 'invalid JSON in request body' });
  }
  if (err?.type === 'entity.too.large') {
    // The raw 26 MB upload receiver is a file upload; every other
    // body is the 2 MB JSON limit — the old message claimed 25 MB
    // per photo for both.
    if (req.path === '/upload-put' || req.originalUrl?.includes('/upload-put')) {
      return res.status(413).json({ error: 'file is too large (max 25 MB per photo)' });
    }
    return res.status(413).json({ error: 'request body too large (max 2 MB)' });
  }
  console.error(err);
  if (!res.headersSent) res.status(500).json({ error: 'something went wrong, please try again' });
});

// ---- static site + SPA fallback ----
app.use(express.static(path.join(__dirname, 'public')));
const sendIndex = (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html'));
for (const page of ['about', 'privacy', 'terms']) {
  app.get(`/${page}`, (req, res) => res.sendFile(path.join(__dirname, 'public', `${page}.html`)));
}
app.get('/', sendIndex);

export default app;
