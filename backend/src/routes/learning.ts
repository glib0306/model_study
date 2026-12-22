import { Router } from 'express';
import { z } from 'zod';
import { nowUtc, withTransaction } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, notFound } from '../lib/errors';
import { all, exec, idOf, one, parseJson } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { detectLanguage } from '../lib/lang';
import { cycleEvent, startCycle } from '../services/learning';
import { setLifecycle } from '../services/models';
import { getSetting } from '../services/settings';

const Feedback = z.object({
  model_version_id: z.number().int().positive().optional(),
  deployment_id: z.number().int().positive().optional(),
  input_text: z.string().min(1).max(20000),
  predicted_label: z.string().max(191).optional(),
  correct_label: z.string().trim().max(191).optional(),
  language_code: z.string().max(16).optional(),
  comment: z.string().max(5000).optional(),
});
const ReviewFeedback = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(5000),
  decision: z.enum(['accepted', 'rejected']),
  correct_label: z.string().trim().min(1).max(191).optional(),
});
const StartCycle = z.object({
  name: z.string().trim().min(1).max(191),
  baseline_version_id: z.number().int().positive(),
  base_dataset_version_id: z.number().int().positive(),
  mode: z.enum(['fine_tune', 'retrain_full']).default('fine_tune'),
  epochs: z.number().int().min(1).max(200).default(5),
});
const Decide = z.object({ comment: z.string().trim().max(5000).optional(), override_regression: z.boolean().default(false) });

