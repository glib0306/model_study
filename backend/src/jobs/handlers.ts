import fs from 'fs';
import { nowUtc } from '../db/pool';
import { Services } from '../services/context';
import { all, exec, json, one, parseJson } from '../lib/sql';
import { sha256File } from '../lib/storage';
import { audit } from '../lib/audit';
import { notify } from '../lib/notify';
import { addLineage, createVersion, setLifecycle, versionRef, workerModel } from '../services/models';
import { addFile, applyProfile, combinedSha, failVersion, fileFor, finishVersion } from '../services/datasets';
import { invalidateKnowledgeIndex } from '../services/knowledge';
import { onCycleDataset, onCycleEvaluated, onCycleTrained } from '../services/learning';
import { importDatabaseDump } from '../services/backup';

const scalarKeys = (o: any) => Object.keys(o || {}).filter((k) => typeof o[k] === 'number');

/** Register a worker-written file as a read-only artifact and return its hash. */
async function seal(s: Services, rel: string): Promise<{ size: number; sha256: string }> {
  const p = s.storage.abs(rel);
  fs.chmodSync(p, 0o444);
  return { size: fs.statSync(p).size, sha256: await sha256File(p) };
}

export function registerHandlers(s: Services): void {
  const { jobs, db } = s;

  // ---------------------------------------------------------------- models / ONNX
  jobs.register('model.inspect', {
    async onSuccess({ params, job }, r) {
      const vid = params.version_id;
      await exec(db,
        `UPDATE model_versions SET framework = COALESCE(?, framework), framework_version = ?, architecture = COALESCE(?, architecture),
           inputs_json = ?, outputs_json = ?, metadata_json = ?, validation_json = ?, inference_ready = ?, trainable = ?, training_capability = ?,
           runtime_json = ?, updated_at = ? WHERE id = ?`,
        [r.framework || null, r.framework_version || null, r.architecture || null, json(r.inputs ?? null), json(r.outputs ?? null), json(r.metadata ?? null),
          json(r.validation ?? null), r.inference_ready ? 1 : 0, r.trainable ? 1 : 0, r.training_capability || 'unknown',
          json(r.validation && r.validation.runtime ? r.validation.runtime : null), nowUtc(), vid]);
      await exec(db, 'DELETE FROM model_dependencies WHERE model_version_id = ?', [vid]);
      const deps: Array<[string, string]> = [];
      if (r.metadata && r.metadata.opsets) for (const [d, v] of Object.entries(r.metadata.opsets)) deps.push([`opset:${d}`, String(v)]);
      if (r.validation && r.validation.runtime && r.validation.runtime.onnxruntime) deps.push(['onnxruntime', r.validation.runtime.onnxruntime]);
      if (r.framework === 'scikit-learn' && r.framework_version) deps.push(['scikit-learn', r.framework_version]);
      for (const [n, v] of deps) await exec(db, 'INSERT INTO model_dependencies (model_version_id, name, version) VALUES (?, ?, ?)', [vid, n.slice(0, 96), v.slice(0, 64)]);
      const v = await one<{ lifecycle: string }>(db, 'SELECT lifecycle FROM model_versions WHERE id = ?', [vid]);
      if (r.valid && v && v.lifecycle === 'IMPORTED') await setLifecycle(db, vid, 'VALIDATED', job.created_by, `inspection job #${job.id} passed`);
      const warnings: string[] = (r.validation && r.validation.warnings) || [];
      if (warnings.length) {
        // SEC-020: record security-relevant findings.
        await audit(db, { userId: job.created_by, action: 'model.security_finding', entityType: 'model_version', entityId: vid, details: { warnings } });
      }
      return { version_id: vid };
    },
  });

  jobs.register('onnx.benchmark', {
    async onSuccess({ params, job }, r) {
      await exec(db,
        `INSERT INTO model_benchmarks (model_version_id, job_id, provider, batch_size, iterations, latency_p50_ms, latency_p95_ms, throughput_per_s, peak_rss_mb, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [params.version_id, job.id, r.provider, r.batch_size, r.iterations, r.latency_p50_ms, r.latency_p95_ms, r.throughput_per_s, r.peak_rss_mb, json(r), nowUtc()]);
      return undefined;
    },
  });

  const derived = (relation: string) => ({
    async onSuccess({ params, job }: any, r: any) {
      const parent = await versionRef(db, params.version_id);
      const sealed = await seal(s, r.output_rel_path);
      const vid = await createVersion(db, {
        modelId: parent.model_id, format: 'onnx', source: 'optimization', lifecycle: 'IMPORTED', relPath: r.output_rel_path,
        size: sealed.size, sha256: sealed.sha256, parentVersionId: parent.id, createdBy: job.created_by,
        notes: `${relation.replace('_from', '')} of v${parent.id}`,
      });
      const langs = await all<{ language_code: string }>(db, 'SELECT language_code FROM model_languages WHERE model_version_id = ?', [parent.id]);
      for (const l of langs) await exec(db, 'INSERT IGNORE INTO model_languages (model_version_id, language_code) VALUES (?, ?)', [vid, l.language_code]);
      await addLineage(db, vid, parent.id, relation, { details: { before: r.benchmark_before, after: r.benchmark_after, comparison: r.comparison } });
      for (const [b, label] of [[r.benchmark_before, parent.id], [r.benchmark_after, vid]] as Array<[any, number]>) {
        await exec(db,
          `INSERT INTO model_benchmarks (model_version_id, job_id, provider, batch_size, iterations, latency_p50_ms, latency_p95_ms, throughput_per_s, peak_rss_mb, details_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [label, job.id, b.provider, b.batch_size, b.iterations, b.latency_p50_ms, b.latency_p95_ms, b.throughput_per_s, b.peak_rss_mb, json(b), nowUtc()]);
      }
      await jobs.enqueue('model.inspect', { version_id: vid, rel_path: r.output_rel_path, format: 'onnx' }, { userId: job.created_by, priority: 5 });
      return { new_version_id: vid };
    },
  });
  jobs.register('onnx.optimize', derived('optimized_from'));
  jobs.register('onnx.quantize', derived('quantized_from'));

  // ---------------------------------------------------------------- datasets
  jobs.register('dataset.profile', {
    async onSuccess({ params, job }, r) {
      await applyProfile(db, params.version_id, r, job.id);
      await exec(db, "UPDATE dataset_versions SET status = 'ready' WHERE id = ? AND status = 'processing'", [params.version_id]);
      return undefined;
    },
    async onFailure({ params }, e) { await failVersion(db, params.version_id, e); },
  });

  const singleOutput = (role: string) => ({
    async onSuccess({ params, job }: any, r: any) {
      const sealed = await seal(s, r.output_rel_path);
      await addFile(db, params.version_id, role, r.output_rel_path, sealed.size, sealed.sha256, r.rows_after);
      await finishVersion(db, params.version_id, sealed.sha256, sealed.size, r.rows_after);
      if (r.profile) await applyProfile(db, params.version_id, r.profile, job.id);
      if (params.annotation_task_id) await exec(db, "UPDATE annotation_tasks SET status = 'exported', result_dataset_version_id = ? WHERE id = ?", [params.version_id, params.annotation_task_id]);
      if (params.learning_cycle_id) await onCycleDataset(s, params.learning_cycle_id, params.version_id);
      return undefined;
    },
    async onFailure({ params }: any, e: string) {
      await failVersion(db, params.version_id, e);
      if (params.learning_cycle_id) await exec(db, "UPDATE learning_cycles SET status = 'failed', updated_at = ? WHERE id = ?", [nowUtc(), params.learning_cycle_id]);
    },
  });
  jobs.register('dataset.transform', singleOutput('processed'));
  jobs.register('dataset.merge', singleOutput('processed'));
  jobs.register('dataset.export_annotations', singleOutput('labeled'));

  jobs.register('dataset.split', {
    async onSuccess({ params, job }, r) {
      const hashes: string[] = [];
      let total = 0;
      let size = 0;
      for (const part of ['train', 'validation', 'test']) {
        const sealed = await seal(s, r.files[part]);
        await addFile(db, params.version_id, part, r.files[part], sealed.size, sealed.sha256, r.counts[part]);
        hashes.push(sealed.sha256);
        total += r.counts[part];
        size += sealed.size;
      }
      await finishVersion(db, params.version_id, combinedSha(hashes), size, total);
      const parentStats = await one<{ stats_json: string | null }>(db, 'SELECT stats_json FROM dataset_versions WHERE id = ?', [params.parent_version_id]);
      const stats = { ...parseJson<any>(parentStats && parentStats.stats_json, {}), rows: total, split: { counts: r.counts, leakage: r.leakage, languages: r.languages_per_split, method: r.method, seed: r.seed } };
      await applyProfile(db, params.version_id, stats, job.id);
      const leaks = Object.values(r.leakage || {}).reduce((a: number, b: any) => a + Number(b), 0);
      if (leaks) await notify(db, s.hub, 'warning', `Dataset split has ${leaks} duplicated texts across partitions`, 'Clean duplicates first to avoid leakage.', `/datasets/${params.dataset_id}`);
      return undefined;
    },
    async onFailure({ params }, e) { await failVersion(db, params.version_id, e); },
  });

  // ---------------------------------------------------------------- training
  jobs.register('train.run', {
    async onMetric({ params }, m) {
      if (m.kind === 'checkpoint') {
        await exec(db, 'INSERT INTO checkpoints (run_id, step, rel_path, size_bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [params.run_id, m.step, m.rel_path, m.size_bytes, m.sha256, nowUtc()]);
        fs.chmodSync(s.storage.abs(m.rel_path), 0o444);
      } else if (typeof m.value === 'number') {
        await exec(db, 'INSERT INTO training_metrics (run_id, step, name, split, value, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [params.run_id, m.step, String(m.name).slice(0, 64), String(m.split || 'train').slice(0, 16), m.value, nowUtc()]);
      }
    },
    async onSuccess({ params, job }, r) {
      const run = await one<any>(db, 'SELECT * FROM training_runs WHERE id = ?', [params.run_id]);
      if (!run) throw new Error('Training run disappeared');
      const conf = parseJson<any>(run.config_json, {});
      const ds = await one<any>(db, 'SELECT dataset_id FROM dataset_versions WHERE id = ?', [run.dataset_version_id]);
      const langs = await all<{ language_code: string }>(db, "SELECT language_code FROM dataset_languages WHERE dataset_version_id = ? AND language_code <> 'und'", [run.dataset_version_id]);
      const modelId: number = params.model_id;
      const sealed = await seal(s, r.model.rel_path);
      if (sealed.sha256 !== r.model.sha256) throw new Error('Model file changed between training and registration');
      const source = run.mode === 'train' ? 'training' : 'retraining';
      const hasTest = r.evaluation && r.evaluation.test;
      const vid = await createVersion(db, {
        modelId, format: 'mars-sklearn', source, lifecycle: hasTest ? 'EVALUATED' : 'TRAINED', relPath: r.model.rel_path, size: sealed.size, sha256: sealed.sha256,
        framework: 'scikit-learn', frameworkVersion: r.environment && r.environment.sklearn, architecture: `${conf.task}/${r.algorithm}`,
        trainable: true, inferenceReady: true, trainingCapability: 'mars-trainable',
        inputs: [{ name: conf.task === 'text_classification' ? 'text' : 'features' }], outputs: [{ name: 'label', classes: r.classes }],
        metadata: { task: conf.task, algorithm: r.algorithm, classes: r.classes, text_column: conf.text_column, label_column: conf.label_column,
          feature_columns: conf.feature_columns, history: r.history, environment: r.environment, training_run_id: run.id, dataset_version_id: run.dataset_version_id },
        parentVersionId: run.base_model_version_id, createdBy: job.created_by, languages: langs.map((l) => l.language_code),
      });
      await addLineage(db, vid, null, 'trained_on', { datasetVersionId: run.dataset_version_id, trainingRunId: run.id });
      if (run.base_model_version_id) await addLineage(db, vid, run.base_model_version_id, run.mode === 'fine_tune' ? 'fine_tuned_from' : 'retrained_from', { datasetVersionId: run.dataset_version_id, trainingRunId: run.id });
      for (const d of [['scikit-learn', r.environment && r.environment.sklearn], ['numpy', r.environment && r.environment.numpy], ['python', r.environment && r.environment.python]]) {
        if (d[1]) await exec(db, 'INSERT INTO model_dependencies (model_version_id, name, version) VALUES (?, ?, ?)', [vid, d[0], String(d[1])]);
      }
      let onnxVid: number | null = null;
      if (r.onnx && r.onnx.ok) {
        const os2 = await seal(s, r.onnx.rel_path);
        onnxVid = await createVersion(db, {
          modelId, format: 'onnx', source: 'conversion', lifecycle: 'IMPORTED', relPath: r.onnx.rel_path, size: os2.size, sha256: os2.sha256,
          parentVersionId: vid, createdBy: job.created_by, languages: langs.map((l) => l.language_code),
          metadata: { task: conf.task, text_column: conf.text_column, label_column: conf.label_column, converted_from: vid, parity_agreement: r.onnx.agreement },
          notes: `ONNX export of v${vid} (sklearn/ONNX agreement ${r.onnx.agreement})`,
        });
        await addLineage(db, onnxVid, vid, 'converted_from', { trainingRunId: run.id, details: { agreement: r.onnx.agreement } });
        await jobs.enqueue('model.inspect', { version_id: onnxVid, rel_path: r.onnx.rel_path, format: 'onnx' }, { userId: job.created_by, priority: 5 });
      }
      // Training-time evaluation on the test split is recorded like any evaluation job.
      if (hasTest) {
        const ev = await exec(db,
          `INSERT INTO evaluations (job_id, model_version_id, dataset_version_id, split, baseline_version_id, config_json, status, results_json, created_by, created_at, finished_at)
           VALUES (?, ?, ?, 'test', NULL, ?, 'succeeded', ?, ?, ?, ?)`,
          [job.id, vid, run.dataset_version_id, json({ source: 'training', run_id: run.id }), json({ candidate: r.evaluation.test }), job.created_by, nowUtc(), nowUtc()]);
        await storeEvalMetrics(ev.insertId, r.evaluation.test);
      }
      await exec(db, `UPDATE training_runs SET status = 'succeeded', result_model_version_id = ?, metrics_json = ?, environment_json = ?, finished_at = ? WHERE id = ?`,
        [vid, json({ history: r.history, evaluation: r.evaluation, onnx: r.onnx }), json(r.environment), nowUtc(), run.id]);
      await notify(db, s.hub, 'success', `Training run #${run.id} finished`, `Registered as model version ${vid}${onnxVid ? ` (+ ONNX v${onnxVid})` : ''}`, `/training/runs/${run.id}`);
      if (params.learning_cycle_id) await onCycleTrained(s, params.learning_cycle_id, run.id, vid);
      return { model_version_id: vid, onnx_version_id: onnxVid, dataset_id: ds && ds.dataset_id };
    },
    async onFailure({ params }, e) {
      const run = await one<{ status: string }>(db, 'SELECT status FROM training_runs WHERE id = ?', [params.run_id]);
      const ck = await one(db, 'SELECT id FROM checkpoints WHERE run_id = ? LIMIT 1', [params.run_id]);
      const status = run && run.status === 'pausing' ? (ck ? 'paused' : 'cancelled') : e === 'Cancelled' ? 'cancelled' : 'failed';
      await exec(db, 'UPDATE training_runs SET status = ?, finished_at = ?, metrics_json = COALESCE(metrics_json, ?) WHERE id = ?', [status, nowUtc(), json({ error: e }), params.run_id]);
      if (params.learning_cycle_id) await exec(db, "UPDATE learning_cycles SET status = 'failed', updated_at = ? WHERE id = ?", [nowUtc(), params.learning_cycle_id]);
    },
  });

  // ---------------------------------------------------------------- evaluation
  async function storeEvalMetrics(evaluationId: number, res: any): Promise<void> {
    for (const k of scalarKeys(res.overall)) await exec(db, 'INSERT INTO evaluation_metrics (evaluation_id, language_code, name, value) VALUES (?, ?, ?, ?)', [evaluationId, '*', k, res.overall[k]]);
    for (const [code, m] of Object.entries<any>(res.per_language || {})) {
      for (const k of scalarKeys(m)) await exec(db, 'INSERT INTO evaluation_metrics (evaluation_id, language_code, name, value) VALUES (?, ?, ?, ?)', [evaluationId, code.slice(0, 16), k, m[k]]);
    }
  }

  jobs.register('eval.run', {
    async onSuccess({ params, job }, r) {
      await exec(db, "UPDATE evaluations SET status = 'succeeded', results_json = ?, regression_json = ?, finished_at = ? WHERE id = ?",
        [json(r), r.comparison ? json(r.comparison) : null, nowUtc(), params.evaluation_id]);
      await storeEvalMetrics(params.evaluation_id, r.candidate);
      const v = await one<{ lifecycle: string }>(db, 'SELECT lifecycle FROM model_versions WHERE id = ?', [params.model_version_id]);
      if (v && ['VALIDATED', 'REGISTERED', 'TRAINED'].includes(v.lifecycle)) await setLifecycle(db, params.model_version_id, 'EVALUATED', job.created_by, `evaluation #${params.evaluation_id}`);
      if (r.comparison && !r.comparison.passed) {
        await notify(db, s.hub, 'warning', `Evaluation #${params.evaluation_id}: regression against baseline`,
          r.comparison.regressions.map((x: any) => `${x.scope} ${x.metric} ${x.delta.toFixed(3)}`).join('; '), `/evaluation/${params.evaluation_id}`);
      }
      if (params.learning_cycle_id) await onCycleEvaluated(s, params.learning_cycle_id, params.evaluation_id, r);
      return undefined;
    },
    async onFailure({ params }, e) {
      await exec(db, "UPDATE evaluations SET status = 'failed', results_json = ?, finished_at = ? WHERE id = ?", [json({ error: e }), nowUtc(), params.evaluation_id]);
      if (params.learning_cycle_id) await exec(db, "UPDATE learning_cycles SET status = 'failed', updated_at = ? WHERE id = ?", [nowUtc(), params.learning_cycle_id]);
    },
  });

  // ---------------------------------------------------------------- knowledge
  jobs.register('knowledge.ingest', {
    async onSuccess({ params }, r) {
      await exec(db, 'DELETE FROM knowledge_chunks WHERE document_id = ?', [params.document_id]);
      for (const c of r.chunks) {
        await exec(db, 'INSERT INTO knowledge_chunks (document_id, chunk_index, language_code, text) VALUES (?, ?, ?, ?)', [params.document_id, c.index, c.language, c.text]);
      }
      await exec(db, "UPDATE knowledge_documents SET char_count = ?, language_code = COALESCE(language_code, ?), status = IF(status = 'processing', 'pending', status) WHERE id = ?",
        [r.char_count, r.language, params.document_id]);
      invalidateKnowledgeIndex();
      return { chunks: r.chunks.length };
    },
    async onFailure({ params }, e) {
      await exec(db, "UPDATE knowledge_documents SET status = 'failed' WHERE id = ?", [params.document_id]);
      void e;
    },
  });

  // ---------------------------------------------------------------- backups
  jobs.register('backup.create', {
    async onSuccess({ params, job }, r) {
      await exec(db, "UPDATE backup_history SET status = 'verifying', rel_path = ?, size_bytes = ?, sha256 = ?, details_json = ? WHERE id = ?",
        [r.rel_path, r.size_bytes, r.sha256, json({ file_count: r.file_count, include: params.include }), params.backup_id]);
      fs.chmodSync(s.storage.abs(r.rel_path), 0o444);
      await jobs.enqueue('backup.verify', { backup_id: params.backup_id, rel_path: r.rel_path, sha256: r.sha256 }, { userId: job.created_by, priority: 1 });
      return undefined;
    },
    async onFailure({ params }, e) { await exec(db, "UPDATE backup_history SET status = 'failed', details_json = ?, finished_at = ? WHERE id = ?", [json({ error: e }), nowUtc(), params.backup_id]); },
  });
  jobs.register('backup.verify', {
    async onSuccess({ params }, r) {
      const row = await one<any>(db, 'SELECT details_json FROM backup_history WHERE id = ?', [params.backup_id]);
      const details = { ...parseJson<any>(row && row.details_json, {}), verification: r };
      await exec(db, 'UPDATE backup_history SET status = ?, details_json = ?, finished_at = ? WHERE id = ?', [r.ok ? 'verified' : 'corrupt', json(details), nowUtc(), params.backup_id]);
      if (!r.ok) await notify(db, s.hub, 'error', `Backup #${params.backup_id} failed verification`, r.problems.join('\n'), '/admin/backups');
      return undefined;
    },
  });
  jobs.register('backup.extract', {
    async onSuccess({ params }, r) {
      const report = await importDatabaseDump(s, s.storage.abs(r.database_rel_path), params.target_database);
      fs.rmdirSync(s.storage.abs(r.staging_rel_path), { recursive: true });
      const row = await one<any>(db, 'SELECT details_json FROM backup_history WHERE id = ?', [params.backup_id]);
      const details = { ...parseJson<any>(row && row.details_json, {}), recovery_test: { ...report, files_restored: r.restored_files, at: new Date().toISOString() } };
      await exec(db, 'UPDATE backup_history SET details_json = ? WHERE id = ?', [json(details), params.backup_id]);
      await notify(db, s.hub, report.ok ? 'success' : 'error', `Recovery test of backup #${params.backup_id} ${report.ok ? 'passed' : 'failed'}`, null, '/admin/backups');
      return { recovery_test: report };
    },
  });

  void workerModel;
  void fileFor;
}
