// Shotak — pluggable database layer.
//
// Two drivers, one interface (same pattern as Coders' lib/db.js and
// Mirsal's lib/storage.js):
//   - "local":    JSON files under DATA_DIR (default when no Supabase env).
//                 Zero setup — the app runs locally for verification.
//   - "supabase": Supabase free Postgres via the JS client (REST, no direct
//                 TCP connection, so it works from Vercel serverless).
//
// Tables (see supabase/schema.sql for the Postgres DDL):
//   photographers, galleries, gallery_files,
//   gallery_favorites, gallery_events, gallery_testimonials,
//   contact_messages
//
// RLS is intentionally OFF: the API uses the anon key and enforces auth +
// business rules in app.js, exactly like Coders. Do not expose these
// tables to a second client.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { genGalleryCode } from './auth.js';

export function createDb(env = process.env) {
  const driver = (env.DB_DRIVER || '').toLowerCase();
  if (driver === 'supabase' || (env.SUPABASE_URL && env.SUPABASE_ANON_KEY)) {
    return new SupabaseDb(env);
  }
  return new LocalDb(env.DATA_DIR || path.join(process.cwd(), 'data'));
}

// ---------------------------------------------------------------------------
// Local JSON driver
// ---------------------------------------------------------------------------
// Gallery columns that arrived via later migrations (event_date,
// published, then the rail/design set). The Supabase driver drops
// these from an update on PGRST204 and retries, so a gallery update
// still succeeds when the migration has not run yet.
export const NEW_GALLERY_COLUMNS = [
  'event_date', 'published', 'slug',
  'show_event_date', 'guest_password_hash', 'show_snippets',
  'allow_downloads', 'allow_zip', 'allow_single', 'download_quality',
  'download_pin_enabled', 'download_pin', 'pin_for_zip', 'pin_for_single',
  'pin_for_client', 'download_limit_enabled', 'download_limit',
  'ai_search_enabled', 'face_login_enabled', 'ai_index',
  'cover_style', 'cover_focal', 'theme', 'grid_style',
];
const TABLES = ['photographers', 'galleries', 'gallery_files', 'gallery_sections', 'gallery_favorites', 'gallery_album_picks', 'gallery_events', 'gallery_testimonials', 'contact_messages'];

class LocalDb {
  kind = 'local';
  constructor(root) {
    this.root = root;
    this.cache = {};
    this.loaded = new Set();
    this.meta = null;
    this._queue = Promise.resolve(); // serialize file writes
  }

  async _load(table) {
    if (this.loaded.has(table)) return this.cache[table];
    try {
      this.cache[table] = JSON.parse(await fs.readFile(path.join(this.root, `${table}.json`), 'utf8'));
    } catch { this.cache[table] = []; }
    this.loaded.add(table);
    return this.cache[table];
  }

  async _save(table) {
    const rows = this.cache[table];
    const run = this._queue.then(async () => {
      await fs.mkdir(this.root, { recursive: true });
      await fs.writeFile(path.join(this.root, `${table}.json`), JSON.stringify(rows, null, 2));
    });
    this._queue = run.catch(() => {});
    return run;
  }

  async _nextId(table) {
    if (!this.meta) {
      try { this.meta = JSON.parse(await fs.readFile(path.join(this.root, '_meta.json'), 'utf8')); }
      catch { this.meta = {}; }
    }
    const id = (this.meta[table] || 0) + 1;
    this.meta[table] = id;
    await fs.mkdir(this.root, { recursive: true });
    await fs.writeFile(path.join(this.root, '_meta.json'), JSON.stringify(this.meta));
    return id;
  }

  _now() { return new Date().toISOString(); }

