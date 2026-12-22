import { Router } from 'express';
import { z } from 'zod';
import { nowUtc, withTransaction } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors';
import { all, exec, idOf, json, one, parseJson } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { fileFor, getVersion, reserveVersion } from '../services/datasets';
import { waitForJob } from './jobs';

const CreateTask = z.object({
  name: z.string().trim().min(1).max(191),
  dataset_version_id: z.number().int().positive(),
  kind: z.enum(['classification', 'sentiment', 'intent', 'language_label', 'translation_quality']).default('classification'),
  text_column: z.string().min(1).max(191).optional(),
  labels: z.array(z.string().trim().min(1).max(191)).min(2).max(200),
  instructions: z.string().max(20000).optional(),
  annotators_per_item: z.number().int().min(1).max(5).default(1),
});
const Assign = z.object({ user_ids: z.array(z.number().int().positive()).min(1).max(100) });
const Label = z.object({ label: z.string().trim().min(1).max(191) });
const Review = z.object({ record_ids: z.array(z.number().int().positive()).min(1).max(1000), decision: z.enum(['accepted', 'rejected']) });
const Export = z.object({ require_review: z.boolean().default(false), label_column: z.string().max(191).default('label') });

/**
 * Agreement across items with two or more labels (ANN-007): raw percent
 * agreement plus Fleiss' kappa, which handles any number of raters per item.
 */
export function agreement(byItem: Map<number, string[]>, labels: string[]) {
  const items = Array.from(byItem.values()).filter((l) => l.length >= 2);
  if (!items.length) return { items: 0, percent: null as number | null, fleissKappa: null as number | null };
  let agreeSum = 0;
  const totals = new Map<string, number>();
  let ratings = 0;
  for (const ls of items) {
    const n = ls.length;
    const counts = new Map<string, number>();
    for (const l of ls) { counts.set(l, (counts.get(l) || 0) + 1); totals.set(l, (totals.get(l) || 0) + 1); }
    ratings += n;
    let pairs = 0;
    for (const c of counts.values()) pairs += c * (c - 1);
    agreeSum += pairs / (n * (n - 1));
  }
  const pBar = agreeSum / items.length;
  let pe = 0;
  for (const l of new Set([...labels, ...totals.keys()])) { const p = (totals.get(l) || 0) / ratings; pe += p * p; }
  const kappa = pe >= 1 ? 1 : (pBar - pe) / (1 - pe);
  return { items: items.length, percent: Math.round(pBar * 10000) / 100, fleissKappa: Math.round(kappa * 10000) / 10000 };
}

