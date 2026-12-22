import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/** Directory layout from SRS section 59. */
export const STORAGE_DIRS = [
  'models/imported', 'models/original', 'models/trainable', 'models/onnx', 'models/optimized', 'models/production',
  'datasets/raw', 'datasets/processed', 'datasets/labeled', 'datasets/training', 'datasets/validation', 'datasets/testing',
  'tokenizers', 'languages', 'knowledge', 'experiments', 'checkpoints', 'evaluation', 'logs/jobs', 'packages', 'backups', 'temporary',
];

export class Storage {
  constructor(public readonly root: string) {}

  ensureLayout(): void {
    for (const d of STORAGE_DIRS) fs.mkdirSync(path.join(this.root, d), { recursive: true });
  }

  /** Absolute path for a storage-relative path. Refuses anything that escapes the root. */
  abs(rel: string): string {
    const p = path.resolve(this.root, rel);
    const rootWithSep = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
    if (p !== this.root && !p.startsWith(rootWithSep)) throw new Error(`Path escapes storage root: ${rel}`);
    return p;
  }

  rel(absPath: string): string {
    return path.relative(this.root, absPath).split(path.sep).join('/');
  }

  /**
   * Move a finished file into storage under relDir and mark it read-only, so
   * later optimisation or retraining can never overwrite it (section 59, ONNX-019).
   */
  async adopt(tmpPath: string, relDir: string, fileName: string, readOnly = true): Promise<{ relPath: string; size: number; sha256: string }> {
    const safeName = sanitizeFileName(fileName);
    const dir = this.abs(relDir);
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, safeName);
    if (fs.existsSync(dest)) throw new Error(`Refusing to overwrite existing artifact ${this.rel(dest)}`);
    const sha256 = await sha256File(tmpPath);
    try {
      fs.renameSync(tmpPath, dest);
    } catch {
      fs.copyFileSync(tmpPath, dest);
      fs.unlinkSync(tmpPath);
    }
    if (readOnly) fs.chmodSync(dest, 0o444);
    return { relPath: this.rel(dest), size: fs.statSync(dest).size, sha256 };
  }

  tempDir(prefix: string): string {
    const d = path.join(this.abs('temporary'), `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    fs.mkdirSync(d, { recursive: true });
    return d;
  }
}

export function sanitizeFileName(name: string): string {
  const base = path.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '_');
  return base.slice(0, 180) || 'file';
}

export function sha256File(p: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('error', reject).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex')));
  });
}

export function dirSizeBytes(p: string): number {
  if (!fs.existsSync(p)) return 0;
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((n, f) => n + dirSizeBytes(path.join(p, f)), 0);
}