  // ---- contact messages (homepage #/contact form) ----
  async createContactMessage(data) {
    const rows = await this._load('contact_messages');
    const row = {
      id: await this._nextId('contact_messages'),
      name: data.name, email: data.email, message: data.message, read: false, created_at: this._now(),
    };
    rows.push(row);
    await this._save('contact_messages');
    return { ...row };
  }
  // Admin inbox: newest first (the owner reads them in the admin panel).
  async listContactMessages(limit = 50) {
    const rows = await this._load('contact_messages');
    return rows
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  async deleteContactMessage(id) {
    const rows = await this._load('contact_messages');
    const i = rows.findIndex((x) => x.id === Number(id));
    if (i === -1) return false;
    rows.splice(i, 1);
    await this._save('contact_messages');
    return true;
  }
  async updateContactMessage(id, patch) {
    const rows = await this._load('contact_messages');
    const r = rows.find((x) => x.id === Number(id));
    if (!r) return null;
    Object.assign(r, patch);
    await this._save('contact_messages');
    return { ...r };
  }

  // ---- photographers ----
  async createPhotographer(data) {
    const rows = await this._load('photographers');
    const row = { id: await this._nextId('photographers'), logo_key: null, created_at: this._now(), ...data };
    rows.push(row);
    await this._save('photographers');
    return { ...row };
  }
  // Admin: every photographer, oldest first.
  async listPhotographers() {
    const rows = await this._load('photographers');
    return rows.sort((a, b) => a.id - b.id).map((r) => ({ ...r }));
  }
  async getPhotographerById(id) {
    const rows = await this._load('photographers');
    const r = rows.find((x) => x.id === Number(id));
    return r ? { ...r } : null;
  }
  async getPhotographerByEmail(email) {
    const rows = await this._load('photographers');
    const r = rows.find((x) => x.email.toLowerCase() === String(email).toLowerCase());
    return r ? { ...r } : null;
  }
  async updatePhotographer(id, patch) {
    const rows = await this._load('photographers');
    const r = rows.find((x) => x.id === Number(id));
    if (!r) return null;
    Object.assign(r, patch);
    await this._save('photographers');
    return { ...r };
  }

  // ---- galleries ----
  async createGallery(data) {
    const rows = await this._load('galleries');
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = genGalleryCode();
      if (rows.some((x) => x.code === code)) continue;
      const row = { id: await this._nextId('galleries'), code, cover_file_id: null, cover_font: 'Playfair Display', album_pick_limit: null, published: true, created_at: this._now(), ...data };
      rows.push(row);
      await this._save('galleries');
      return { ...row };
    }
    throw new Error('could not allocate a unique gallery code');
  }
  // Update a gallery's title / bride & groom names / cover font.
  async updateGallery(id, patch) {
    const rows = await this._load('galleries');
    const r = rows.find((x) => x.id === Number(id));
    if (!r) return null;
    Object.assign(r, patch);
    await this._save('galleries');
    return { ...r };
  }
  // Gallery cover hero: the photographer picks one photo as the cover
  // (null clears it back to the default = first photo). The file must
  // belong to the gallery — app.js checks that before calling.
  async setGalleryCover(id, fileId) {
    const rows = await this._load('galleries');
    const r = rows.find((x) => x.id === Number(id));
    if (!r) return null;
    r.cover_file_id = fileId == null ? null : Number(fileId);
    await this._save('galleries');
    return { ...r };
  }
  async getGalleryById(id) {
    const rows = await this._load('galleries');
    const r = rows.find((x) => x.id === Number(id));
    return r ? { ...r } : null;
  }
  async getGalleryByCode(code) {
    const rows = await this._load('galleries');
    const r = rows.find((x) => x.code === String(code));
    return r ? { ...r } : null;
  }
  async getGalleryBySlug(slug) {
    const rows = await this._load('galleries');
    const r = rows.find((x) => x.slug === String(slug));
    return r ? { ...r } : null;
  }
  async listGalleriesByPhotographer(photographerId) {
    const galleries = await this._load('galleries');
    const files = await this._load('gallery_files');
    return galleries
      .filter((g) => Number(g.photographer_id) === Number(photographerId))
      .sort((a, b) => b.id - a.id)
      .map((g) => ({
        ...g,
        file_count: files.filter((f) => Number(f.gallery_id) === Number(g.id)).length,
      }));
  }
  // Admin: EVERY gallery (all photographers), newest first, with the
  // file count each. The admin panel enriches these with owner + GB.
  async listAllGalleries() {
    const galleries = await this._load('galleries');
    const files = await this._load('gallery_files');
    return galleries
      .sort((a, b) => b.id - a.id)
      .map((g) => ({
        ...g,
        file_count: files.filter((f) => Number(f.gallery_id) === Number(g.id)).length,
      }));
  }
  // Admin: every gallery file (for storage accounting: r2_key -> size).
  async listAllGalleryFiles() {
    const rows = await this._load('gallery_files');
    return rows.sort((a, b) => a.id - b.id).map((f) => ({ ...f }));
  }
  async deleteGallery(id) {
    // _load returns the cached array by reference — removals must mutate
    // that same array in place or _save writes the stale rows back.
    // Cascades (mirroring the Postgres ON DELETE CASCADE in schema.sql):
    // files + sections + favorites + album picks + events +
    // testimonials of this gallery all go.
    const galleries = await this._load('galleries');
    const gi = galleries.findIndex((x) => x.id === Number(id));
    if (gi === -1) return false;
    galleries.splice(gi, 1);
    await this._save('galleries');
    const files = await this._load('gallery_files');
    for (let i = files.length - 1; i >= 0; i--) {
      if (Number(files[i].gallery_id) === Number(id)) files.splice(i, 1);
    }
    await this._save('gallery_files');
    for (const table of ['gallery_sections', 'gallery_favorites', 'gallery_album_picks', 'gallery_events', 'gallery_testimonials']) {
      const rows = await this._load(table);
      for (let i = rows.length - 1; i >= 0; i--) {
        if (Number(rows[i].gallery_id) === Number(id)) rows.splice(i, 1);
      }
      await this._save(table);
    }
    return true;
  }
  // Galleries whose expiry has passed (for the cleanup cron).
  async listExpiredGalleries() {
    const rows = await this._load('galleries');
    const now = Date.now();
    return rows
      .filter((g) => new Date(g.expires_at).getTime() < now)
      .map((g) => ({ ...g }));
  }

  // ---- gallery files ----
  async addGalleryFiles(galleryId, files) {
    const rows = await this._load('gallery_files');
    const out = [];
    for (const f of files) {
      const row = { id: await this._nextId('gallery_files'), gallery_id: Number(galleryId), created_at: this._now(), ...f };
      // section_id is always present (null = uncategorized) so readers
      // never see undefined on rows written before sections existed.
      row.section_id = row.section_id == null ? null : Number(row.section_id);
      rows.push(row);
      out.push({ ...row });
    }
    await this._save('gallery_files');
    return out;
  }
  async listGalleryFiles(galleryId) {
    const rows = await this._load('gallery_files');
    return rows.filter((f) => Number(f.gallery_id) === Number(galleryId))
      .sort((a, b) => a.id - b.id).map((f) => ({ ...f }));
  }
  async getGalleryFile(id) {
    const rows = await this._load('gallery_files');
    const r = rows.find((x) => x.id === Number(id));
    return r ? { ...r } : null;
  }
  async deleteGalleryFile(id) {
    const rows = await this._load('gallery_files');
    const i = rows.findIndex((x) => x.id === Number(id));
    if (i === -1) return false;
    const file = rows[i];
    rows.splice(i, 1);
    await this._save('gallery_files');
    // Deleting the cover photo clears the cover (mirrors the Postgres
    // ON DELETE SET NULL on galleries.cover_file_id).
    const galleries = await this._load('galleries');
    const g = galleries.find((x) => x.id === Number(file.gallery_id));
    if (g && Number(g.cover_file_id) === Number(id)) {
      g.cover_file_id = null;
      await this._save('galleries');
    }
    return true;
  }