export function annotationRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const work = requirePermission('annotation.work');
  const review = requirePermission('annotation.review');

  async function task(id: number) {
    const t = await one<any>(db, 'SELECT * FROM annotation_tasks WHERE id = ?', [id]);
    if (!t) throw notFound('Annotation task');
    return { ...t, labels: parseJson<string[]>(t.labels_json, []) };
  }
  async function mustBeAssigned(taskId: number, req: any) {
    if (req.user.permissions.has('annotation.review')) return;
    const a = await one(db, 'SELECT 1 AS x FROM annotation_assignments WHERE task_id = ? AND user_id = ?', [taskId, req.user.userId]);
    if (!a) throw forbidden('You are not assigned to this task');
  }

  r.get('/tasks', work, ah(async (req, res) => {
    const reviewer = req.user!.permissions.has('annotation.review');
    const rows = await all<any>(db,
      `SELECT t.*, u.username AS creator,
              (SELECT COUNT(DISTINCT r.item_index) FROM annotation_records r WHERE r.task_id = t.id) AS labeled_items,
              (SELECT COUNT(*) FROM annotation_records r WHERE r.task_id = t.id AND r.annotator_id = ?) AS my_labels,
              (SELECT COUNT(*) FROM annotation_records r WHERE r.task_id = t.id AND r.status = 'submitted') AS pending_review
         FROM annotation_tasks t LEFT JOIN users u ON u.id = t.created_by
        ${reviewer ? '' : 'WHERE EXISTS (SELECT 1 FROM annotation_assignments a WHERE a.task_id = t.id AND a.user_id = ?)'}
        ORDER BY t.id DESC`, reviewer ? [req.user!.userId] : [req.user!.userId, req.user!.userId]);
    res.json({ tasks: rows.map((t) => ({ ...t, labels: parseJson(t.labels_json, []), labels_json: undefined, labeled_items: Number(t.labeled_items), my_labels: Number(t.my_labels), pending_review: Number(t.pending_review) })) });
  }));

  r.post('/tasks', review, ah(async (req, res) => {
    const b = CreateTask.parse(req.body);
    const v = await getVersion(db, b.dataset_version_id);
    if (v.status !== 'ready') throw conflict('The dataset version is not ready');
    const textColumn = b.text_column || v.text_column;
    if (!textColumn) throw badRequest('Choose the text column to annotate');
    if (!v.row_count) throw badRequest('The dataset version has no rows');
    if (v.row_count > 200000) throw badRequest('Annotation tasks are limited to 200,000 items; sample the dataset first');
    const ins = await exec(db,
      `INSERT INTO annotation_tasks (name, dataset_version_id, kind, text_column, labels_json, instructions, annotators_per_item, item_count, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      [b.name, v.id, b.kind, textColumn, json(Array.from(new Set(b.labels))), b.instructions || null, b.annotators_per_item, v.row_count, req.user!.userId, nowUtc()]);
    await audit(db, { userId: req.user!.userId, action: 'annotation.task_create', entityType: 'annotation_task', entityId: ins.insertId, details: { dataset_version_id: v.id }, ip: clientIp(req) });
    res.status(201).json({ id: ins.insertId });
  }));

  r.get('/tasks/:id', work, ah(async (req, res) => {
    const t = await task(idOf(req.params.id));
    await mustBeAssigned(t.id, req);
    const assignees = await all<any>(db,
      `SELECT u.id, u.username, u.display_name, a.assigned_at,
              (SELECT COUNT(*) FROM annotation_records r WHERE r.task_id = ? AND r.annotator_id = u.id) AS labels
         FROM annotation_assignments a JOIN users u ON u.id = a.user_id WHERE a.task_id = ? ORDER BY u.username`, [t.id, t.id]);
    const dist = await all<any>(db, 'SELECT label, status, COUNT(*) AS n FROM annotation_records WHERE task_id = ? GROUP BY label, status', [t.id]);
    const done = await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM (SELECT item_index FROM annotation_records WHERE task_id = ? GROUP BY item_index HAVING COUNT(*) >= ?) x', [t.id, t.annotators_per_item]);
    res.json({ task: { ...t, labels_json: undefined }, assignees: assignees.map((a) => ({ ...a, labels: Number(a.labels) })), distribution: dist.map((d) => ({ ...d, n: Number(d.n) })),
      completedItems: Number(done ? done.n : 0) });
  }));

  r.post('/tasks/:id/assign', review, ah(async (req, res) => {
    const t = await task(idOf(req.params.id));
    const b = Assign.parse(req.body);
    for (const uid of b.user_ids) {
      const u = await one(db, 'SELECT id FROM users WHERE id = ? AND is_active = 1', [uid]);
      if (!u) throw badRequest(`User ${uid} does not exist or is inactive`);
      await exec(db, 'INSERT IGNORE INTO annotation_assignments (task_id, user_id, assigned_at) VALUES (?, ?, ?)', [t.id, uid, nowUtc()]);
    }
    await audit(db, { userId: req.user!.userId, action: 'annotation.assign', entityType: 'annotation_task', entityId: t.id, details: b, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  r.delete('/tasks/:id/assign/:userId', review, ah(async (req, res) => {
    await exec(db, 'DELETE FROM annotation_assignments WHERE task_id = ? AND user_id = ?', [idOf(req.params.id), idOf(req.params.userId)]);
    res.json({ ok: true });
  }));

  // Items with the caller's own label (and, for reviewers, everyone's).
  r.get('/tasks/:id/items', work, ah(async (req, res) => {
    const t = await task(idOf(req.params.id));
    await mustBeAssigned(t.id, req);
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const limit = Math.min(Math.max(1, Number(req.query.limit) || 20), 200);
    const f = await fileFor(db, t.dataset_version_id, 'main');
    const jobId = await s.jobs.enqueue('dataset.rows', { ...f, offset, limit }, { userId: req.user!.userId, priority: 20 });
    const j = await waitForJob(s, jobId, 60000);
    if (!j || j.status !== 'succeeded') throw new HttpError(503, 'items_unavailable', (j && j.error) || 'Reading items timed out; try again');
    const page = parseJson<any>(j.result_json, {});
    const reviewer = req.user!.permissions.has('annotation.review') && req.query.all === 'true';
    const recs = await all<any>(db,
      `SELECT r.id, r.item_index, r.label, r.status, r.annotator_id, u.username FROM annotation_records r JOIN users u ON u.id = r.annotator_id
        WHERE r.task_id = ? AND r.item_index >= ? AND r.item_index < ? ${reviewer ? '' : 'AND r.annotator_id = ?'}`,
      reviewer ? [t.id, offset, offset + limit] : [t.id, offset, offset + limit, req.user!.userId]);
    const items = (page.rows || []).map((row: any, i: number) => {
      const index = offset + i;
      const mine = recs.filter((x) => x.item_index === index);
      return { index, text: row[t.text_column], row, labels: mine };
    });
    res.json({ total: page.total, offset, items, labelSet: t.labels, textColumn: t.text_column, instructions: t.instructions });
  }));

  r.put('/tasks/:id/items/:index', work, ah(async (req, res) => {
    const t = await task(idOf(req.params.id));
    await mustBeAssigned(t.id, req);
    if (t.status !== 'open') throw conflict(`Task is ${t.status}`);
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0 || index >= t.item_count) throw badRequest('Item index out of range');
    const b = Label.parse(req.body);
    if (!t.labels.includes(b.label)) throw badRequest(`Label must be one of: ${t.labels.join(', ')}`);
    const existing = await one<any>(db, 'SELECT id, status FROM annotation_records WHERE task_id = ? AND item_index = ? AND annotator_id = ?', [t.id, index, req.user!.userId]);
    if (existing && existing.status === 'accepted') throw conflict('This label was already accepted by a reviewer');
    await exec(db,
      `INSERT INTO annotation_records (task_id, item_index, annotator_id, label, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'submitted', ?, ?)
       ON DUPLICATE KEY UPDATE label = VALUES(label), status = 'submitted', reviewed_by = NULL, reviewed_at = NULL, updated_at = VALUES(updated_at)`,
      [t.id, index, req.user!.userId, b.label, nowUtc(), nowUtc()]);
    res.json({ ok: true });
  }));

  r.post('/tasks/:id/review', review, ah(async (req, res) => {
    const t = await task(idOf(req.params.id));
    const b = Review.parse(req.body);
    const upd = await exec(db, `UPDATE annotation_records SET status = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE task_id = ? AND id IN (?)`,
      [b.decision, req.user!.userId, nowUtc(), nowUtc(), t.id, b.record_ids]);
    await audit(db, { userId: req.user!.userId, action: `annotation.${b.decision === 'accepted' ? 'accept' : 'reject'}`, entityType: 'annotation_task', entityId: t.id, details: { count: upd.affectedRows }, ip: clientIp(req) });
    res.json({ updated: upd.affectedRows });
  }));

  r.get('/tasks/:id/agreement', review, ah(async (req, res) => {
    const t = await task(idOf(req.params.id));
    const recs = await all<any>(db, "SELECT item_index, annotator_id, label FROM annotation_records WHERE task_id = ? AND status <> 'rejected'", [t.id]);
    const byItem = new Map<number, string[]>();
    for (const x of recs) { const a = byItem.get(x.item_index) || []; a.push(x.label); byItem.set(x.item_index, a); }
    const disagreements = Array.from(byItem.entries()).filter(([, ls]) => new Set(ls).size > 1).slice(0, 200).map(([index, ls]) => ({ index, labels: ls }));
    res.json({ ...agreement(byItem, t.labels), disagreements });
  }));

  // ANN-008: majority vote of accepted (or not-rejected) labels into a new labeled dataset version.
  r.post('/tasks/:id/export', review, ah(async (req, res) => {
    const t = await task(idOf(req.params.id));
    const b = Export.parse(req.body || {});
    const recs = await all<any>(db, `SELECT item_index, label FROM annotation_records WHERE task_id = ? AND ${b.require_review ? "status = 'accepted'" : "status <> 'rejected'"}`, [t.id]);
    if (!recs.length) throw conflict('No usable labels to export');
    const votes = new Map<number, Map<string, number>>();
    for (const x of recs) {
      const m = votes.get(x.item_index) || new Map<string, number>();
      m.set(x.label, (m.get(x.label) || 0) + 1);
      votes.set(x.item_index, m);
    }
    const labels: Record<string, string> = {};
    let ties = 0;
    for (const [idx, m] of votes) {
      const sorted = Array.from(m.entries()).sort((a, c) => c[1] - a[1]);
      if (sorted.length > 1 && sorted[0][1] === sorted[1][1]) { ties++; continue; }
      labels[String(idx)] = sorted[0][0];
    }
    const v = await getVersion(db, t.dataset_version_id);
    const f = await fileFor(db, v.id, 'main');
    const nv = await withTransaction(db, (tx) => reserveVersion(tx, v.dataset_id, v.id, 'annotate', { annotation_task_id: t.id, items: Object.keys(labels).length, ties },
      { text: t.text_column, label: b.label_column, language: v.language_column }, req.user!.userId));
    const jobId = await s.jobs.enqueue('dataset.export_annotations', {
      version_id: nv.id, dataset_id: v.dataset_id, next_version: nv.versionNo, annotation_task_id: t.id, ...f, labels, label_column: b.label_column,
      text_column: t.text_column, language_column: v.language_column,
    }, { userId: req.user!.userId });
    await audit(db, { userId: req.user!.userId, action: 'annotation.export', entityType: 'annotation_task', entityId: t.id, details: { versionId: nv.id, items: Object.keys(labels).length, ties }, ip: clientIp(req) });
    res.status(202).json({ versionId: nv.id, jobId, labeledItems: Object.keys(labels).length, skippedTies: ties });
  }));

  r.post('/tasks/:id/close', review, ah(async (req, res) => {
    const t = await task(idOf(req.params.id));
    await exec(db, "UPDATE annotation_tasks SET status = 'closed' WHERE id = ? AND status = 'open'", [t.id]);
    res.json({ ok: true });
  }));

  return r;
}
