/**
 * Full pipeline against real MySQL and real Python workers:
 * dataset import -> profile -> transform -> split -> train (+ONNX) -> evaluate ->
 * approve -> deploy -> predict -> optimise/quantise -> knowledge -> annotation ->
 * feedback -> learning cycle -> backup -> verify -> recovery test.
 *
 * Needs MARS_TEST_DB (see api.integration.test.ts) and the ai-engine venv.
 * Creates and drops the databases mars_e2e and mars_e2e_restore.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import mysql from 'mysql2/promise';
import request from 'supertest';
import { createApp } from '../src/app';
import { Config, loadConfig } from '../src/config';
import { createPool, Db } from '../src/db/pool';
import { runMigrations, syncCatalog } from '../src/db/migrate';
import { hashPassword } from '../src/auth/passwords';
import { createServices, Services } from '../src/services/context';
import { registerHandlers } from '../src/jobs/handlers';

const url = process.env.MARS_TEST_DB;
const cfgProbe = loadConfig();
const ready = !!url && fs.existsSync(cfgProbe.pythonExe);
const d = ready ? describe : describe.skip;
jest.setTimeout(15 * 60 * 1000);

d('MARS pipeline end to end', () => {
  let db: Db;
  let cfg: Config;
  let s: Services;
  let app: ReturnType<typeof createApp>;
  let token = '';
  let tmp = '';
  const PW = 'Pipeline-Admin-2026';
  const ids: Record<string, number> = {};

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const get = (p: string) => request(app).get(`/api/v1${p}`).set(auth());
  const post = (p: string, body?: unknown) => request(app).post(`/api/v1${p}`).set(auth()).send(body as object);
  const upload = (p: string, file: string) => request(app).post(`/api/v1${p}`).set(auth())
    .set('Content-Type', 'application/octet-stream').set('X-MARS-Upload', '1').set('X-File-Name', encodeURIComponent(path.basename(file)))
    .send(fs.readFileSync(file));

  async function waitJob(jobId: number, timeoutMs = 300000): Promise<any> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const r = await get(`/jobs/${jobId}`);
      if (['succeeded', 'failed', 'cancelled'].includes(r.body.status)) {
        if (r.body.status !== 'succeeded') {
          const log = await get(`/jobs/${jobId}/log`);
          throw new Error(`job ${jobId} (${r.body.type}) ${r.body.status}: ${r.body.error}\n${log.body.log}`);
        }
        return r.body;
      }
      await new Promise((res) => setTimeout(res, 300));
    }
    throw new Error(`job ${jobId} timed out`);
  }
  async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, what: string, timeoutMs = 300000): Promise<T> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const v = await fn();
      if (v) return v;
      await new Promise((res) => setTimeout(res, 500));
    }
    throw new Error(`timed out waiting for ${what}`);
  }
  /** Jobs that handlers enqueue on their own (inspect, verify) must finish before the next step reads their output. */
  async function idle(): Promise<void> {
    await waitFor(async () => {
      const [rows] = await db.query("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued', 'running')");
      return Number((rows as any)[0].n) === 0;
    }, 'job queue to drain');
  }

  beforeAll(async () => {
    const u = new URL(url!);
    const conn = { host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
    const root = await mysql.createConnection(conn);
    await root.query('DROP DATABASE IF EXISTS mars_e2e');
    await root.query('CREATE DATABASE mars_e2e CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    await root.end();

    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mars-e2e-'));
    cfg = loadConfig();
    cfg.db = { ...conn, database: 'mars_e2e' };
    cfg.bcryptRounds = 4;
    cfg.storageRoot = path.join(tmp, 'storage');
    cfg.jobs = { ...cfg.jobs, pollMs: 200, gpuEnabled: false };
    process.env.MARS_RESTORE_TEST_DB = 'mars_e2e_restore';
    db = createPool(cfg.db);
    await runMigrations(db);
    await syncCatalog(db);
    const now = new Date();
    const [ins] = await db.query("INSERT INTO users (username, display_name, password_hash, created_at, updated_at) VALUES ('root', 'Root', ?, ?, ?)", [await hashPassword(PW, 4), now, now]);
    await db.query("INSERT INTO user_roles (user_id, role_id, assigned_at) SELECT ?, id, ? FROM roles WHERE code = 'SUPER_ADMIN'", [(ins as any).insertId, now]);

    s = createServices(db, cfg);
    registerHandlers(s);
    await s.jobs.start();
    await s.deployments.start();
    app = createApp(db, cfg, s);
    token = (await request(app).post('/api/v1/auth/login').send({ username: 'root', password: PW })).body.token;

    execFileSync(cfg.pythonExe, ['-I', path.join(__dirname, '..', '..', 'ai-engine', 'samples', 'make_sample_data.py'), path.join(tmp, 'samples'), '30', '7']);
  });

  afterAll(async () => {
    if (s) { s.jobs.stop(); s.deployments.stopAll(); }
    await new Promise((r) => setTimeout(r, 500));
    if (db) {
      await db.query('DROP DATABASE IF EXISTS mars_e2e_restore').catch(() => undefined);
      await db.end();
    }
  });

  it('seeds the five SRS languages', async () => {
    const r = await get('/languages');
    expect(r.body.languages.map((l: any) => l.code)).toEqual(['en', 'zh-CN', 'zh-TW', 'ko', 'ru']);
    const det = await post('/languages/detect', { texts: ['這部手機真的很好', '这部手机真的很好', '정말 좋아요', 'Очень хорошо', 'Very good'] });
    expect(det.body.results.map((x: any) => x.language)).toEqual(['zh-TW', 'zh-CN', 'ko', 'ru', 'en']);
  });

  it('imports and profiles a multilingual dataset', async () => {
    const c = await post('/datasets', { name: 'reviews', task: 'text_classification' });
    expect(c.status).toBe(201);
    ids.dataset = c.body.id;
    const imp = await upload(`/datasets/${ids.dataset}/import?text_column=text&label_column=label&language_column=language`, path.join(tmp, 'samples', 'reviews.csv'));
    expect(imp.status).toBe(201);
    await waitJob(imp.body.profileJobId);
    const v = await get(`/datasets/versions/${imp.body.versionId}`);
    expect(v.body.version.status).toBe('ready');
    expect(v.body.version.rowCount).toBe(300);
    expect(v.body.languages).toHaveLength(5);
    ids.raw = imp.body.versionId;
    const rows = await get(`/datasets/versions/${ids.raw}/rows?limit=5`);
    expect(rows.status).toBe(200);
    expect(rows.body.rows).toHaveLength(5);
    expect(rows.body.total).toBe(300);
  });

  it('transforms into a new version and splits without leakage', async () => {
    const t = await post(`/datasets/versions/${ids.raw}/transform`, { steps: [{ op: 'normalize_unicode' }, { op: 'strip_whitespace' }, { op: 'mask_pii' }, { op: 'drop_empty_text' }, { op: 'drop_duplicates' }] });
    expect(t.status).toBe(202);
    await waitJob(t.body.jobId);
    ids.clean = t.body.versionId;
    const bad = await post(`/datasets/versions/${ids.clean}/split`, { ratios: { train: 0.5, validation: 0.1, test: 0.1 } });
    expect(bad.status).toBe(400);
    const sp = await post(`/datasets/versions/${ids.clean}/split`, { method: 'stratified', seed: 42 });
    expect(sp.status).toBe(202);
    await waitJob(sp.body.jobId);
    ids.split = sp.body.versionId;
    const v = await get(`/datasets/versions/${ids.split}`);
    expect(v.body.files.map((f: any) => f.role).sort()).toEqual(['test', 'train', 'validation']);
    const leak = v.body.version.stats.split.leakage;
    expect(Object.values(leak).reduce((a: number, b: any) => a + Number(b), 0)).toBe(0);
  });

  it('refuses training on an unsplit version', async () => {
    const r = await post('/training/runs', { dataset_version_id: ids.clean, model_name: 'x', config: { task: 'text_classification', text_column: 'text', label_column: 'label' } });
    expect(r.status).toBe(400);
  });

  it('trains a model, registers sklearn + ONNX versions and lineage', async () => {
    const r = await post('/training/runs', {
      dataset_version_id: ids.split, model_name: 'review-sentiment', experiment_name: 'baseline',
      config: { task: 'text_classification', algorithm: 'sgd', text_column: 'text', label_column: 'label', hyperparams: { epochs: 3 }, checkpoint_every: 1 },
    });
    expect(r.status).toBe(202);
    const job = await waitJob(r.body.jobId);
    ids.run = r.body.runId;
    ids.sk = job.result.model_version_id;
    ids.onnx = job.result.onnx_version_id;
    expect(ids.sk).toBeTruthy();
    expect(ids.onnx).toBeTruthy();
    await idle();
    const run = await get(`/training/runs/${ids.run}`);
    expect(run.body.run.status).toBe('succeeded');
    expect(run.body.checkpoints.length).toBeGreaterThanOrEqual(1);
    expect(run.body.metrics.some((m: any) => m.name === 'accuracy' && m.split === 'validation')).toBe(true);
    const v = await get(`/models/versions/${ids.sk}`);
    expect(v.body.version.lifecycle).toBe('EVALUATED');
    expect(v.body.languages.sort()).toEqual(['en', 'ko', 'ru', 'zh-CN', 'zh-TW']);
    const ov = await get(`/models/versions/${ids.onnx}`);
    expect(ov.body.version.lifecycle).toBe('VALIDATED'); // auto-inspected
    const lin = await get(`/models/versions/${ids.onnx}/lineage`);
    expect(lin.body.edges.some((e: any) => e.relation === 'converted_from')).toBe(true);
  });

  it('evaluates the ONNX export against the sklearn baseline per language', async () => {
    const r = await post('/evaluations', { model_version_id: ids.onnx, dataset_version_id: ids.split, split: 'test', baseline_version_id: ids.sk });
    expect(r.status).toBe(202);
    await waitJob(r.body.jobId);
    const e = await get(`/evaluations/${r.body.evaluationId}`);
    expect(e.body.evaluation.status).toBe('succeeded');
    const langs = new Set(e.body.metrics.map((m: any) => m.language_code));
    expect(langs.has('*')).toBe(true);
    expect(langs.has('ko')).toBe(true);
    expect(e.body.evaluation.regression.passed).toBe(true);
    const overall = e.body.metrics.find((m: any) => m.language_code === '*' && m.name === 'accuracy');
    expect(overall.value).toBeGreaterThan(0.8);
  });

  it('approves, deploys behind approval, predicts and stops', async () => {
    const early = await post('/deployments', { name: 'sentiment', model_version_id: ids.sk });
    expect(early.status).toBe(409); // not approved yet
    const ap = await post(`/models/versions/${ids.sk}/approve`, { decision: 'approved', comment: 'good per-language accuracy' });
    expect(ap.status).toBe(200);
    expect(ap.body.lifecycle).toBe('APPROVED');
    const dep = await post('/deployments', { name: 'sentiment', model_version_id: ids.sk });
    expect(dep.body.status).toBe('pending_approval');
    ids.dep = dep.body.id;
    expect((await post(`/deployments/${ids.dep}/start`)).status).toBe(409);
    expect((await post(`/deployments/${ids.dep}/approve`, { comment: 'ok' })).status).toBe(200);
    const st = await post(`/deployments/${ids.dep}/start`);
    expect(st.status).toBe(200);
    expect(st.body.status).toBe('running');
    const p = await post(`/deployments/${ids.dep}/predict`, { inputs: ['This phone is excellent, I love it', '这部手机太差了'] });
    expect(p.status).toBe(200);
    expect(JSON.stringify(p.body)).toMatch(/positive|negative/);
    const h = await get(`/deployments/${ids.dep}/health`);
    expect(h.body.status).toBe('ok');
    expect((await get(`/models/versions/${ids.sk}`)).body.version.lifecycle).toBe('DEPLOYED');
    expect((await post(`/deployments/${ids.dep}/stop`)).status).toBe(200);
  });

  it('benchmarks and quantises the ONNX model into a new read-only version', async () => {
    const b = await post(`/models/versions/${ids.onnx}/benchmark`, { iterations: 10, warmup: 1 });
    await waitJob(b.body.jobId);
    const q = await post(`/models/versions/${ids.onnx}/quantize`, { iterations: 10 });
    const job = await waitJob(q.body.jobId);
    await idle();
    const nv = await get(`/models/versions/${job.result.new_version_id}`);
    expect(nv.body.version.source).toBe('optimization');
    expect(nv.body.lineage.parents[0].relation).toBe('quantized_from');
    const orig = await get(`/models/versions/${ids.onnx}`);
    expect(orig.body.benchmarks.length).toBeGreaterThanOrEqual(2);
    const cmp = await get(`/models/compare?ids=${ids.onnx},${job.result.new_version_id}`);
    expect(cmp.body.versions).toHaveLength(2);
  });

  it('ingests, approves and searches multilingual knowledge', async () => {
    const src = await post('/knowledge/sources', { name: 'product docs', category: 'support' });
    const up = await upload(`/knowledge/sources/${src.body.id}/documents?title=FAQ`, path.join(tmp, 'samples', 'product_faq.md'));
    expect(up.status).toBe(201);
    await waitJob(up.body.jobId);
    const before = await get('/knowledge/search?q=warranty');
    expect(before.body.hits).toHaveLength(0); // not approved yet
    expect((await post(`/knowledge/documents/${up.body.documentId}/approve`)).status).toBe(200);
    const en = await get('/knowledge/search?q=warranty%20months');
    expect(en.body.hits.length).toBeGreaterThan(0);
    const zh = await get(`/knowledge/search?q=${encodeURIComponent('保修期')}`);
    expect(zh.body.hits[0].text).toMatch(/保修/);
  });

  it('runs an annotation task to a labelled dataset version', async () => {
    const t = await post('/annotation/tasks', { name: 'relabel', dataset_version_id: ids.clean, labels: ['positive', 'negative'] });
    expect(t.status).toBe(201);
    const items = await get(`/annotation/tasks/${t.body.id}/items?limit=3`);
    expect(items.body.items).toHaveLength(3);
    for (const it of items.body.items) {
      expect((await request(app).put(`/api/v1/annotation/tasks/${t.body.id}/items/${it.index}`).set(auth()).send({ label: it.row.label })).status).toBe(200);
    }
    expect((await request(app).put(`/api/v1/annotation/tasks/${t.body.id}/items/0`).set(auth()).send({ label: 'maybe' })).status).toBe(400);
    const ex = await post(`/annotation/tasks/${t.body.id}/export`, {});
    expect(ex.body.labeledItems).toBe(3);
    await waitJob(ex.body.jobId);
    const v = await get(`/datasets/versions/${ex.body.versionId}`);
    expect(v.body.version.rowCount).toBe(3);
  });

  it('turns reviewed feedback into a learning cycle that waits for approval', async () => {
    await request(app).put('/api/v1/admin/settings/learning.minFeedbackForCycle').set(auth()).send({ value: 3 }).expect(200);
    const fids: number[] = [];
    for (const [text, label] of [['Battery died after a day, awful', 'negative'], ['배터리가 너무 좋아요', 'positive'], ['Отличный экран', 'positive'], ['屏幕很差', 'negative']]) {
      const f = await post('/learning/feedback', { model_version_id: ids.sk, input_text: text, predicted_label: label === 'positive' ? 'negative' : 'positive', correct_label: label });
      expect(f.status).toBe(201);
      fids.push(f.body.id);
    }
    expect((await post('/learning/feedback/review', { ids: fids, decision: 'accepted' })).body.updated).toBe(4);
    const c = await post('/learning/cycles', { name: 'week 1', baseline_version_id: ids.sk, base_dataset_version_id: ids.split, mode: 'fine_tune', epochs: 2 });
    expect(c.status).toBe(202);
    const cycle = await waitFor(async () => {
      const r = await get(`/learning/cycles/${c.body.id}`);
      if (r.body.cycle.status === 'failed') throw new Error(`cycle failed: ${JSON.stringify(r.body.events)}`);
      return r.body.cycle.status === 'awaiting_approval' ? r.body : null;
    }, 'learning cycle');
    expect(cycle.events.map((e: any) => e.event)).toEqual(expect.arrayContaining(['created', 'training_started', 'trained', 'evaluated']));
    expect(cycle.candidateMetrics.length).toBeGreaterThan(0);
    const ap = await post(`/learning/cycles/${c.body.id}/approve`, { comment: 'reviewed per-language deltas', override_regression: true });
    expect(ap.status).toBe(200);
    expect((await get(`/models/versions/${ap.body.candidateVersionId}`)).body.version.lifecycle).toBe('APPROVED');
    await idle();
  });

  it('backs up, verifies and passes a recovery test into a scratch database', async () => {
    const b = await post('/admin/backups', { include: ['knowledge', 'datasets'], database: true });
    expect(b.status).toBe(202);
    await waitJob(b.body.jobId);
    const verified = await waitFor(async () => {
      const r = await get('/admin/backups');
      const row = r.body.backups.find((x: any) => x.id === b.body.id);
      if (row.status === 'corrupt' || row.status === 'failed') throw new Error(JSON.stringify(row));
      return row.status === 'verified' ? row : null;
    }, 'backup verification');
    expect(verified.details.verification.ok).toBe(true);
    const rt = await post(`/admin/backups/${b.body.id}/recovery-test`);
    expect(rt.status).toBe(202);
    const job = await waitJob(rt.body.jobId);
    expect(job.result.recovery_test.ok).toBe(true);
    expect(job.result.recovery_test.tables.users.restored).toBe(1);
  });

  it('serves the dashboard, monitoring and audit trail', async () => {
    const dash = await get('/dashboard');
    expect(dash.body.models.total).toBeGreaterThanOrEqual(1);
    expect((await get('/monitoring/jobs')).body.byType.length).toBeGreaterThan(3);
    expect((await get('/notifications')).body.notifications.length).toBeGreaterThan(0);
    const audit = await get('/audit-logs?limit=200');
    const actions = new Set(audit.body.entries.map((l: any) => l.action));
    for (const a of ['model.approve', 'deployment.start', 'training.start', 'backup.create', 'knowledge.approve']) expect(actions.has(a)).toBe(true);
  });
});
