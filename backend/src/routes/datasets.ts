import path from 'path';
import fs from 'fs';
import { Router } from 'express';
import { z } from 'zod';
import { nowUtc, withTransaction } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { all, exec, idOf, likeEscape, one, parseJson } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { discard, receiveUpload, Uploaded } from '../lib/upload';
import { addFile, datasetFormat, fileFor, getVersion, reserveVersion } from '../services/datasets';
import { jobView, waitForJob } from './jobs';

const Name = z.string().trim().min(1).max(191);
const CreateBody = z.object({ name: Name, description: z.string().max(20000).optional().nullable(), task: z.string().max(64).optional().nullable(), license: z.string().max(191).optional().nullable() });
const UpdateBody = z.object({ description: z.string().max(20000).nullable().optional(), task: z.string().max(64).nullable().optional(), license: z.string().max(191).nullable().optional(),
  status: z.enum(['active', 'archived']).optional() }).strict();
const Col = z.string().max(191).nullable().optional();

// DATA-006..DATA-013: the cleaning steps the worker implements.
const Step = z.discriminatedUnion('op', [
  z.object({ op: z.literal('normalize_unicode'), form: z.enum(['NFC', 'NFD', 'NFKC', 'NFKD']).default('NFKC'), columns: z.array(z.string()).optional() }),
  z.object({ op: z.literal('strip_whitespace'), columns: z.array(z.string()).optional() }),
  z.object({ op: z.literal('lowercase'), columns: z.array(z.string()).optional() }),
  z.object({ op: z.literal('drop_missing'), columns: z.array(z.string()).optional() }),
  z.object({ op: z.literal('drop_empty_text') }),
  z.object({ op: z.literal('drop_duplicates'), columns: z.array(z.string()).optional() }),
  z.object({ op: z.literal('detect_language'), target: z.string().max(191).default('language') }),
  z.object({ op: z.literal('filter_language'), languages: z.array(z.string()).min(1), language_column: z.string().optional() }),
  z.object({ op: z.literal('map_labels'), column: z.string(), mapping: z.record(z.string()) }),
  z.object({ op: z.literal('rename_columns'), mapping: z.record(z.string()) }),
  z.object({ op: z.literal('drop_columns'), columns: z.array(z.string()).min(1) }),
  z.object({ op: z.literal('sample'), n: z.number().int().min(1), seed: z.number().int().default(0) }),
  z.object({ op: z.literal('remove_html'), columns: z.array(z.string()).optional() }),
  z.object({ op: z.literal('mask_pii'), columns: z.array(z.string()).optional() }),
]);
const TransformBody = z.object({ steps: z.array(Step).min(1).max(50), text_column: Col, label_column: Col, language_column: Col, notes: z.string().max(2000).optional() });
const SplitBody = z.object({
  method: z.enum(['random', 'stratified', 'language_balanced', 'group', 'time']).default('stratified'),
  ratios: z.object({ train: z.number().min(0.05).max(0.98), validation: z.number().min(0).max(0.5), test: z.number().min(0.01).max(0.5) }).default({ train: 0.8, validation: 0.1, test: 0.1 }),
  seed: z.number().int().min(0).max(2 ** 31 - 1).default(42), group_column: z.string().max(191).optional(), time_column: z.string().max(191).optional(),
});
const MergeBody = z.object({ version_ids: z.array(z.number().int().positive()).min(2).max(20), drop_duplicates: z.boolean().default(true), add_source_column: z.boolean().default(true) });

function dsVersionView(v: any) {
  return {
    id: v.id, datasetId: v.dataset_id, versionNo: v.version_no, parentVersionId: v.parent_version_id, operation: v.operation, operationDetails: parseJson(v.operation_json, null),
    format: v.format, rowCount: v.row_count, sizeBytes: Number(v.size_bytes), sha256: v.sha256, textColumn: v.text_column, labelColumn: v.label_column,
    languageColumn: v.language_column, stats: parseJson(v.stats_json, null), status: v.status, createdBy: v.username ?? v.created_by, createdAt: v.created_at, notes: v.notes,
  };
}

