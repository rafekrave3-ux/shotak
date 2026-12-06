// Storage abstraction for Shotak (same two-driver pattern as Mirsal).
//   - "local": files under DATA_DIR/shotak/<key>
//   - "r2":    Cloudflare R2 (S3-compatible) objects under shotak/...
//     (same bucket as Mirsal — "mirsal" — keys are namespaced by prefix,
//     so the two apps never collide).
//
// Direct-to-R2 uploads: the client PUTs each file straight to storage,
// so gigabytes never proxy through the serverless function.
//   - R2: a real S3 presigned PUT URL (the signature is the auth).
//   - local driver (tests): a URL back to this app's PUT receiver,
//     authorized by a short-lived HMAC token over the key.
import crypto from 'node:crypto';

export function signUploadToken(key, exp, secret) {
  const sig = crypto.createHmac('sha256', secret).update(`${key}|${exp}`).digest('hex');
  return { exp, sig };
}
export function verifyUploadToken(key, exp, sig, secret) {
  if (!key || !exp || !sig || !secret) return false;
  if (Number(exp) * 1000 < Date.now()) return false;
  const want = crypto.createHmac('sha256', secret).update(`${key}|${exp}`).digest('hex');
  const a = Buffer.from(String(sig));
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Interface: putObject / getObject / headObject / deleteObject /
// deletePrefix / listKeys / listObjects / presignedUrl / presignedPutUrl. The server
// never assumes files live on its own disk, which is what makes the app
// work on free hosts whose filesystem is ephemeral (e.g. Vercel
// serverless). listKeys(prefix, limit) lists keys under a prefix
// (used to VERIFY a cloud delete really emptied it); listObjects(prefix)
// lists ALL objects under a prefix WITH sizes (used by the admin
// overview to measure real bucket usage).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif',
  tif: 'image/tiff', tiff: 'image/tiff', bmp: 'image/bmp', svg: 'image/svg+xml',
  raw: 'image/x-raw', cr2: 'image/x-canon-cr2', nef: 'image/x-nikon-nef',
  dng: 'image/x-adobe-dng', zip: 'application/zip',
};
export function mimeFromName(name) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

export function createStorage(env = process.env) {
  const driver = (env.STORAGE_DRIVER || 'local').toLowerCase();
  if (driver === 'r2') return new R2Storage(env);
  return new LocalStorage(env.DATA_DIR || path.join(process.cwd(), 'data'));
}

// Shared S3 client factory for R2 (used by R2Storage).
// Returns null when the R2 credentials are missing.
export function createR2Client(env = process.env) {
  if (!env.R2_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) return null;
  return new S3Client({
    region: 'auto',
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
  });
}

// ---------- local filesystem ----------
class LocalStorage {
  constructor(root) { this.root = path.join(root, 'shotak'); this.kind = 'local'; }
  _file(key) { return path.join(this.root, ...String(key).split('/')); }
  async putObject(key, buffer, contentType) {
    const file = this._file(key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, buffer);
  }
  async getObject(key) {
    const file = this._file(key);
    const stat = await fs.stat(file);
    const { createReadStream } = await import('node:fs');
    return { stream: createReadStream(file), size: stat.size, contentType: mimeFromName(key) };
  }
  async headObject(key) {
    try { const s = await fs.stat(this._file(key)); return { exists: true, size: s.size }; }
    catch { return { exists: false, size: 0 }; }
  }
  async deleteObject(key) {
    const mode = await this._failCloudDelete();
    if (mode === 'throw') throw new Error('test hook: cloud delete failed');
    if (mode === 'noop') return;
    await fs.rm(this._file(key), { force: true });
  }
  async deletePrefix(prefix) {
    const mode = await this._failCloudDelete();
    if (mode === 'throw') throw new Error('test hook: cloud delete failed');
    if (mode === 'noop') return;
    await fs.rm(this._file(prefix), { recursive: true, force: true });
  }
  // TEST HOOK (local driver only, tests only): while
  // <root>/.fail-cloud-delete exists, cloud deletes pretend to fail so
  // tests can verify the verified-delete paths. File content "throw"
  // makes them throw; anything else makes them silently do nothing
  // (files stay — the scary silent-orphan case). Never present in
  // production (R2 driver) or in a real DATA_DIR.
  async _failCloudDelete() {
    try {
      const m = await fs.readFile(path.join(this.root, '.fail-cloud-delete'), 'utf8');
      return m.includes('throw') ? 'throw' : 'noop';
    } catch { return null; }
  }
  // Keys under a prefix, capped at `limit` (for delete verification).
  async listKeys(prefix, limit = 100) {
    const out = [];
    const walk = async (dir) => {
      let entries;
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (out.length >= limit) return;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else out.push(path.relative(this.root, p).split(path.sep).join('/'));
      }
    };
    await walk(this._file(prefix));
    return out;
  }
  // ALL objects under a prefix (default: the whole bucket), WITH sizes:
  // [{key, size}]. Used by the admin overview to measure real bucket
  // usage (not estimates). Hidden files (e.g. the .fail-cloud-delete
  // test marker) are skipped — the R2 bucket has no such files.
  async listObjects(prefix = '') {
    const out = [];
    const walk = async (dir) => {
      let entries;
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else {
          try {
            const s = await fs.stat(p);
            out.push({ key: path.relative(this.root, p).split(path.sep).join('/'), size: s.size });
          } catch { /* vanished mid-walk */ }
        }
      }
    };
    await walk(this._file(prefix));
    return out;
  }
  async presignedUrl() { return null; } // local driver streams directly
  // Direct upload URL for the local driver: a PUT back to this app's
  // /api/upload-put receiver, authorized by the HMAC token (the
  // signature is the auth — no login header needed on the PUT).
  async presignedPutUrl(key, contentType, expiresInSec = 900, opts = {}) {
    if (!opts.baseUrl || !opts.secret) return null;
    const exp = Math.floor(Date.now() / 1000) + expiresInSec;
    const { sig } = signUploadToken(key, exp, opts.secret);
    return `${opts.baseUrl}/api/upload-put?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sig}`;
  }
}