  // ---- gallery sections (Pixells-style "إضافة قسم") ----
  // A section is only a label on photos: uncategorized = section_id
  // null. Deleting a section NEVER deletes photos — they move back to
  // uncategorized (mirrors the Postgres ON DELETE SET NULL).
  async listGallerySections(galleryId) {
    const rows = await this._load('gallery_sections');
    return rows.filter((s) => Number(s.gallery_id) === Number(galleryId))
      .sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id)).map((s) => ({ ...s }));
  }
  async createGallerySection(galleryId, title) {
    const rows = await this._load('gallery_sections');
    const mine = rows.filter((s) => Number(s.gallery_id) === Number(galleryId));
    const sortOrder = mine.reduce((m, s) => Math.max(m, Number(s.sort_order) || 0), 0) + 1;
    const row = {
      id: await this._nextId('gallery_sections'), gallery_id: Number(galleryId),
      title: String(title).trim(), sort_order: sortOrder, created_at: this._now(),
    };
    rows.push(row);
    await this._save('gallery_sections');
    return { ...row };
  }
  async getGallerySection(id) {
    const rows = await this._load('gallery_sections');
    const r = rows.find((x) => x.id === Number(id));
    return r ? { ...r } : null;
  }
  async updateGallerySection(id, patch) {
    const rows = await this._load('gallery_sections');
    const r = rows.find((x) => x.id === Number(id));
    if (!r) return null;
    Object.assign(r, patch);
    await this._save('gallery_sections');
    return { ...r };
  }
  async deleteGallerySection(id) {
    const sections = await this._load('gallery_sections');
    const i = sections.findIndex((x) => x.id === Number(id));
    if (i === -1) return null;
    const section = sections[i];
    // Photos first: back to uncategorized, never deleted.
    const files = await this._load('gallery_files');
    let moved = 0;
    for (const f of files) {
      if (Number(f.section_id) === Number(id)) { f.section_id = null; moved++; }
    }
    await this._save('gallery_files');
    sections.splice(i, 1);
    await this._save('gallery_sections');
    return { ...section, moved };
  }
  async setGalleryFileSection(fileId, sectionId) {
    const rows = await this._load('gallery_files');
    const r = rows.find((x) => x.id === Number(fileId));
    if (!r) return null;
    r.section_id = sectionId == null ? null : Number(sectionId);
    await this._save('gallery_files');
    return { ...r };
  }

  // ---- favorites (client picks) ----
  async toggleFavorite(galleryId, fileId, clientRef) {
    const rows = await this._load('gallery_favorites');
    const i = rows.findIndex((x) => Number(x.gallery_id) === Number(galleryId)
      && Number(x.file_id) === Number(fileId) && x.client_ref === clientRef);
    if (i !== -1) {
      rows.splice(i, 1);
      await this._save('gallery_favorites');
      return { favorited: false };
    }
    rows.push({
      id: await this._nextId('gallery_favorites'), gallery_id: Number(galleryId),
      file_id: Number(fileId), client_ref: clientRef, created_at: this._now(),
    });
    await this._save('gallery_favorites');
    return { favorited: true };
  }
  async getFavoriteFileIds(galleryId, clientRef) {
    const rows = await this._load('gallery_favorites');
    return rows
      .filter((x) => Number(x.gallery_id) === Number(galleryId) && x.client_ref === clientRef)
      .map((x) => x.file_id);
  }
  async getFavoriteSummary(galleryId) {
    const rows = await this._load('gallery_favorites');
    const files = await this._load('gallery_files');
    const mine = rows.filter((x) => Number(x.gallery_id) === Number(galleryId));
    const byFileMap = new Map();
    const byClientMap = new Map();
    for (const r of mine) {
      if (!byFileMap.has(r.file_id)) byFileMap.set(r.file_id, { file_id: r.file_id, count: 0, clients: [] });
      const bf = byFileMap.get(r.file_id);
      bf.count += 1;
      bf.clients.push(r.client_ref);
      if (!byClientMap.has(r.client_ref)) {
        byClientMap.set(r.client_ref, { client_ref: r.client_ref, file_ids: [], created_at: r.created_at });
      }
      const bc = byClientMap.get(r.client_ref);
      bc.file_ids.push(r.file_id);
      if (r.created_at > bc.created_at) bc.created_at = r.created_at;
    }
    const byFile = [...byFileMap.values()]
      .sort((a, b) => b.count - a.count || a.file_id - b.file_id)
      .map((x) => ({ ...x, filename: files.find((f) => f.id === x.file_id)?.filename || null }));
    const byClient = [...byClientMap.values()]
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || 0);
    return { byFile, byClient };
  }

  // ---- album picks (client's wedding-album selection) ----
  // Same shape as favorites, but a SEPARATE list with its own limit:
  // the client marks the photos they want in their album (✓), not the
  // ones they heart. The limit itself is enforced in app.js (it needs
  // the gallery row); these methods only toggle / read.
  async toggleAlbumPick(galleryId, fileId, clientRef) {
    const rows = await this._load('gallery_album_picks');
    const i = rows.findIndex((x) => Number(x.gallery_id) === Number(galleryId)
      && Number(x.file_id) === Number(fileId) && x.client_ref === clientRef);
    if (i !== -1) {
      rows.splice(i, 1);
      await this._save('gallery_album_picks');
      return { picked: false };
    }
    rows.push({
      id: await this._nextId('gallery_album_picks'), gallery_id: Number(galleryId),
      file_id: Number(fileId), client_ref: clientRef, created_at: this._now(),
    });
    await this._save('gallery_album_picks');
    return { picked: true };
  }
  async getAlbumPickFileIds(galleryId, clientRef) {
    const rows = await this._load('gallery_album_picks');
    return rows
      .filter((x) => Number(x.gallery_id) === Number(galleryId) && x.client_ref === clientRef)
      .map((x) => x.file_id);
  }
  // Owner view: picks grouped by client (newest client first), each with
  // its count + file ids. No byFile breakdown — the photographer cares
  // which client picked what, not which photo is most picked.
  async getAlbumPickSummary(galleryId) {
    const rows = await this._load('gallery_album_picks');
    const mine = rows.filter((x) => Number(x.gallery_id) === Number(galleryId));
    const byClientMap = new Map();
    for (const r of mine) {
      if (!byClientMap.has(r.client_ref)) {
        byClientMap.set(r.client_ref, { client_ref: r.client_ref, count: 0, file_ids: [], created_at: r.created_at });
      }
      const bc = byClientMap.get(r.client_ref);
      bc.count += 1;
      bc.file_ids.push(r.file_id);
      if (r.created_at > bc.created_at) bc.created_at = r.created_at;
    }
    const byClient = [...byClientMap.values()]
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || 0);
    return { byClient };
  }

  // ---- activity events ----
  async logGalleryEvent(galleryId, type, fileId, clientRef) {
    const rows = await this._load('gallery_events');
    // Push FIRST so the event is visible to readers immediately: this log is
    // fire-and-forget, and _nextId does disk I/O (~10ms) which would otherwise
    // delay visibility and race a follow-up activity read (e.g. right after
    // a zip download). The id is assigned to the same object afterwards, so
    // the cached row (and the later _save) always carry the persisted id.
    const row = {
      id: rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1,
      gallery_id: Number(galleryId), type,
      file_id: fileId == null ? null : Number(fileId), client_ref: clientRef || null,
      created_at: this._now(),
    };
    rows.push(row);
    try { row.id = await this._nextId('gallery_events'); } catch { /* keep provisional id */ }
    await this._save('gallery_events');
    return { ...row };
  }
  async listActivity(photographerId, limit = 50) {
    const galleries = await this._load('galleries');
    const files = await this._load('gallery_files');
    const events = await this._load('gallery_events');
    const myIds = new Set(
      galleries.filter((g) => Number(g.photographer_id) === Number(photographerId)).map((g) => g.id),
    );
    const titleOf = new Map(galleries.map((g) => [g.id, g.title]));
    const nameOf = new Map(files.map((f) => [f.id, f.filename]));
    return events
      .filter((e) => myIds.has(Number(e.gallery_id)))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, limit)
      .map((e) => ({
        ...e,
        gallery_title: titleOf.get(Number(e.gallery_id)) || null,
        filename: e.file_id == null ? null : (nameOf.get(Number(e.file_id)) || null),
      }));
  }

  // Monthly views: gallery opens by this photographer since the given
  // ISO date (start of the current month). A real DB count, not the
  // capped 50-event activity feed.
  async countOpensSince(photographerId, sinceIso) {
    const galleries = await this._load('galleries');
    const events = await this._load('gallery_events');
    const myIds = new Set(
      galleries.filter((g) => Number(g.photographer_id) === Number(photographerId)).map((g) => g.id),
    );
    return events.filter((e) => myIds.has(Number(e.gallery_id)) && e.type === 'open' && String(e.created_at) >= sinceIso).length;
  }

  // Per-gallery event count (opens / downloads / zips), optionally
  // since a date — the detail page's analytics rail.
  async countGalleryEvents(galleryId, type, sinceIso) {
    const events = await this._load('gallery_events');
    return events.filter((e) => Number(e.gallery_id) === Number(galleryId) && e.type === type && (!sinceIso || String(e.created_at) >= sinceIso)).length;
  }

  // Gallery events, newest first — the analytics page (views /
  // downloads / shares). `types` filters by event type.
  async listGalleryEvents(galleryId, types, { since, limit = 200 } = {}) {
    const events = await this._load('gallery_events');
    return events
      .filter((e) => Number(e.gallery_id) === Number(galleryId)
        && (!types || types.includes(e.type))
        && (!since || String(e.created_at) >= since))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, limit)
      .map((e) => ({ ...e }));
  }
  // Download allowance used by one visitor (client_ref): a single
  // download consumes 1, a ZIP consumes the whole gallery (fileCount).
  async countDownloadsByClient(galleryId, clientRef, fileCount) {
    const events = await this._load('gallery_events');
    let used = 0;
    for (const e of events) {
      if (Number(e.gallery_id) !== Number(galleryId) || e.client_ref !== clientRef) continue;
      if (e.type === 'download') used += 1;
      else if (e.type === 'zip') used += Math.max(1, Number(fileCount) || 0);
    }
    return used;
  }
  // Snippet photos: shown before the password when show_snippets is on.
  async setGalleryFileSnippet(fileId, snippet) {
    const rows = await this._load('gallery_files');
    const r = rows.find((x) => x.id === Number(fileId));
    if (!r) return null;
    r.snippet = !!snippet;
    await this._save('gallery_files');
    return { ...r };
  }
  async countSnippets(galleryId) {
    const rows = await this._load('gallery_files');
    return rows.filter((f) => Number(f.gallery_id) === Number(galleryId) && f.snippet).length;
  }
  async listSnippetFiles(galleryId) {
    const rows = await this._load('gallery_files');
    return rows.filter((f) => Number(f.gallery_id) === Number(galleryId) && f.snippet)
      .sort((a, b) => a.id - b.id).map((f) => ({ ...f }));
  }
  // Landing "trusted photographers": photographers with at least one
  // published gallery — name + gallery/photo counts, no email.
  async listPublicPhotographers() {
    const photographers = await this._load('photographers');
    const galleries = await this._load('galleries');
    const files = await this._load('gallery_files');
    const out = [];
    for (const p of photographers) {
      const mine = galleries.filter((g) => Number(g.photographer_id) === Number(p.id) && g.published !== false);
      if (!mine.length) continue;
      const ids = new Set(mine.map((g) => g.id));
      out.push({ id: p.id, name: p.name, galleries: mine.length, photos: files.filter((f) => ids.has(Number(f.gallery_id))).length });
    }
    return out.sort((a, b) => b.galleries - a.galleries || b.photos - a.photos);
  }

  // ---- testimonials (client opinion) ----
  async upsertTestimonial(galleryId, data) {
    const rows = await this._load('gallery_testimonials');
    const existing = rows.find((x) => Number(x.gallery_id) === Number(galleryId) && x.client_ref === data.client_ref);
    if (existing) {
      Object.assign(existing, {
        client_name: data.client_name ?? null, rating: data.rating ?? null,
        text: data.text, created_at: this._now(),
      });
      await this._save('gallery_testimonials');
      return { ...existing };
    }
    const row = {
      id: await this._nextId('gallery_testimonials'), gallery_id: Number(galleryId),
      client_name: data.client_name ?? null, rating: data.rating ?? null,
      text: data.text, client_ref: data.client_ref, created_at: this._now(),
    };
    rows.push(row);
    await this._save('gallery_testimonials');
    return { ...row };
  }
  async getTestimonialByClient(galleryId, clientRef) {
    const rows = await this._load('gallery_testimonials');
    const r = rows.find((x) => Number(x.gallery_id) === Number(galleryId) && x.client_ref === clientRef);
    return r ? { ...r } : null;
  }
  async listTestimonials(galleryId) {
    const rows = await this._load('gallery_testimonials');
    return rows
      .filter((x) => Number(x.gallery_id) === Number(galleryId))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .map((x) => ({ ...x }));
  }
  // Public landing page: the most recent client opinions across all
  // galleries — only what is already public on the gallery pages
  // (name, stars, text, gallery title). No client_ref, no emails.
  async listRecentTestimonials(limit = 6) {
    const rows = await this._load('gallery_testimonials');
    const galleries = await this._load('galleries');
    const byId = new Map(galleries.map((g) => [Number(g.id), g]));
    const titleOf = (g) => {
      if (!g) return null;
      const b = String(g.bride_name || '').trim(), gr = String(g.groom_name || '').trim();
      return (b && gr) ? b + ' & ' + gr : (b || gr || g.title || null);
    };
    return rows
      .filter((x) => String(x.text || '').trim().length > 0)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, limit)
      .map((x) => ({
        name: x.client_name || null, rating: x.rating ?? null, text: x.text,
        gallery: titleOf(byId.get(Number(x.gallery_id))), created_at: x.created_at,
      }));
  }
  async deleteTestimonial(id) {
    const rows = await this._load('gallery_testimonials');
    const i = rows.findIndex((x) => x.id === Number(id));
    if (i === -1) return false;
    rows.splice(i, 1);
    await this._save('gallery_testimonials');
    return true;
  }
}

