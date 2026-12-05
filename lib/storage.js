// Storage abstraction for Shotak (same two-driver pattern as Mirsal).
//   - "local": files under DATA_DIR/shotak/<key>
//   - "r2":    Cloudflare R2 (S3-compatible) objects under shotak/...
//     (same bucket as Mirsal — "mirsal" — keys are namespaced by prefix,
//     so the two apps never collide).
//
// Interface: putObject / getObject / headObject / deleteObject /
// deletePrefix / presignedUrl. The server never assumes files live on
// its own disk, which is what makes the app work on free hosts whose
// filesystem is ephemeral (e.g. Vercel serverless).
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
    await fs.rm(this._file(key), { force: true });
  }
  async deletePrefix(prefix) {
    await fs.rm(this._file(prefix), { recursive: true, force: true });
  }
  async presignedUrl() { return null; } // local driver streams directly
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
  async presignedUrl(key, expiresInSec = 900, extra = {}) {
    return getSignedUrl(this.client, new GetObjectCommand({
      Bucket: this.bucket, Key: key, ...extra,
    }), { expiresIn: expiresInSec });
  }
}