export function datasetsRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const read = requirePermission('datasets.read');
  const manage = requirePermission('datasets.manage');

  async function dataset(id: number) {
    const d = await one<any>(db, 'SELECT * FROM datasets WHERE id = ?', [id]);
    if (!d) throw notFound('Dataset');
    return d;
  }

  r.get('/', read, ah(async (req, res) => {
    const where: string[] = [];
    const args: unknown[] = [];
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q) { where.push('(d.name LIKE ? OR d.description LIKE ?)'); args.push(`%${likeEscape(q)}%`, `%${likeEscape(q)}%`); }
    where.push(req.query.status === 'archived' ? "d.status = 'archived'" : "d.status = 'active'");
    if (typeof req.query.language === 'string' && req.query.language) {
      where.push('EXISTS (SELECT 1 FROM dataset_versions v JOIN dataset_languages dl ON dl.dataset_version_id = v.id WHERE v.dataset_id = d.id AND dl.language_code = ?)');
      args.push(req.query.language);
    }
    const rows = await all<any>(db,
      `SELECT d.*, u.username AS owner,
              (SELECT COUNT(*) FROM dataset_versions v WHERE v.dataset_id = d.id) AS version_count,
              (SELECT MAX(v.version_no) FROM dataset_versions v WHERE v.dataset_id = d.id) AS latest_version
         FROM datasets d LEFT JOIN users u ON u.id = d.owner_id WHERE ${where.join(' AND ')} ORDER BY d.updated_at DESC LIMIT 500`, args);
    res.json({ datasets: rows.map((d) => ({ id: d.id, name: d.name, description: d.description, task: d.task, license: d.license, status: d.status, owner: d.owner,
      versionCount: Number(d.version_count), latestVersion: d.latest_version, createdAt: d.created_at, updatedAt: d.updated_at })) });
  }));

  r.post('/', manage, ah(async (req, res) => {
    const b = CreateBody.parse(req.body);
    if (await one(db, 'SELECT id FROM datasets WHERE name = ?', [b.name])) throw conflict('A dataset with this name already exists');
    const now = nowUtc();
    const ins = await exec(db, "INSERT INTO datasets (name, description, task, license, status, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)",
      [b.name, b.description ?? null, b.task ?? null, b.license ?? null, req.user!.userId, now, now]);
    await audit(db, { userId: req.user!.userId, action: 'dataset.create', entityType: 'dataset', entityId: ins.insertId, details: { name: b.name }, ip: clientIp(req) });
    res.status(201).json({ id: ins.insertId });
  }));

  // All versions for pickers (training, evaluation, annotation); ?splits=true keeps only split versions.
  r.get('/versions', read, ah(async (req, res) => {
    const rows = await all<any>(db,
      `SELECT v.id, v.dataset_id, d.name AS dataset_name, v.version_no, v.operation, v.status, v.row_count, v.text_column, v.label_column, v.language_column, v.created_at,
              (SELECT COUNT(*) FROM dataset_files f WHERE f.dataset_version_id = v.id AND f.role IN ('train', 'validation', 'test')) AS split_files
         FROM dataset_versions v JOIN datasets d ON d.id = v.dataset_id WHERE d.status = 'active' ${req.query.status ? 'AND v.status = ?' : ''}
        ORDER BY v.id DESC LIMIT 1000`, req.query.status ? [String(req.query.status)] : []);
    const out = rows.map((v) => ({ ...v, has_splits: Number(v.split_files) === 3, split_files: undefined, label: `${v.dataset_name} v${v.version_no} (${v.operation})` }));
    res.json({ versions: req.query.splits === 'true' ? out.filter((v) => v.has_splits) : out });
  }));

  r.get('/versions/:vid', read, ah(async (req, res) => {
    const id = idOf(req.params.vid);
    const v = await one<any>(db, 'SELECT v.*, u.username FROM dataset_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.id = ?', [id]);
    if (!v) throw notFound('Dataset version');
    const [files, langs, labels, report, children, usedBy] = await Promise.all([
      all(db, 'SELECT id, role, rel_path, size_bytes, sha256, row_count FROM dataset_files WHERE dataset_version_id = ? ORDER BY id', [id]),
      all(db, 'SELECT language_code, row_count FROM dataset_languages WHERE dataset_version_id = ? ORDER BY row_count DESC', [id]),
      all(db, 'SELECT label, row_count FROM dataset_labels WHERE dataset_version_id = ? ORDER BY row_count DESC LIMIT 500', [id]),
      one<any>(db, 'SELECT id, job_id, report_json, created_at FROM dataset_quality_reports WHERE dataset_version_id = ? ORDER BY id DESC LIMIT 1', [id]),
      all(db, 'SELECT id, version_no, operation, status FROM dataset_versions WHERE parent_version_id = ?', [id]),
      all(db, 'SELECT id, mode, status, result_model_version_id FROM training_runs WHERE dataset_version_id = ? ORDER BY id DESC', [id]),
    ]);
    const ds = await dataset(v.dataset_id);
    res.json({ version: dsVersionView(v), dataset: { id: ds.id, name: ds.name }, files, languages: langs, labels,
      qualityReport: report ? { ...report, report: parseJson(report.report_json, null), report_json: undefined } : null, children, trainingRuns: usedBy });
  }));

  // Preview rows of any file of a version (DATA-021 preview, ANN-001 item view).
  r.get('/versions/:vid/rows', read, ah(async (req, res) => {
    const id = idOf(req.params.vid);
    const role = typeof req.query.role === 'string' ? req.query.role : 'main';
    const f = await fileFor(db, id, role);
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const limit = Math.min(Math.max(1, Number(req.query.limit) || 50), 500);
    const jobId = await s.jobs.enqueue('dataset.rows', { ...f, offset, limit }, { userId: req.user!.userId, priority: 20 });
    const j = await waitForJob(s, jobId, 60000);
    if (!j) return res.status(202).json({ jobId, status: 'running' });
    if (j.status !== 'succeeded') throw new HttpError(422, 'preview_failed', j.error || 'Could not read the file');
    res.json(parseJson(j.result_json, {}));
  }));

  r.get('/versions/:vid/download', read, ah(async (req, res) => {
    const id = idOf(req.params.vid);
    const role = typeof req.query.role === 'string' ? req.query.role : 'main';
    const f = await fileFor(db, id, role);
    const p = s.storage.abs(f.rel_path);
    if (!fs.existsSync(p)) throw new HttpError(410, 'file_missing', 'The dataset file is missing from storage');
    await audit(db, { userId: req.user!.userId, action: 'dataset.download', entityType: 'dataset_version', entityId: id, details: { role }, ip: clientIp(req) });
    res.download(p, path.basename(p));
  }));

  r.post('/versions/:vid/profile', manage, ah(async (req, res) => {
    const v = await getVersion(db, idOf(req.params.vid));
    const f = await fileFor(db, v.id, 'main');
    const jobId = await s.jobs.enqueue('dataset.profile', { version_id: v.id, ...f, text_column: v.text_column, label_column: v.label_column, language_column: v.language_column },
      { userId: req.user!.userId });
    res.status(202).json({ jobId });
  }));

  // DATA-014: every transform creates a new version; the parent stays untouched.
  r.post('/versions/:vid/transform', manage, ah(async (req, res) => {
    const parent = await getVersion(db, idOf(req.params.vid));
    const b = TransformBody.parse(req.body);
    const f = await fileFor(db, parent.id, 'main');
    const cols = { text: b.text_column !== undefined ? b.text_column : parent.text_column, label: b.label_column !== undefined ? b.label_column : parent.label_column,
      language: b.language_column !== undefined ? b.language_column : parent.language_column };
    const detect = b.steps.find((st) => st.op === 'detect_language') as { target: string } | undefined;
    if (detect && !cols.language) cols.language = detect.target;
    const nv = await withTransaction(db, (tx) => reserveVersion(tx, parent.dataset_id, parent.id, 'transform', { steps: b.steps, notes: b.notes }, cols, req.user!.userId));
    const jobId = await s.jobs.enqueue('dataset.transform', {
      version_id: nv.id, dataset_id: parent.dataset_id, next_version: nv.versionNo, ...f, steps: b.steps,
      text_column: cols.text, label_column: cols.label, language_column: cols.language,
    }, { userId: req.user!.userId });
    await audit(db, { userId: req.user!.userId, action: 'dataset.transform', entityType: 'dataset_version', entityId: nv.id, details: { parent: parent.id, steps: b.steps.map((x) => x.op) }, ip: clientIp(req) });
    res.status(202).json({ versionId: nv.id, versionNo: nv.versionNo, jobId });
  }));

  // DATA-018..DATA-020: reproducible splits with a leakage check.
  r.post('/versions/:vid/split', manage, ah(async (req, res) => {
    const parent = await getVersion(db, idOf(req.params.vid));
    const b = SplitBody.parse(req.body || {});
    const sum = b.ratios.train + b.ratios.validation + b.ratios.test;
    if (Math.abs(sum - 1) > 0.001) throw badRequest(`Split ratios must add up to 1 (got ${sum.toFixed(3)})`);
    if (!parent.text_column) throw badRequest('Set the text column on this version first (transform with text_column)');
    if (b.method === 'stratified' && !parent.label_column) throw badRequest('Stratified split needs a label column');
    if (b.method === 'group' && !b.group_column) throw badRequest('Group split needs group_column');
    if (b.method === 'time' && !b.time_column) throw badRequest('Time split needs time_column');
    const f = await fileFor(db, parent.id, 'main');
    const nv = await withTransaction(db, (tx) => reserveVersion(tx, parent.dataset_id, parent.id, 'split', b, { text: parent.text_column, label: parent.label_column, language: parent.language_column }, req.user!.userId));
    const jobId = await s.jobs.enqueue('dataset.split', {
      version_id: nv.id, parent_version_id: parent.id, dataset_id: parent.dataset_id, next_version: nv.versionNo, ...f, ...b,
      text_column: parent.text_column, label_column: parent.label_column, language_column: parent.language_column,
    }, { userId: req.user!.userId });
    res.status(202).json({ versionId: nv.id, versionNo: nv.versionNo, jobId });
  }));

  // ------------------------------------------------------------------ dataset-level
  r.get('/:id', read, ah(async (req, res) => {
    const d = await dataset(idOf(req.params.id));
    const versions = await all<any>(db, 'SELECT v.*, u.username FROM dataset_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.dataset_id = ? ORDER BY v.version_no DESC', [d.id]);
    res.json({ dataset: d, versions: versions.map((v) => ({ ...dsVersionView(v), stats: undefined })) });
  }));

  r.patch('/:id', manage, ah(async (req, res) => {
    const d = await dataset(idOf(req.params.id));
    const b = UpdateBody.parse(req.body);
    const sets = Object.keys(b).map((k) => `${k} = ?`);
    if (sets.length) await exec(db, `UPDATE datasets SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, [...Object.values(b), nowUtc(), d.id]);
    await audit(db, { userId: req.user!.userId, action: 'dataset.update', entityType: 'dataset', entityId: d.id, details: b, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  // DATA-001..DATA-005: import a file as a new raw version.
  r.post('/:id/import', manage, ah(async (req, res) => {
    const d = await dataset(idOf(req.params.id));
    const q = (k: string) => (typeof req.query[k] === 'string' && req.query[k] ? String(req.query[k]).slice(0, 191) : null);
    let up: Uploaded | null = null;
    try {
      up = await receiveUpload(req, s.storage, s.cfg.uploadMaxMb * 1048576);
      const format = datasetFormat(up.fileName);
      if (!format) throw badRequest(`Unsupported dataset file: ${up.fileName}. Supported: csv, tsv, json, jsonl, txt, xml, xlsx, docx, pdf, zip`);
      const u = up;
      const nv = await withTransaction(db, async (tx) => {
        const v = await reserveVersion(tx, d.id, null, 'import', { file_name: u.fileName }, { text: q('text_column'), label: q('label_column'), language: q('language_column') }, req.user!.userId, format);
        const stored = await s.storage.adopt(u.tmpPath, `datasets/raw/ds${d.id}`, `v${v.versionNo}-${u.fileName}`);
        await addFile(tx, v.id, 'raw', stored.relPath, stored.size, stored.sha256, null);
        await exec(tx, 'UPDATE dataset_versions SET sha256 = ?, size_bytes = ? WHERE id = ?', [stored.sha256, stored.size, v.id]);
        return { ...v, relPath: stored.relPath };
      });
      up = null;
      const jobId = format === 'zip' ? null : await s.jobs.enqueue('dataset.profile', {
        version_id: nv.id, rel_path: nv.relPath, format, text_column: q('text_column'), label_column: q('label_column'), language_column: q('language_column'),
      }, { userId: req.user!.userId });
      if (format === 'zip') await exec(db, "UPDATE dataset_versions SET status = 'ready' WHERE id = ?", [nv.id]);
      await audit(db, { userId: req.user!.userId, action: 'dataset.import', entityType: 'dataset_version', entityId: nv.id, details: { file: u.fileName, sha256: u.sha256 }, ip: clientIp(req) });
      res.status(201).json({ versionId: nv.id, versionNo: nv.versionNo, profileJobId: jobId });
    } finally {
      discard(up);
    }
  }));

  r.post('/:id/merge', manage, ah(async (req, res) => {
    const d = await dataset(idOf(req.params.id));
    const b = MergeBody.parse(req.body);
    const sources = [];
    let first: any = null;
    for (const vid of b.version_ids) {
      const v = await getVersion(db, vid);
      first = first || v;
      sources.push({ ...(await fileFor(db, vid, 'main')), label: `ds${v.dataset_id}-v${v.version_no}` });
    }
    const nv = await withTransaction(db, (tx) => reserveVersion(tx, d.id, first.id, 'merge', b, { text: first.text_column, label: first.label_column, language: first.language_column }, req.user!.userId));
    const jobId = await s.jobs.enqueue('dataset.merge', {
      version_id: nv.id, dataset_id: d.id, next_version: nv.versionNo, sources, drop_duplicates: b.drop_duplicates, add_source_column: b.add_source_column,
      text_column: first.text_column, label_column: first.label_column, language_column: first.language_column,
    }, { userId: req.user!.userId });
    res.status(202).json({ versionId: nv.id, versionNo: nv.versionNo, jobId });
  }));

  void jobView;
  return r;
}
