import { Router } from 'express';
import { Services } from '../services/context';
import { ah } from '../lib/errors';
import { all, one } from '../lib/sql';
import { jobView } from './jobs';

/** Home page summary (UI-002) and the notification list. Each block appears only if the user may see it. */
export function dashboardRouter(s: Services): Router {
  const r = Router();
  const { db } = s;

  r.get('/dashboard', ah(async (req, res) => {
    const p = req.user!.permissions;
    const out: Record<string, unknown> = {};
    const count = async (sql: string, args: unknown[] = []) => Number(((await one<{ n: number }>(db, sql, args)) || { n: 0 }).n);
    if (p.has('models.read')) {
      out.models = {
        total: await count("SELECT COUNT(*) AS n FROM ai_models WHERE status = 'active'"),
        byLifecycle: Object.fromEntries((await all<any>(db, 'SELECT lifecycle, COUNT(*) AS n FROM model_versions GROUP BY lifecycle')).map((x) => [x.lifecycle, Number(x.n)])),
        awaitingApproval: await count("SELECT COUNT(*) AS n FROM model_versions WHERE lifecycle = 'EVALUATED'"),
      };
    }
    if (p.has('datasets.read')) {
      out.datasets = { total: await count("SELECT COUNT(*) AS n FROM datasets WHERE status = 'active'"), versions: await count('SELECT COUNT(*) AS n FROM dataset_versions') };
    }
    if (p.has('deployments.manage') || p.has('monitoring.read')) {
      out.deployments = { running: await count("SELECT COUNT(*) AS n FROM deployments WHERE status = 'running'"), pendingApproval: await count("SELECT COUNT(*) AS n FROM deployments WHERE status = 'pending_approval'"),
        failed: await count("SELECT COUNT(*) AS n FROM deployments WHERE status = 'failed'") };
    }
    if (p.has('learning.review')) {
      out.learning = { pendingFeedback: await count("SELECT COUNT(*) AS n FROM learning_feedback WHERE status = 'pending'"),
        cyclesAwaitingApproval: await count("SELECT COUNT(*) AS n FROM learning_cycles WHERE status = 'awaiting_approval'") };
    }
    if (p.has('annotation.work')) {
      out.annotation = { openTasks: await count("SELECT COUNT(*) AS n FROM annotation_tasks t WHERE t.status = 'open' AND (? OR EXISTS (SELECT 1 FROM annotation_assignments a WHERE a.task_id = t.id AND a.user_id = ?))",
        [p.has('annotation.review') ? 1 : 0, req.user!.userId]) };
    }
    if (p.has('monitoring.read')) out.system = { latest: s.monitor.latest, jobs: s.jobs.runningCount(), gpu: s.jobs.gpu };
    const mine = await all<any>(db, 'SELECT j.*, NULL AS username FROM jobs j WHERE j.created_by = ? ORDER BY j.id DESC LIMIT 10', [req.user!.userId]);
    out.myJobs = mine.map(jobView);
    res.json(out);
  }));

  r.get('/notifications', ah(async (req, res) => {
    const since = Number(req.query.since_id) || 0;
    const rows = await all(db, 'SELECT * FROM notification_history WHERE id > ? ORDER BY id DESC LIMIT 100', [since]);
    res.json({ notifications: rows });
  }));

  return r;
}
