import fs from 'fs';
import { nowUtc } from '../db/pool';
import { Services } from './context';
import { all, exec, json, one, parseJson } from '../lib/sql';
import { notify } from '../lib/notify';
import { badRequest, conflict } from '../lib/errors';
import { fileFor, getVersion, hasSplits, reserveVersion } from './datasets';
import { versionRef, workerModel } from './models';

/**
 * Self-learning cycles (section 26). The workflow is fixed and every weight
 * change goes through human approval:
 *   accepted feedback -> learning dataset version -> training experiment ->
 *   evaluation against the baseline (overall and per language) -> awaiting_approval ->
 *   approved (candidate becomes APPROVED and deployable) or rejected.
 */
export async function cycleEvent(s: Services, cycleId: number, event: string, comment: string | null, userId: number | null): Promise<void> {
  await exec(s.db, 'INSERT INTO learning_cycle_events (cycle_id, event, comment, user_id, created_at) VALUES (?, ?, ?, ?, ?)', [cycleId, event, comment, userId, nowUtc()]);
}

async function setStatus(s: Services, cycleId: number, status: string, extra: Record<string, unknown> = {}): Promise<void> {
  const sets = ['status = ?', 'updated_at = ?'];
  const args: unknown[] = [status, nowUtc()];
  for (const [k, v] of Object.entries(extra)) { sets.push(`${k} = ?`); args.push(v); }
  await exec(s.db, `UPDATE learning_cycles SET ${sets.join(', ')} WHERE id = ?`, [...args, cycleId]);
}

export async function startCycle(s: Services, p: { name: string; baselineVersionId: number; baseDatasetVersionId: number; epochs?: number; mode?: 'fine_tune' | 'retrain_full' }, userId: number): Promise<number> {
  const base = await versionRef(s.db, p.baselineVersionId);
  if (base.format !== 'mars-sklearn') throw badRequest('Self-learning cycles retrain MARS-trained models; pick the scikit-learn version, not its ONNX export.');
  if (!(await hasSplits(s.db, p.baseDatasetVersionId))) throw badRequest('The base dataset version must have train/validation/test splits');
  const meta = parseJson<any>(base.metadata_json, {});
  const feedback = await all<any>(s.db,
    "SELECT id, input_text, correct_label, language_code FROM learning_feedback WHERE status = 'accepted' AND learning_cycle_id IS NULL AND correct_label IS NOT NULL AND (model_version_id = ? OR model_version_id IS NULL) ORDER BY id",
    [p.baselineVersionId]);
  if (!feedback.length) throw conflict('No accepted feedback is waiting to be learned');

  const res = await exec(s.db,
    `INSERT INTO learning_cycles (name, baseline_version_id, base_dataset_version_id, status, summary_json, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'building_dataset', ?, ?, ?, ?)`,
    [p.name, p.baselineVersionId, p.baseDatasetVersionId, json({ feedback_count: feedback.length, mode: p.mode || 'fine_tune', epochs: p.epochs || 5 }), userId, nowUtc(), nowUtc()]);
  const cycleId = res.insertId;
  await exec(s.db, `UPDATE learning_feedback SET learning_cycle_id = ? WHERE id IN (?)`, [cycleId, feedback.map((f) => f.id)]);
  await cycleEvent(s, cycleId, 'created', `${feedback.length} accepted feedback items`, userId);

  // Write the feedback as a JSONL file using the base dataset's column names.
  const bv = await getVersion(s.db, p.baseDatasetVersionId);
  const textCol = bv.text_column || meta.text_column || 'text';
  const labelCol = bv.label_column || meta.label_column || 'label';
  const langCol = bv.language_column || 'language';
  const rel = `datasets/raw/feedback-cycle-${cycleId}.jsonl`;
  fs.writeFileSync(s.storage.abs(rel), feedback.map((f) => JSON.stringify({ [textCol]: f.input_text, [labelCol]: f.correct_label, [langCol]: f.language_code || 'und', _feedback_id: f.id })).join('\n') + '\n', 'utf8');

  const train = await fileFor(s.db, p.baseDatasetVersionId, 'train');
  const nv = await reserveVersion(s.db, bv.dataset_id, bv.id, 'learning_merge', { learning_cycle_id: cycleId, feedback_ids: feedback.map((f) => f.id) },
    { text: textCol, label: labelCol, language: bv.language_column }, userId);
  await setStatus(s, cycleId, 'building_dataset', { learning_dataset_version_id: nv.id });
  await s.jobs.enqueue('dataset.merge', {
    version_id: nv.id, dataset_id: bv.dataset_id, next_version: nv.versionNo, learning_cycle_id: cycleId,
    sources: [{ ...train, label: 'base-train' }, { rel_path: rel, format: 'jsonl', label: 'feedback' }],
    add_source_column: true, drop_duplicates: true, text_column: textCol, label_column: labelCol, language_column: bv.language_column,
  }, { userId });
  return cycleId;
}

