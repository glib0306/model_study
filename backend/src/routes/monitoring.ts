import os from 'os';
import { Router } from 'express';
import { Services } from '../services/context';
import { ah } from '../lib/errors';
import { all, one, parseJson } from '../lib/sql';
import { requirePermission } from '../middleware/auth';

export function monitoringRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const read = requirePermission('monitoring.read');

  // MON-001..MON-006: live sample plus the in-memory ring buffer for charts.
  r.get('/system', read, ah(async (_req, res) => {
    res.json({
      latest: s.monitor.latest, recent: s.monitor.recent,
      host: { hostname: os.hostname(), platform: `${os.type()} ${os.release()}`, cpus: os.cpus().length, cpuModel: (os.cpus()[0] || { model: '' }).model, node: process.version },
      jobs: s.jobs.runningCount(), gpu: s.jobs.gpu,
    });
  }));

  r.get('/history', read, ah(async (req, res) => {
    const hours = Math.min(Math.max(Number(req.query.hours) || 6, 1), 24 * 30);
    // Down-sample to roughly 500 points so long ranges stay light.
    const total = await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM monitoring_metrics WHERE sampled_at >= UTC_TIMESTAMP() - INTERVAL ? HOUR', [hours]);
    const step = Math.max(1, Math.ceil(Number(total ? total.n : 0) / 500));
    const rows = await all(db,
      `SELECT sampled_at, cpu_percent, ram_used_mb, ram_total_mb, gpu_percent, vram_used_mb, vram_total_mb, gpu_temp_c, disk_free_gb, running_jobs
         FROM (SELECT m.*, @rn := @rn + 1 AS rn FROM monitoring_metrics m, (SELECT @rn := 0) init WHERE m.sampled_at >= UTC_TIMESTAMP() - INTERVAL ? HOUR ORDER BY m.id) x
        WHERE MOD(rn, ?) = 0 ORDER BY sampled_at`, [hours, step]);
    res.json({ hours, step, points: rows });
  }));

  r.get('/jobs', read, ah(async (_req, res) => {
    const byStatus = await all<any>(db, "SELECT status, COUNT(*) AS n FROM jobs WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY GROUP BY status");
    const byType = await all<any>(db,
      `SELECT type, COUNT(*) AS n, SUM(status = 'failed') AS failed, AVG(TIMESTAMPDIFF(SECOND, started_at, finished_at)) AS avg_seconds
         FROM jobs WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY GROUP BY type ORDER BY n DESC`);
    res.json({ byStatus: byStatus.map((x) => ({ status: x.status, n: Number(x.n) })),
      byType: byType.map((x) => ({ type: x.type, n: Number(x.n), failed: Number(x.failed), avgSeconds: x.avg_seconds === null ? null : Number(x.avg_seconds) })), running: s.jobs.runningCount() });
  }));

  // MON-007..MON-012: per-deployment latency, throughput, errors and drift.
  r.get('/deployments', read, ah(async (_req, res) => {
    const deps = await all<any>(db, `SELECT d.id, d.name, d.status, m.name AS model_name, v.version_no FROM deployments d JOIN model_versions v ON v.id = d.model_version_id
      JOIN ai_models m ON m.id = v.model_id WHERE d.status IN ('running', 'starting', 'failed') ORDER BY d.id DESC`);
    const out = [];
    for (const d of deps) {
      const agg = await one<any>(db, `SELECT SUM(requests) AS requests, SUM(errors) AS errors, AVG(latency_p50_ms) AS p50, MAX(latency_p95_ms) AS p95
        FROM inference_metrics WHERE deployment_id = ? AND window_start >= UTC_TIMESTAMP() - INTERVAL 1 DAY`, [d.id]);
      const drift = await one<any>(db, 'SELECT kind, score, threshold, created_at FROM drift_events WHERE deployment_id = ? ORDER BY id DESC LIMIT 1', [d.id]);
      const latest = await one<any>(db, 'SELECT prediction_json FROM inference_metrics WHERE deployment_id = ? ORDER BY id DESC LIMIT 1', [d.id]);
      out.push({ ...d, live: s.deployments.isLive(d.id), last24h: { requests: Number(agg && agg.requests) || 0, errors: Number(agg && agg.errors) || 0, p50: agg && agg.p50, p95: agg && agg.p95 },
        lastDrift: drift, distribution: latest ? parseJson(latest.prediction_json, null) : null });
    }
    res.json({ deployments: out });
  }));

  r.get('/models', read, ah(async (_req, res) => {
    // MON-013: model health = latest evaluation per approved/deployed version.
    const rows = await all<any>(db,
      `SELECT v.id, m.name, v.version_no, v.lifecycle, v.format,
              (SELECT e.id FROM evaluations e WHERE e.model_version_id = v.id AND e.status = 'succeeded' ORDER BY e.id DESC LIMIT 1) AS eval_id
         FROM model_versions v JOIN ai_models m ON m.id = v.model_id WHERE v.lifecycle IN ('APPROVED', 'DEPLOYED', 'MONITORED') ORDER BY m.name, v.version_no`);
    const ids = rows.map((x) => x.eval_id).filter(Boolean);
    const metrics = ids.length ? await all<any>(db, 'SELECT evaluation_id, language_code, name, value FROM evaluation_metrics WHERE evaluation_id IN (?) AND name IN (?)', [ids, ['accuracy', 'f1_macro', 'rmse']]) : [];
    res.json({ models: rows.map((x) => ({ ...x, metrics: metrics.filter((m) => m.evaluation_id === x.eval_id) })) });
  }));

  return r;
}