// ---------------------------------------------------------------------------
// Supabase driver
// ---------------------------------------------------------------------------
class SupabaseDb {
  kind = 'supabase';
  constructor(env) {
    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
      throw new Error('Supabase driver needs SUPABASE_URL and SUPABASE_ANON_KEY');
    }
    this.sb = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  _check(res, what) {
    if (res.error) throw new Error(`${what}: ${res.error.message}`);
    return res.data;
  }
  _row(res, what) {
    const data = this._check(res, what);
    return data ?? null;
  }
  // The gallery_sections table / gallery_files.section_id column arrive
  // via migration — before that, PostgREST answers PGRST205 (no such
  // table) / PGRST204 (no such column). Reads treat that as "no
  // sections yet"; writes surface it as a migration-pending error.
  _isMissingTable(res) {
    return !!res.error && (res.error.code === 'PGRST205' || /Could not find the table/.test(res.error.message || ''));
  }
  _isMissingColumn(res) {
    return !!res.error && (res.error.code === 'PGRST204' || /Could not find the .* column/.test(res.error.message || ''));
  }

  // ---- contact messages (homepage #/contact form) ----
  async createContactMessage(data) {
    return this._row(
      await this.sb.from('contact_messages').insert({
        name: data.name, email: data.email, message: data.message,
      }).select().single(),
      'createContactMessage',
    );
  }
  // Admin inbox: newest first.
  async listContactMessages(limit = 50) {
    return this._check(
      await this.sb.from('contact_messages').select('*')
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(limit),
      'listContactMessages',
    );
  }
  async deleteContactMessage(id) {
    const res = await this.sb.from('contact_messages').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deleteContactMessage: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  // Mark a message read/unread. The `read` column arrives via migration
  // — when it is not there yet (PGRST204), throw the same missing-column
  // error the other new-column paths use so the route can answer 503.
  // `.select()` (not `.single()`) so an unknown id returns null (404)
  // instead of a zero-rows error.
  async updateContactMessage(id, patch) {
    const res = await this.sb.from('contact_messages').update(patch).eq('id', Number(id)).select();
    if (this._isMissingColumn(res)) throw new Error('contact_messages.read column is missing (run the migration)');
    const rows = this._check(res, 'updateContactMessage');
    return rows?.[0] ?? null;
  }

  // ---- photographers ----
  async createPhotographer(data) {
    return this._row(await this.sb.from('photographers').insert(data).select().single(), 'createPhotographer');
  }
  // Admin: every photographer, oldest first.
  async listPhotographers() {
    return this._check(
      await this.sb.from('photographers').select('*').order('id', { ascending: true }),
      'listPhotographers',
    );
  }
  async getPhotographerById(id) {
    return this._row(await this.sb.from('photographers').select('*').eq('id', Number(id)).maybeSingle(), 'getPhotographerById');
  }
  async getPhotographerByEmail(email) {
    return this._row(await this.sb.from('photographers').select('*').ilike('email', String(email)).maybeSingle(), 'getPhotographerByEmail');
  }
  async updatePhotographer(id, patch) {
    return this._row(await this.sb.from('photographers').update(patch).eq('id', Number(id)).select().single(), 'updatePhotographer');
  }

  // ---- galleries ----
  async createGallery(data) {
    let payload = { ...data };
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = genGalleryCode();
      const res = await this.sb.from('galleries').insert({ ...payload, code }).select().single();
      if (!res.error) return res.data;
      // The event_date column arrives via migration — if it is not
      // there yet (PGRST204), drop the field and retry once so gallery
      // creation never breaks; the date just stays unset.
      if (res.error.code === 'PGRST204' && payload.event_date !== undefined) {
        delete payload.event_date;
        continue;
      }
      // Unique collision on code — retry with a fresh code.
      if (res.error.code === '23505' && attempt < 4) continue;
      throw new Error(`createGallery: ${res.error.message}`);
    }
    throw new Error('could not allocate a unique gallery code');
  }
  async getGalleryById(id) {
    return this._row(await this.sb.from('galleries').select('*').eq('id', Number(id)).maybeSingle(), 'getGalleryById');
  }
  async getGalleryByCode(code) {
    return this._row(await this.sb.from('galleries').select('*').eq('code', String(code)).maybeSingle(), 'getGalleryByCode');
  }
  async getGalleryBySlug(slug) {
    return this._row(await this.sb.from('galleries').select('*').eq('slug', String(slug)).maybeSingle(), 'getGalleryBySlug');
  }
  // Gallery cover hero: set (file id) or clear (null).
  async setGalleryCover(id, fileId) {
    return this._row(
      await this.sb.from('galleries').update({ cover_file_id: fileId == null ? null : Number(fileId) })
        .eq('id', Number(id)).select().single(),
      'setGalleryCover',
    );
  }
  // Update a gallery's title / bride & groom names / cover font.
  async updateGallery(id, patch) {
    // Same fallback as createGallery (columns arrive via migration):
    // on PGRST204 drop every not-yet-migrated field and retry once
    // instead of failing the whole update.
    let res = await this.sb.from('galleries').update(patch).eq('id', Number(id)).select().single();
    if (res.error && res.error.code === 'PGRST204') {
      const rest = { ...patch };
      for (const k of NEW_GALLERY_COLUMNS) delete rest[k];
      if (Object.keys(rest).length !== Object.keys(patch).length) {
        res = await this.sb.from('galleries').update(rest).eq('id', Number(id)).select().single();
      }
    }
    return this._row(res, 'updateGallery');
  }
  async listGalleriesByPhotographer(photographerId) {
    const galleries = this._check(
      await this.sb.from('galleries').select('*').eq('photographer_id', Number(photographerId)).order('id', { ascending: false }),
      'listGalleriesByPhotographer',
    );
    if (!galleries.length) return [];
    const ids = galleries.map((g) => g.id);
    const files = this._check(
      await this.sb.from('gallery_files').select('gallery_id').in('gallery_id', ids),
      'listGalleriesByPhotographer:files',
    );
    const counts = new Map();
    for (const f of files) counts.set(f.gallery_id, (counts.get(f.gallery_id) || 0) + 1);
    return galleries.map((g) => ({ ...g, file_count: counts.get(g.id) || 0 }));
  }
  // Admin: EVERY gallery (all photographers), newest first, with the
  // file count each. The admin panel enriches these with owner + GB.
  async listAllGalleries() {
    const galleries = this._check(
      await this.sb.from('galleries').select('*').order('id', { ascending: false }),
      'listAllGalleries',
    );
    if (!galleries.length) return [];
    const ids = galleries.map((g) => g.id);
    const files = this._check(
      await this.sb.from('gallery_files').select('gallery_id').in('gallery_id', ids),
      'listAllGalleries:files',
    );
    const counts = new Map();
    for (const f of files) counts.set(f.gallery_id, (counts.get(f.gallery_id) || 0) + 1);
    return galleries.map((g) => ({ ...g, file_count: counts.get(g.id) || 0 }));
  }
  // Admin: every gallery file (for storage accounting: r2_key -> size).
  async listAllGalleryFiles() {
    return this._check(
      await this.sb.from('gallery_files').select('id, gallery_id, r2_key, size_bytes').order('id', { ascending: true }),
      'listAllGalleryFiles',
    );
  }
  async deleteGallery(id) {
    const res = await this.sb.from('galleries').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deleteGallery: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  // Galleries whose expiry has passed (for the cleanup cron). Files +
  // favorites + events + testimonials go with the gallery via the
  // ON DELETE CASCADE foreign keys in schema.sql.
  async listExpiredGalleries() {
    return this._check(
      await this.sb.from('galleries').select('*').lt('expires_at', new Date().toISOString()),
      'listExpiredGalleries',
    );
  }

  // ---- gallery files ----
  async addGalleryFiles(galleryId, files) {
    const rows = files.map((f) => ({ gallery_id: Number(galleryId), ...f }));
    let res = await this.sb.from('gallery_files').insert(rows).select();
    // The section_id column arrives via migration — if it is not there
    // yet (PGRST204), drop the field and retry once so uploads never
    // break; the photos just land uncategorized.
    if (res.error && this._isMissingColumn(res) && rows.some((r) => r.section_id !== undefined)) {
      res = await this.sb.from('gallery_files')
        .insert(rows.map(({ section_id, ...rest }) => rest)).select();
    }
    return this._check(res, 'addGalleryFiles');
  }
  async listGalleryFiles(galleryId) {
    return this._check(
      await this.sb.from('gallery_files').select('*').eq('gallery_id', Number(galleryId)).order('id', { ascending: true }),
      'listGalleryFiles',
    );
  }
  async getGalleryFile(id) {
    return this._row(await this.sb.from('gallery_files').select('*').eq('id', Number(id)).maybeSingle(), 'getGalleryFile');
  }
  async deleteGalleryFile(id) {
    const res = await this.sb.from('gallery_files').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deleteGalleryFile: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }

  // ---- gallery sections (Pixells-style "إضافة قسم") ----
  // Reads treat a missing table as "no sections yet" (pre-migration);
  // writes fail loudly so the API can answer 503 instead of losing data.
  async listGallerySections(galleryId) {
    const res = await this.sb.from('gallery_sections').select('*')
      .eq('gallery_id', Number(galleryId)).order('sort_order', { ascending: true }).order('id', { ascending: true });
    if (this._isMissingTable(res)) return [];
    return this._check(res, 'listGallerySections');
  }
  async createGallerySection(galleryId, title) {
    const existing = await this.listGallerySections(galleryId);
    const sortOrder = existing.reduce((m, s) => Math.max(m, Number(s.sort_order) || 0), 0) + 1;
    const res = await this.sb.from('gallery_sections')
      .insert({ gallery_id: Number(galleryId), title: String(title).trim(), sort_order: sortOrder })
      .select().single();
    if (this._isMissingTable(res)) throw new Error('gallery_sections table is missing (run the migration)');
    return this._row(res, 'createGallerySection');
  }
  async getGallerySection(id) {
    const res = await this.sb.from('gallery_sections').select('*').eq('id', Number(id)).maybeSingle();
    if (this._isMissingTable(res)) return null;
    return this._row(res, 'getGallerySection');
  }
  async updateGallerySection(id, patch) {
    const res = await this.sb.from('gallery_sections').update(patch).eq('id', Number(id)).select().single();
    if (this._isMissingTable(res)) return null;
    return this._row(res, 'updateGallerySection');
  }
  async deleteGallerySection(id) {
    const section = await this.getGallerySection(id);
    if (!section) return null;
    // Photos first: back to uncategorized, never deleted.
    const files = await this.sb.from('gallery_files').select('id').eq('section_id', Number(id));
    if (files.error && !this._isMissingColumn(files)) throw new Error(`deleteGallerySection: ${files.error.message}`);
    const moved = this._isMissingColumn(files) ? 0 : (files.data || []).length;
    if (!this._isMissingColumn(files)) {
      const res = await this.sb.from('gallery_files').update({ section_id: null }).eq('section_id', Number(id));
      if (res.error) throw new Error(`deleteGallerySection: ${res.error.message}`);
    }
    const res = await this.sb.from('gallery_sections').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deleteGallerySection: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0 ? { ...section, moved } : null;
  }
  async setGalleryFileSection(fileId, sectionId) {
    const res = await this.sb.from('gallery_files')
      .update({ section_id: sectionId == null ? null : Number(sectionId) })
      .eq('id', Number(fileId)).select().single();
    if (this._isMissingColumn(res)) throw new Error('gallery_files.section_id column is missing (run the migration)');
    return this._row(res, 'setGalleryFileSection');
  }

  // ---- favorites (client picks) ----
  async toggleFavorite(galleryId, fileId, clientRef) {
    const existing = this._row(
      await this.sb.from('gallery_favorites').select('id')
        .eq('gallery_id', Number(galleryId)).eq('file_id', Number(fileId)).eq('client_ref', clientRef).maybeSingle(),
      'toggleFavorite:lookup',
    );
    if (existing) {
      const res = await this.sb.from('gallery_favorites').delete().eq('id', existing.id);
      if (res.error) throw new Error(`toggleFavorite: ${res.error.message}`);
      return { favorited: false };
    }
    const inserted = this._row(
      await this.sb.from('gallery_favorites')
        .insert({ gallery_id: Number(galleryId), file_id: Number(fileId), client_ref: clientRef })
        .select().single(),
      'toggleFavorite:insert',
    );
    return { favorited: !!inserted };
  }
  async getFavoriteFileIds(galleryId, clientRef) {
    const rows = this._check(
      await this.sb.from('gallery_favorites').select('file_id')
        .eq('gallery_id', Number(galleryId)).eq('client_ref', clientRef),
      'getFavoriteFileIds',
    );
    return rows.map((r) => r.file_id);
  }
  async getFavoriteSummary(galleryId) {
    const rows = this._check(
      await this.sb.from('gallery_favorites').select('*').eq('gallery_id', Number(galleryId)),
      'getFavoriteSummary',
    );
    const files = this._check(
      await this.sb.from('gallery_files').select('id, filename').eq('gallery_id', Number(galleryId)),
      'getFavoriteSummary:files',
    );
    const nameOf = new Map(files.map((f) => [f.id, f.filename]));
    const byFileMap = new Map();
    const byClientMap = new Map();
    for (const r of rows) {
      if (!byFileMap.has(r.file_id)) byFileMap.set(r.file_id, { file_id: r.file_id, count: 0, clients: [] });
      const bf = byFileMap.get(r.file_id);
      bf.count += 1;
      bf.clients.push(r.client_ref);
      if (!byClientMap.has(r.client_ref)) {
        byClientMap.set(r.client_ref, { client_ref: r.client_ref, file_ids: [], created_at: r.created_at });
      }
      const bc = byClientMap.get(r.client_ref);
      bc.file_ids.push(r.file_id);
      if (r.created_at > bc.created_at) bc.created_at = r.created_at;
    }
    const byFile = [...byFileMap.values()]
      .sort((a, b) => b.count - a.count || a.file_id - b.file_id)
      .map((x) => ({ ...x, filename: nameOf.get(x.file_id) || null }));
    const byClient = [...byClientMap.values()]
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return { byFile, byClient };
  }

  // ---- album picks (client's wedding-album selection) ----
  // Separate from favorites (heart): the client marks the photos they
  // want in their album (✓). The per-client limit is enforced in app.js.
  async toggleAlbumPick(galleryId, fileId, clientRef) {
    const existing = this._row(
      await this.sb.from('gallery_album_picks').select('id')
        .eq('gallery_id', Number(galleryId)).eq('file_id', Number(fileId)).eq('client_ref', clientRef).maybeSingle(),
      'toggleAlbumPick:lookup',
    );
    if (existing) {
      const res = await this.sb.from('gallery_album_picks').delete().eq('id', existing.id);
      if (res.error) throw new Error(`toggleAlbumPick: ${res.error.message}`);
      return { picked: false };
    }
    const inserted = this._row(
      await this.sb.from('gallery_album_picks')
        .insert({ gallery_id: Number(galleryId), file_id: Number(fileId), client_ref: clientRef })
        .select().single(),
      'toggleAlbumPick:insert',
    );
    return { picked: !!inserted };
  }
  async getAlbumPickFileIds(galleryId, clientRef) {
    const rows = this._check(
      await this.sb.from('gallery_album_picks').select('file_id')
        .eq('gallery_id', Number(galleryId)).eq('client_ref', clientRef),
      'getAlbumPickFileIds',
    );
    return rows.map((r) => r.file_id);
  }
  // Owner view: picks grouped by client (newest client first).
  async getAlbumPickSummary(galleryId) {
    const rows = this._check(
      await this.sb.from('gallery_album_picks').select('*').eq('gallery_id', Number(galleryId)),
      'getAlbumPickSummary',
    );
    const byClientMap = new Map();
    for (const r of rows) {
      if (!byClientMap.has(r.client_ref)) {
        byClientMap.set(r.client_ref, { client_ref: r.client_ref, count: 0, file_ids: [], created_at: r.created_at });
      }
      const bc = byClientMap.get(r.client_ref);
      bc.count += 1;
      bc.file_ids.push(r.file_id);
      if (r.created_at > bc.created_at) bc.created_at = r.created_at;
    }
    const byClient = [...byClientMap.values()]
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return { byClient };
  }

  // ---- activity events ----
  async logGalleryEvent(galleryId, type, fileId, clientRef) {
    return this._row(
      await this.sb.from('gallery_events').insert({
        gallery_id: Number(galleryId), type,
        file_id: fileId == null ? null : Number(fileId), client_ref: clientRef || null,
      }).select().single(),
      'logGalleryEvent',
    );
  }
  async listActivity(photographerId, limit = 50) {
    const galleries = await this.listGalleriesByPhotographer(photographerId);
    if (!galleries.length) return [];
    const ids = galleries.map((g) => g.id);
    const rows = this._check(
      await this.sb.from('gallery_events')
        .select('*, galleries(title), gallery_files(filename)')
        .in('gallery_id', ids)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit),
      'listActivity',
    );
    return rows.map((e) => ({
      id: e.id, gallery_id: e.gallery_id, type: e.type, file_id: e.file_id,
      client_ref: e.client_ref, created_at: e.created_at,
      gallery_title: e.galleries?.title || null,
      filename: e.gallery_files?.filename || null,
    }));
  }

