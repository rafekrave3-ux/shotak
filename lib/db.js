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
//   photographers, galleries, gallery_files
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
const TABLES = ['photographers', 'galleries', 'gallery_files'];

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

  // ---- photographers ----
  async createPhotographer(data) {
    const rows = await this._load('photographers');
    const row = { id: await this._nextId('photographers'), logo_key: null, created_at: this._now(), ...data };
    rows.push(row);
    await this._save('photographers');
    return { ...row };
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
      const row = { id: await this._nextId('galleries'), code, created_at: this._now(), ...data };
      rows.push(row);
      await this._save('galleries');
      return { ...row };
    }
    throw new Error('could not allocate a unique gallery code');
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
  async deleteGallery(id) {
    // _load returns the cached array by reference — removals must mutate
    // that same array in place or _save writes the stale rows back.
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
    return true;
  }

  // ---- gallery files ----
  async addGalleryFiles(galleryId, files) {
    const rows = await this._load('gallery_files');
    const out = [];
    for (const f of files) {
      const row = { id: await this._nextId('gallery_files'), gallery_id: Number(galleryId), created_at: this._now(), ...f };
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
    rows.splice(i, 1);
    await this._save('gallery_files');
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

  // ---- photographers ----
  async createPhotographer(data) {
    return this._row(await this.sb.from('photographers').insert(data).select().single(), 'createPhotographer');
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
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = genGalleryCode();
      const res = await this.sb.from('galleries').insert({ ...data, code }).select().single();
      if (!res.error) return res.data;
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
  async deleteGallery(id) {
    const res = await this.sb.from('galleries').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deleteGallery: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }

  // ---- gallery files ----
  async addGalleryFiles(galleryId, files) {
    const rows = files.map((f) => ({ gallery_id: Number(galleryId), ...f }));
    return this._check(await this.sb.from('gallery_files').insert(rows).select(), 'addGalleryFiles');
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
}