// ---------- Cloudflare R2 (S3-compatible) ----------
class R2Storage {
  constructor(env) {
    this.kind = 'r2';
    this.bucket = env.R2_BUCKET;
    this.client = createR2Client(env);
    if (!this.client || !this.bucket) {
      throw new Error('R2 driver needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET');
    }
  }
  async putObject(key, buffer, contentType) {
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket, Key: key, Body: buffer, ContentType: contentType,
    }));
  }
  async getObject(key) {
    const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return { stream: r.Body, size: Number(r.ContentLength || 0), contentType: r.ContentType || mimeFromName(key) };
  }
  async headObject(key) {
    try {
      const r = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { exists: true, size: Number(r.ContentLength || 0) };
    } catch { return { exists: false, size: 0 }; }
  }
  async deleteObject(key) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  async deletePrefix(prefix) {
    let token;
    do {
      const list = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket, Prefix: prefix, ContinuationToken: token,
      }));
      if (list.Contents?.length) {
        await this.client.send(new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: list.Contents.map((o) => ({ Key: o.Key })) },
        }));
      }
      token = list.IsTruncated ? list.NextContinuationToken : undefined;
    } while (token);
  }
  // Keys under a prefix, capped at `limit` (for delete verification).
  async listKeys(prefix, limit = 100) {
    const r = await this.client.send(new ListObjectsV2Command({
      Bucket: this.bucket, Prefix: prefix, MaxKeys: limit,
    }));
    return (r.Contents || []).map((o) => o.Key);
  }
  // ALL objects under a prefix (default: the whole bucket), WITH sizes:
  // [{key, size}] — paginated until the listing is complete. Used by the
  // admin overview to measure real bucket usage (not estimates).
  async listObjects(prefix = '') {
    const out = [];
    let token;
    do {
      const r = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket, Prefix: prefix, ContinuationToken: token,
      }));
      for (const o of r.Contents || []) out.push({ key: o.Key, size: Number(o.Size || 0) });
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return out;
  }
  async presignedUrl(key, expiresInSec = 900, extra = {}) {
    return getSignedUrl(this.client, new GetObjectCommand({
      Bucket: this.bucket, Key: key, ...extra,
    }), { expiresIn: expiresInSec });
  }
  // Direct upload URL for R2: a real S3 presigned PUT. The client sends
  // the exact Content-Type it was signed with — R2 rejects mismatches.
  async presignedPutUrl(key, contentType, expiresInSec = 900) {
    return getSignedUrl(this.client, new PutObjectCommand({
      Bucket: this.bucket, Key: key, ContentType: contentType || 'application/octet-stream',
    }), { expiresIn: expiresInSec });
  }
}