  // Monthly views: gallery opens by this photographer since the given
  // ISO date (start of the current month). A real DB count, not the
  // capped 50-event activity feed.
  async countOpensSince(photographerId, sinceIso) {
    const galleries = await this.listGalleriesByPhotographer(photographerId);
    if (!galleries.length) return 0;
    const rows = this._check(
      await this.sb.from('gallery_events').select('id')
        .in('gallery_id', galleries.map((g) => g.id))
        .eq('type', 'open').gte('created_at', sinceIso),
      'countOpensSince',
    );
    return rows.length;
  }

  // Per-gallery event count (opens / downloads / zips), optionally
  // since a date — the detail page's analytics rail.
  async countGalleryEvents(galleryId, type, sinceIso) {
    let q = this.sb.from('gallery_events').select('id').eq('gallery_id', Number(galleryId)).eq('type', type);
    if (sinceIso) q = q.gte('created_at', sinceIso);
    const rows = this._check(await q, 'countGalleryEvents');
    return rows.length;
  }

  // Gallery events, newest first — the analytics page (views /
  // downloads / shares). `types` filters by event type.
  async listGalleryEvents(galleryId, types, { since, limit = 200 } = {}) {
    let q = this.sb.from('gallery_events').select('*').eq('gallery_id', Number(galleryId));
    if (types && types.length) q = q.in('type', types);
    if (since) q = q.gte('created_at', since);
    q = q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
    return this._check(await q, 'listGalleryEvents');
  }
  // Download allowance used by one visitor (client_ref): a single
  // download consumes 1, a ZIP consumes the whole gallery (fileCount).
  async countDownloadsByClient(galleryId, clientRef, fileCount) {
    const rows = this._check(
      await this.sb.from('gallery_events').select('type').eq('gallery_id', Number(galleryId)).eq('client_ref', clientRef).in('type', ['download', 'zip']),
      'countDownloadsByClient',
    );
    let used = 0;
    for (const r of rows) {
      if (r.type === 'download') used += 1;
      else if (r.type === 'zip') used += Math.max(1, Number(fileCount) || 0);
    }
    return used;
  }
  // Snippet photos: shown before the password when show_snippets is on.
  async setGalleryFileSnippet(fileId, snippet) {
    const res = await this.sb.from('gallery_files')
      .update({ snippet: !!snippet }).eq('id', Number(fileId)).select().single();
    if (this._isMissingColumn(res)) throw new Error('gallery_files.snippet column is missing (run the migration)');
    return this._row(res, 'setGalleryFileSnippet');
  }
  async countSnippets(galleryId) {
    const rows = this._check(
      await this.sb.from('gallery_files').select('id').eq('gallery_id', Number(galleryId)).eq('snippet', true),
      'countSnippets',
    );
    return rows.length;
  }
  async listSnippetFiles(galleryId) {
    return this._check(
      await this.sb.from('gallery_files').select('*').eq('gallery_id', Number(galleryId)).eq('snippet', true).order('id', { ascending: true }),
      'listSnippetFiles',
    );
  }
  // Landing "trusted photographers": photographers with at least one
  // published gallery — name + gallery/photo counts, no email.
  async listPublicPhotographers() {
    const photographers = this._check(await this.sb.from('photographers').select('id, name'), 'listPublicPhotographers');
    const galleries = this._check(await this.sb.from('galleries').select('id, photographer_id, published'), 'listPublicPhotographers:galleries');
    const files = this._check(await this.sb.from('gallery_files').select('gallery_id'), 'listPublicPhotographers:files');
    const photosOf = new Map();
    for (const f of files) photosOf.set(f.gallery_id, (photosOf.get(f.gallery_id) || 0) + 1);
    const out = [];
    for (const p of photographers) {
      const mine = galleries.filter((g) => Number(g.photographer_id) === Number(p.id) && g.published !== false);
      if (!mine.length) continue;
      out.push({ id: p.id, name: p.name, galleries: mine.length, photos: mine.reduce((n, g) => n + (photosOf.get(g.id) || 0), 0) });
    }
    return out.sort((a, b) => b.galleries - a.galleries || b.photos - a.photos);
  }