/** Learning dataset ready: start the training experiment. */
export async function onCycleDataset(s: Services, cycleId: number, datasetVersionId: number): Promise<void> {
  const c = await one<any>(s.db, 'SELECT * FROM learning_cycles WHERE id = ?', [cycleId]);
  if (!c) return;
  const summary = parseJson<any>(c.summary_json, {});
  const base = await versionRef(s.db, c.baseline_version_id);
  const meta = parseJson<any>(base.metadata_json, {});
  const exp = await exec(s.db, "INSERT INTO experiments (name, description, kind, created_by, created_at) VALUES (?, ?, 'self_learning', ?, ?)",
    [`learning cycle #${cycleId}: ${c.name}`.slice(0, 191), 'Created by the self-learning engine', c.created_by, nowUtc()]);
  const mode = summary.mode || 'fine_tune';
  const config = { task: meta.task, text_column: meta.text_column, label_column: meta.label_column, hyperparams: { epochs: summary.epochs || 5 }, model_name: null };
  const run = await exec(s.db,
    `INSERT INTO training_runs (experiment_id, mode, base_model_version_id, dataset_version_id, config_json, seed, status, created_by, created_at, started_at)
     VALUES (?, ?, ?, ?, ?, 42, 'queued', ?, ?, ?)`,
    [exp.insertId, mode, base.id, datasetVersionId, json(config), c.created_by, nowUtc(), nowUtc()]);
  const train = await fileFor(s.db, datasetVersionId, 'main');
  const val = await fileFor(s.db, c.base_dataset_version_id, 'validation');
  const jobId = await s.jobs.enqueue('train.run', {
    run_id: run.insertId, model_id: base.model_id, mode, config, seed: 42, base_model: workerModel(base),
    train, validation: val, learning_cycle_id: cycleId,
  }, { userId: c.created_by });
  await exec(s.db, 'UPDATE training_runs SET job_id = ? WHERE id = ?', [jobId, run.insertId]);
  await setStatus(s, cycleId, 'training', { training_run_id: run.insertId });
  await cycleEvent(s, cycleId, 'training_started', `run #${run.insertId} (${mode})`, null);
}

/** Candidate trained: evaluate it against the baseline on the base test split (LEARN-011, LEARN-012, LEARN-013). */
export async function onCycleTrained(s: Services, cycleId: number, runId: number, candidateVersionId: number): Promise<void> {
  const c = await one<any>(s.db, 'SELECT * FROM learning_cycles WHERE id = ?', [cycleId]);
  if (!c) return;
  const test = await fileFor(s.db, c.base_dataset_version_id, 'test');
  const dv = await getVersion(s.db, c.base_dataset_version_id);
  const threshold = 0.01;
  const ev = await exec(s.db,
    `INSERT INTO evaluations (model_version_id, dataset_version_id, split, baseline_version_id, config_json, status, created_by, created_at)
     VALUES (?, ?, 'test', ?, ?, 'queued', ?, ?)`,
    [candidateVersionId, c.base_dataset_version_id, c.baseline_version_id, json({ learning_cycle_id: cycleId, regression_threshold: threshold }), c.created_by, nowUtc()]);
  const jobId = await s.jobs.enqueue('eval.run', {
    evaluation_id: ev.insertId, model_version_id: candidateVersionId, learning_cycle_id: cycleId,
    model: workerModel(await versionRef(s.db, candidateVersionId)), baseline: workerModel(await versionRef(s.db, c.baseline_version_id)),
    data: test, config: { language_column: dv.language_column, regression_threshold: threshold },
  }, { userId: c.created_by });
  await exec(s.db, 'UPDATE evaluations SET job_id = ? WHERE id = ?', [jobId, ev.insertId]);
  await setStatus(s, cycleId, 'evaluating', { candidate_version_id: candidateVersionId, candidate_evaluation_id: ev.insertId });
  await cycleEvent(s, cycleId, 'trained', `candidate model version ${candidateVersionId} from run #${runId}`, null);
}

export async function onCycleEvaluated(s: Services, cycleId: number, evaluationId: number, r: any): Promise<void> {
  const c = await one<any>(s.db, 'SELECT * FROM learning_cycles WHERE id = ?', [cycleId]);
  if (!c) return;
  const summary = { ...parseJson<any>(c.summary_json, {}), comparison: r.comparison, candidate: r.candidate && r.candidate.overall, baseline: r.baseline && r.baseline.overall };
  await setStatus(s, cycleId, 'awaiting_approval', { summary_json: json(summary) });
  await cycleEvent(s, cycleId, 'evaluated', r.comparison && r.comparison.passed ? 'no regression against baseline' : 'REGRESSION detected against baseline', null);
  await notify(s.db, s.hub, r.comparison && r.comparison.passed ? 'info' : 'warning', `Learning cycle #${cycleId} is waiting for approval`,
    r.comparison && !r.comparison.passed ? 'The candidate regressed on at least one language. Review before approving.' : null, `/learning/cycles/${cycleId}`);
}
