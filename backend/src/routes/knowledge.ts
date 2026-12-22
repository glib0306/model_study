import path from 'path';
import fs from 'fs';
import { Router } from 'express';
import { z } from 'zod';
import { nowUtc, withTransaction } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { all, exec, idOf, one } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { discard, receiveUpload, Uploaded } from '../lib/upload';
import { invalidateKnowledgeIndex, searchKnowledge } from '../services/knowledge';
import { ALL_PERMISSIONS } from '../auth/catalog';

const KNOWLEDGE_EXT = ['txt', 'md', 'tsv', 'html', 'htm', 'pdf', 'docx', 'csv', 'json', 'jsonl'];
const Source = z.object({
  name: z.string().trim().min(1).max(191),
  description: z.string().max(20000).optional(),
  category: z.string().max(96).optional(),
  required_permission: z.string().max(96).nullable().optional(),
});

export function knowledgeRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const manage = requirePermission('knowledge.manage');

  // KNOW-007, KNOW-010: everyone signed in can search; sources can demand a permission.
  r.get('/search', ah(async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw badRequest('Give a query: ?q=...');
    if (q.length > 2000) throw badRequest('Query is too long');
    const result = await searchKnowledge(db, q, req.user!.permissions, {
      limit: Math.min(Number(req.query.limit) || 10, 50),
      language: typeof req.query.language === 'string' && req.query.language ? req.query.language : undefined,
      sourceId: req.query.source_id ? idOf(req.query.source_id) : undefined,
    });
    res.json({ query: q, ...result, method: 'bm25-lexical' });
  }));

  r.get('/sources', ah(async (req, res) => {
    const rows = await all<any>(db,
      `SELECT s.*, u.username,
              (SELECT COUNT(*) FROM knowledge_documents d WHERE d.source_id = s.id AND d.status <> 'deleted') AS documents
         FROM knowledge_sources s LEFT JOIN users u ON u.id = s.created_by ORDER BY s.name`);
    res.json({ sources: rows.filter((x) => !x.required_permission || req.user!.permissions.has(x.required_permission)).map((x) => ({ ...x, documents: Number(x.documents) })) });
  }));

  r.post('/sources', manage, ah(async (req, res) => {
    const b = Source.parse(req.body);
    if (b.required_permission && !(ALL_PERMISSIONS as string[]).includes(b.required_permission)) throw badRequest('Unknown permission');
    if (await one(db, 'SELECT id FROM knowledge_sources WHERE name = ?', [b.name])) throw conflict('A source with this name exists');
    const ins = await exec(db, 'INSERT INTO knowledge_sources (name, description, category, required_permission, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [b.name, b.description || null, b.category || null, b.required_permission || null, req.user!.userId, nowUtc()]);
    await audit(db, { userId: req.user!.userId, action: 'knowledge.source_create', entityType: 'knowledge_source', entityId: ins.insertId, details: b, ip: clientIp(req) });
    res.status(201).json({ id: ins.insertId });
  }));

  r.patch('/sources/:id', manage, ah(async (req, res) => {
    const id = idOf(req.params.id);
    const b = Source.partial().strict().parse(req.body);
    if (b.required_permission && !(ALL_PERMISSIONS as string[]).includes(b.required_permission)) throw badRequest('Unknown permission');
    const sets = Object.keys(b).map((k) => `${k} = ?`);
    if (sets.length) await exec(db, `UPDATE knowledge_sources SET ${sets.join(', ')} WHERE id = ?`, [...Object.values(b), id]);
    invalidateKnowledgeIndex();
    res.json({ ok: true });
  }));

  r.get('/sources/:id/documents', ah(async (req, res) => {
    const src = await one<any>(db, 'SELECT * FROM knowledge_sources WHERE id = ?', [idOf(req.params.id)]);
    if (!src) throw notFound('Knowledge source');
    if (src.required_permission && !req.user!.permissions.has(src.required_permission)) throw notFound('Knowledge source');
    const docs = await all<any>(db,
      `SELECT d.*, u.username, a.username AS approved_by_name, (SELECT COUNT(*) FROM knowledge_chunks c WHERE c.document_id = d.id) AS chunks
         FROM knowledge_documents d LEFT JOIN users u ON u.id = d.created_by LEFT JOIN users a ON a.id = d.approved_by
        WHERE d.source_id = ? AND d.status <> 'deleted' ORDER BY d.title, d.version_no DESC`, [src.id]);
    res.json({ source: src, documents: docs.map((d) => ({ ...d, chunks: Number(d.chunks) })) });
  }));

  // KNOW-001..KNOW-004: upload a document version; it is chunked by a worker and waits for approval.
  r.post('/sources/:id/documents', manage, ah(async (req, res) => {
    const src = await one<any>(db, 'SELECT * FROM knowledge_sources WHERE id = ?', [idOf(req.params.id)]);
    if (!src) throw notFound('Knowledge source');
    let up: Uploaded | null = null;
    try {
      up = await receiveUpload(req, s.storage, Math.min(s.cfg.uploadMaxMb, 512) * 1048576);
      const ext = (up.fileName.toLowerCase().split('.').pop() || '');
      if (!KNOWLEDGE_EXT.includes(ext)) throw badRequest(`Unsupported document type .${ext}. Supported: ${KNOWLEDGE_EXT.join(', ')}`);
      const title = (typeof req.query.title === 'string' && req.query.title.trim() ? req.query.title.trim() : up.fileName).slice(0, 191);
      const language = typeof req.query.language === 'string' && req.query.language ? req.query.language.slice(0, 16) : null;
      const u = up;
      const doc = await withTransaction(db, async (tx) => {
        const max = await one<{ n: number | null }>(tx, 'SELECT MAX(version_no) AS n FROM knowledge_documents WHERE source_id = ? AND title = ? FOR UPDATE', [src.id, title]);
        const versionNo = Number(max && max.n ? max.n : 0) + 1;
        const stored = await s.storage.adopt(u.tmpPath, `knowledge/s${src.id}`, `v${versionNo}-${u.fileName}`);
        const ins = await exec(tx,
          `INSERT INTO knowledge_documents (source_id, title, version_no, language_code, rel_path, sha256, size_bytes, status, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?)`,
          [src.id, title, versionNo, language, stored.relPath, stored.sha256, stored.size, req.user!.userId, nowUtc()]);
        return { id: ins.insertId, versionNo, relPath: stored.relPath };
      });
      up = null;
      const jobId = await s.jobs.enqueue('knowledge.ingest', { document_id: doc.id, rel_path: doc.relPath }, { userId: req.user!.userId });
      await audit(db, { userId: req.user!.userId, action: 'knowledge.upload', entityType: 'knowledge_document', entityId: doc.id, details: { title, version: doc.versionNo, sha256: u.sha256 }, ip: clientIp(req) });
      res.status(201).json({ documentId: doc.id, versionNo: doc.versionNo, jobId });
    } finally {
      discard(up);
    }
  }));

  r.get('/documents/:id', ah(async (req, res) => {
    const d = await one<any>(db, 'SELECT d.*, s.required_permission, s.name AS source FROM knowledge_documents d JOIN knowledge_sources s ON s.id = d.source_id WHERE d.id = ?', [idOf(req.params.id)]);
    if (!d || (d.required_permission && !req.user!.permissions.has(d.required_permission))) throw notFound('Document');
    const chunks = await all(db, 'SELECT chunk_index, language_code, text FROM knowledge_chunks WHERE document_id = ? ORDER BY chunk_index LIMIT 500', [d.id]);
    res.json({ document: d, chunks });
  }));

  r.get('/documents/:id/download', ah(async (req, res) => {
    const d = await one<any>(db, 'SELECT d.*, s.required_permission FROM knowledge_documents d JOIN knowledge_sources s ON s.id = d.source_id WHERE d.id = ?', [idOf(req.params.id)]);
    if (!d || (d.required_permission && !req.user!.permissions.has(d.required_permission))) throw notFound('Document');
    const p = s.storage.abs(d.rel_path);
    if (!fs.existsSync(p)) throw new HttpError(410, 'file_missing', 'The document file is missing from storage');
    res.download(p, path.basename(p));
  }));

  // KNOW-005: only approved documents are searchable.
  for (const [action, status] of [['approve', 'approved'], ['reject', 'rejected']] as const) {
    r.post(`/documents/:id/${action}`, manage, ah(async (req, res) => {
      const id = idOf(req.params.id);
      const d = await one<any>(db, 'SELECT status FROM knowledge_documents WHERE id = ?', [id]);
      if (!d) throw notFound('Document');
      if (d.status === 'processing') throw conflict('The document is still being processed');
      if (d.status === 'failed' && status === 'approved') throw conflict('Processing failed; upload the document again');
      await exec(db, 'UPDATE knowledge_documents SET status = ?, approved_by = ?, approved_at = ? WHERE id = ?', [status, req.user!.userId, nowUtc(), id]);
      invalidateKnowledgeIndex();
      await audit(db, { userId: req.user!.userId, action: `knowledge.${action}`, entityType: 'knowledge_document', entityId: id, ip: clientIp(req) });
      res.json({ ok: true });
    }));
  }

  r.delete('/documents/:id', manage, ah(async (req, res) => {
    const id = idOf(req.params.id);
    await exec(db, "UPDATE knowledge_documents SET status = 'deleted' WHERE id = ?", [id]);
    await exec(db, 'DELETE FROM knowledge_chunks WHERE document_id = ?', [id]);
    invalidateKnowledgeIndex();
    await audit(db, { userId: req.user!.userId, action: 'knowledge.delete', entityType: 'knowledge_document', entityId: id, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  return r;
}