  // ---- testimonials (client opinion) ----
  async upsertTestimonial(galleryId, data) {
    return this._row(
      await this.sb.from('gallery_testimonials').upsert({
        gallery_id: Number(galleryId),
        client_name: data.client_name ?? null, rating: data.rating ?? null,
        text: data.text, client_ref: data.client_ref,
      }, { onConflict: 'gallery_id,client_ref' }).select().single(),
      'upsertTestimonial',
    );
  }
  async getTestimonialByClient(galleryId, clientRef) {
    return this._row(
      await this.sb.from('gallery_testimonials').select('*')
        .eq('gallery_id', Number(galleryId)).eq('client_ref', clientRef).maybeSingle(),
      'getTestimonialByClient',
    );
  }
  async listTestimonials(galleryId) {
    return this._check(
      await this.sb.from('gallery_testimonials').select('*')
        .eq('gallery_id', Number(galleryId))
        .order('created_at', { ascending: false }).order('id', { ascending: false }),
      'listTestimonials',
    );
  }
  // Public landing page: most recent opinions across all galleries —
  // only what is already public (name, stars, text, gallery title).
  async listRecentTestimonials(limit = 6) {
    const rows = this._check(
      await this.sb.from('gallery_testimonials')
        .select('client_name, rating, text, created_at, galleries(title, bride_name, groom_name)')
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(limit),
      'listRecentTestimonials',
    );
    return rows
      .filter((x) => String(x.text || '').trim().length > 0)
      .map((x) => {
        const g = x.galleries || {};
        const b = String(g.bride_name || '').trim(), gr = String(g.groom_name || '').trim();
        return {
          name: x.client_name || null, rating: x.rating ?? null, text: x.text,
          gallery: (b && gr) ? b + ' & ' + gr : (b || gr || g.title || null),
          created_at: x.created_at,
        };
      });
  }
  async deleteTestimonial(id) {
    const res = await this.sb.from('gallery_testimonials').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deleteTestimonial: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
}