export function learningRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const reviewPerm = requirePermission('learning.review');
  const approvePerm = requirePermission('learning.approve');

  // ------------------------------------------------------------------ feedback (LEARN-001..LEARN-006)
  r.get('/feedback', reviewPerm, ah(async (req, res) => {
    const where: string[] = [];
    const args: unknown[] = [];
    if (typeof req.query.status === 'string' && req.query.status) { where.push('f.status = ?'); args.push(req.query.status); }
    if (req.query.model_version_id) { where.push('f.model_version_id = ?'); args.push(idOf(req.query.model_version_id)); }
    if (typeof req.query.language === 'string' && req.query.language) { where.push('f.language_code = ?'); args.push(req.query.language); }
    if (req.query.unused === 'true') where.push('f.learning_cycle_id IS NULL');
    const rows = await all<any>(db,
      `SELECT f.*, su.username AS submitted_by_name, ru.username AS reviewed_by_name FROM learning_feedback f
         LEFT JOIN users su ON su.id = f.submitted_by LEFT JOIN users ru ON ru.id = f.reviewed_by
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY f.id DESC LIMIT 1000`, args);
    const counts = await all<any>(db, 'SELECT status, COUNT(*) AS n FROM learning_feedback GROUP BY status');
    res.json({ feedback: rows, counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) });
  }));

  // Any signed-in user may report a wrong prediction; it only takes effect after review.
  r.post('/feedback', ah(async (req, res) => {
    const b = Feedback.parse(req.body);
    let versionId = b.model_version_id || null;
    if (b.deployment_id) {
      const d = await one<any>(db, 'SELECT model_version_id FROM deployments WHERE id = ?', [b.deployment_id]);
      if (!d) throw notFound('Deployment');
      versionId = versionId || d.model_version_id;
    }
    if (versionId && !(await one(db, 'SELECT id FROM model_versions WHERE id = ?', [versionId]))) throw notFound('Model version');
    const lang = b.language_code || detectLanguage(b.input_text).language;
    const ins = await exec(db,
      `INSERT INTO learning_feedback (model_version_id, deployment_id, input_text, predicted_label, correct_label, language_code, comment, status, submitted_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [versionId, b.deployment_id || null, b.input_text, b.predicted_label || null, b.correct_label || null, lang, b.comment || null, req.user!.userId, nowUtc()]);
    res.status(201).json({ id: ins.insertId, language: lang });
  }));

  r.post('/feedback/review', reviewPerm, ah(async (req, res) => {
    const b = ReviewFeedback.parse(req.body);
    if (b.decision === 'accepted' && !b.correct_label) {
      const missing = await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM learning_feedback WHERE id IN (?) AND correct_label IS NULL', [b.ids]);
      if (missing && Number(missing.n)) throw badRequest(`${missing.n} selected item(s) have no correct label. Give correct_label to accept them.`);
    }
    const upd = await exec(db,
      `UPDATE learning_feedback SET status = ?, correct_label = COALESCE(?, correct_label), reviewed_by = ?, reviewed_at = ?
        WHERE id IN (?) AND learning_cycle_id IS NULL`,
      [b.decision, b.correct_label || null, req.user!.userId, nowUtc(), b.ids]);
    await audit(db, { userId: req.user!.userId, action: `learning.feedback_${b.decision}`, entityType: 'learning_feedback', details: { ids: b.ids.slice(0, 100), count: upd.affectedRows }, ip: clientIp(req) });
    res.json({ updated: upd.affectedRows });
  }));

  // ------------------------------------------------------------------ cycles (LEARN-007..LEARN-016)
  r.get('/cycles', reviewPerm, ah(async (_req, res) => {
    const rows = await all<any>(db, 'SELECT c.*, u.username FROM learning_cycles c LEFT JOIN users u ON u.id = c.created_by ORDER BY c.id DESC LIMIT 200');
    res.json({ cycles: rows.map((c) => ({ ...c, summary: parseJson(c.summary_json, null), summary_json: undefined })) });
  }));

  r.post('/cycles', reviewPerm, ah(async (req, res) => {
    const b = StartCycle.parse(req.body);
    const min = await getSetting<number>(db, 'learning.minFeedbackForCycle', 10);
    const n = await one<{ n: number }>(db,
      "SELECT COUNT(*) AS n FROM learning_feedback WHERE status = 'accepted' AND learning_cycle_id IS NULL AND correct_label IS NOT NULL AND (model_version_id = ? OR model_version_id IS NULL)", [b.baseline_version_id]);
    if (Number(n ? n.n : 0) < min) throw conflict(`At least ${min} accepted feedback items are needed (have ${n ? n.n : 0}). The minimum is a system setting.`);
    const busy = await one(db, "SELECT id FROM learning_cycles WHERE baseline_version_id = ? AND status IN ('building_dataset', 'training', 'evaluating')", [b.baseline_version_id]);
    if (busy) throw conflict('A learning cycle for this model version is already running');
    const id = await startCycle(s, { name: b.name, baselineVersionId: b.baseline_version_id, baseDatasetVersionId: b.base_dataset_version_id, mode: b.mode, epochs: b.epochs }, req.user!.userId);
    await audit(db, { userId: req.user!.userId, action: 'learning.cycle_start', entityType: 'learning_cycle', entityId: id, details: b, ip: clientIp(req) });
    res.status(202).json({ id });
  }));

  r.get('/cycles/:id', reviewPerm, ah(async (req, res) => {
    const c = await one<any>(db, 'SELECT c.*, u.username FROM learning_cycles c LEFT JOIN users u ON u.id = c.created_by WHERE c.id = ?', [idOf(req.params.id)]);
    if (!c) throw notFound('Learning cycle');
    const [events, feedback, metrics] = await Promise.all([
      all(db, 'SELECT e.event, e.comment, e.created_at, u.username FROM learning_cycle_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.cycle_id = ? ORDER BY e.id', [c.id]),
      all(db, 'SELECT id, input_text, predicted_label, correct_label, language_code FROM learning_feedback WHERE learning_cycle_id = ? ORDER BY id LIMIT 500', [c.id]),
      c.candidate_evaluation_id ? all(db, 'SELECT language_code, name, value FROM evaluation_metrics WHERE evaluation_id = ?', [c.candidate_evaluation_id]) : Promise.resolve([]),
    ]);
    const ev = c.candidate_evaluation_id ? await one<any>(db, 'SELECT results_json, regression_json FROM evaluations WHERE id = ?', [c.candidate_evaluation_id]) : null;
    res.json({ cycle: { ...c, summary: parseJson(c.summary_json, null), summary_json: undefined }, events, feedback, candidateMetrics: metrics,
      evaluation: ev ? { results: parseJson(ev.results_json, null), regression: parseJson(ev.regression_json, null) } : null });
  }));

  // LEARN-014, LEARN-015: a human decides; a regression needs an explicit override with a reason.
  r.post('/cycles/:id/approve', approvePerm, ah(async (req, res) => {
    const b = Decide.parse(req.body || {});
    const c = await one<any>(db, 'SELECT * FROM learning_cycles WHERE id = ?', [idOf(req.params.id)]);
    if (!c) throw notFound('Learning cycle');
    if (c.status !== 'awaiting_approval') throw conflict(`Cycle is ${c.status}`);
    const summary = parseJson<any>(c.summary_json, {});
    const passed = summary.comparison ? summary.comparison.passed : false;
    if (!passed && !(b.override_regression && b.comment && b.comment.length >= 10)) {
      throw conflict('The candidate regressed against the baseline. To approve anyway set override_regression and explain why in comment (10+ characters).');
    }
    await withTransaction(db, async (tx) => {
      await exec(tx, 'INSERT INTO model_approvals (model_version_id, decision, comment, decided_by, decided_at) VALUES (?, ?, ?, ?, ?)',
        [c.candidate_version_id, 'approved', `learning cycle #${c.id}${b.comment ? `: ${b.comment}` : ''}`, req.user!.userId, nowUtc()]);
      await setLifecycle(tx, c.candidate_version_id, 'APPROVED', req.user!.userId, `learning cycle #${c.id} approved`);
      await exec(tx, "UPDATE learning_cycles SET status = 'approved', updated_at = ? WHERE id = ?", [nowUtc(), c.id]);
      await exec(tx, "UPDATE learning_feedback SET status = 'learned' WHERE learning_cycle_id = ?", [c.id]);
    });
    await cycleEvent(s, c.id, passed ? 'approved' : 'approved_with_override', b.comment || null, req.user!.userId);
    await audit(db, { userId: req.user!.userId, action: 'learning.cycle_approve', entityType: 'learning_cycle', entityId: c.id, details: { override: !passed, comment: b.comment }, ip: clientIp(req) });
    res.json({ ok: true, candidateVersionId: c.candidate_version_id, note: 'The candidate is APPROVED. Deploy it from Deployments; the baseline stays available for rollback.' });
  }));

  r.post('/cycles/:id/reject', approvePerm, ah(async (req, res) => {
    const b = Decide.parse(req.body || {});
    if (!b.comment) throw badRequest('Give a reason when rejecting');
    const c = await one<any>(db, 'SELECT * FROM learning_cycles WHERE id = ?', [idOf(req.params.id)]);
    if (!c) throw notFound('Learning cycle');
    if (!['awaiting_approval', 'failed'].includes(c.status)) throw conflict(`Cycle is ${c.status}`);
    await exec(db, "UPDATE learning_cycles SET status = 'rejected', updated_at = ? WHERE id = ?", [nowUtc(), c.id]);
    if (c.candidate_version_id) {
      await exec(db, 'INSERT INTO model_approvals (model_version_id, decision, comment, decided_by, decided_at) VALUES (?, ?, ?, ?, ?)',
        [c.candidate_version_id, 'rejected', `learning cycle #${c.id}: ${b.comment}`, req.user!.userId, nowUtc()]);
    }
    // Feedback goes back to the pool so it can be used again after fixes.
    await exec(db, 'UPDATE learning_feedback SET learning_cycle_id = NULL WHERE learning_cycle_id = ?', [c.id]);
    await cycleEvent(s, c.id, 'rejected', b.comment, req.user!.userId);
    await audit(db, { userId: req.user!.userId, action: 'learning.cycle_reject', entityType: 'learning_cycle', entityId: c.id, details: { comment: b.comment }, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  return r;
}
