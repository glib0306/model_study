import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Request } from 'express';
import { HttpError, badRequest } from './errors';
import { Storage, sanitizeFileName } from './storage';

export interface Uploaded {
  tmpPath: string;
  fileName: string;
  size: number;
  sha256: string;
  head: Buffer;
}

/**
 * Stream a raw upload (Content-Type: application/octet-stream) to storage/temporary.
 * The client sends the file name in X-File-Name (URI-encoded) and must send
 * X-MARS-Upload: 1; browsers cannot add that header cross-site without a CORS
 * preflight, which MARS never grants, so uploads cannot be forged by other sites.
 */
export function receiveUpload(req: Request, storage: Storage, maxBytes: number): Promise<Uploaded> {
  return new Promise((resolve, reject) => {
    if (req.get('x-mars-upload') !== '1') return reject(new HttpError(400, 'upload_header_missing', 'Uploads must send X-MARS-Upload: 1'));
    const rawName = req.get('x-file-name');
    if (!rawName) return reject(badRequest('X-File-Name header is required'));
    let fileName: string;
    try { fileName = sanitizeFileName(decodeURIComponent(rawName)); } catch { return reject(badRequest('X-File-Name is not valid URI encoding')); }
    const declared = Number(req.get('content-length') || '0');
    if (declared > maxBytes) return reject(new HttpError(413, 'too_large', `File exceeds the ${Math.round(maxBytes / 1048576)} MB upload limit`));

    const tmpPath = path.join(storage.abs('temporary'), `upload-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`);
    const out = fs.createWriteStream(tmpPath);
    const hash = crypto.createHash('sha256');
    let size = 0;
    let head = Buffer.alloc(0);
    let failed = false;
    const fail = (e: Error) => {
      if (failed) return;
      failed = true;
      out.destroy();
      fs.unlink(tmpPath, () => undefined);
      reject(e);
    };
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) { req.unpipe(out); req.resume(); return fail(new HttpError(413, 'too_large', 'Upload limit exceeded')); }
      if (head.length < 64) head = Buffer.concat([head, chunk.slice(0, 64 - head.length)]);
      hash.update(chunk);
    });
    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      if (failed) return;
      if (size === 0) { fs.unlink(tmpPath, () => undefined); return reject(badRequest('Empty upload')); }
      resolve({ tmpPath, fileName, size, sha256: hash.digest('hex'), head });
    });
    req.pipe(out);
  });
}

export function discard(u: Uploaded | null): void {
  if (u && fs.existsSync(u.tmpPath)) fs.unlinkSync(u.tmpPath);
}
