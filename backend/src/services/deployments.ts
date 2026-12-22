import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import readline from 'readline';
import { Db, nowUtc } from '../db/pool';
import { Config } from '../config';
import { Hub } from '../lib/hub';
import { Storage } from '../lib/storage';
import { all, exec, json, one, parseJson } from '../lib/sql';
import { notify } from '../lib/notify';
import { versionRef } from './models';
import { getSetting } from './settings';

interface Live { proc: ChildProcess; port: number; stopping: boolean }

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

export function httpJson(port: number, method: string, p: string, body?: unknown, timeoutMs = 60000): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({ host: '127.0.0.1', port, method, path: p, timeout: timeoutMs,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {} }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try { resolve({ status: res.statusCode || 0, data: JSON.parse(text) }); } catch { resolve({ status: res.statusCode || 0, data: { raw: text } }); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Inference service timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Population stability index between two count distributions (MON-011, MON-012). */
export function psi(base: Record<string, number>, cur: Record<string, number>): number {
  const keys = Array.from(new Set([...Object.keys(base), ...Object.keys(cur)]));
  const bt = keys.reduce((s, k) => s + (base[k] || 0), 0);
  const ct = keys.reduce((s, k) => s + (cur[k] || 0), 0);
  if (!bt || !ct) return 0;
  let v = 0;
  for (const k of keys) {
    const b = Math.max((base[k] || 0) / bt, 1e-4);
    const c = Math.max((cur[k] || 0) / ct, 1e-4);
    v += (c - b) * Math.log(c / b);
  }
  return v;
}

/**
 * Deployment manager (section 34). Each running deployment is one Python
 * serve.py process on a loopback port; requests reach it only through the
 * authenticated backend (DEPLOY-011).
 */
export class DeploymentManager {
  private live = new Map<number, Live>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private db: Db, private cfg: Config, private storage: Storage, private hub: Hub) {}

  async start(): Promise<void> {
    // Bring back deployments that were running when the backend stopped.
    const rows = await all<{ id: number }>(this.db, "SELECT id FROM deployments WHERE status IN ('running', 'starting')");
    for (const r of rows) {
      await exec(this.db, "UPDATE deployments SET status = 'approved' WHERE id = ?", [r.id]);
      this.launch(r.id, null).catch((e) => console.error(`deployment ${r.id} restart failed`, e.message));
    }
    this.timer = setInterval(() => this.collect().catch((e) => console.error('deployment metrics', e)), 60000);
  }

  stopAll(): void {
    if (this.timer) clearInterval(this.timer);
    for (const l of this.live.values()) { l.stopping = true; l.proc.kill(); }
  }

  isLive(id: number): boolean {
    return this.live.has(id);
  }

  async event(id: number, event: string, details: unknown, userId: number | null): Promise<void> {
    await exec(this.db, 'INSERT INTO deployment_events (deployment_id, event, details_json, user_id, created_at) VALUES (?, ?, ?, ?, ?)',
      [id, event, details === undefined ? null : json(details), userId, nowUtc()]);
    this.hub.publish({ type: 'deployment', permission: 'deployments.manage', data: { id, event } });
  }

  async launch(id: number, userId: number | null): Promise<void> {
    const dep = await one<any>(this.db, 'SELECT * FROM deployments WHERE id = ?', [id]);
    if (!dep) throw new Error('Deployment not found');
    if (this.live.has(id)) return;
    const ref = await versionRef(this.db, dep.model_version_id);
    const conf = parseJson<any>(dep.config_json, {});
    const port = await freePort();
    const dir = this.storage.tempDir(`deploy-${id}`);
    const reqPath = path.join(dir, 'request.json');
    fs.writeFileSync(reqPath, JSON.stringify({
      storage_root: this.storage.root, rel_path: ref.rel_path, format: ref.format, sha256: ref.sha256,
      port, device: dep.provider === 'gpu' ? 'cuda' : 'cpu', threads: conf.threads || null,
    }));
    await exec(this.db, "UPDATE deployments SET status = 'starting', port = ?, last_error = NULL WHERE id = ?", [port, id]);
    const proc = spawn(this.cfg.pythonExe, ['-I', '-u', path.join(this.cfg.workerDir, 'serve.py'), reqPath], {
      cwd: dir, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: dir, TMP: dir, CUDA_VISIBLE_DEVICES: dep.provider === 'gpu' ? '0' : '' },
    });
    const live: Live = { proc, port, stopping: false };
    this.live.set(id, live);
    const stderr: string[] = [];
    proc.stderr!.on('data', (d: Buffer) => { stderr.push(d.toString('utf8')); if (stderr.length > 50) stderr.shift(); });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { proc.kill(); reject(new Error('Inference service did not become ready within 120 s')); }, 120000);
      readline.createInterface({ input: proc.stdout! }).on('line', (line) => {
        try {
          const msg = JSON.parse(line);
          if (msg.event === 'ready') {
            clearTimeout(timer);
            exec(this.db, "UPDATE deployments SET status = 'running', worker_pid = ?, started_at = ?, stopped_at = NULL WHERE id = ?", [proc.pid, nowUtc(), id])
              .then(() => this.event(id, 'started', { port, model: msg.model }, userId)).then(() => resolve(), reject);
          }
        } catch { /* not JSON */ }
      });
      proc.on('exit', (code) => {
        clearTimeout(timer);
        this.live.delete(id);
        fs.rmdirSync(dir, { recursive: true });
        if (live.stopping) return;
        const err = stderr.join('').split(/\r?\n/).filter(Boolean).slice(-6).join('\n') || `exited with code ${code}`;
        exec(this.db, "UPDATE deployments SET status = 'failed', last_error = ?, stopped_at = ? WHERE id = ?", [err.slice(0, 5000), nowUtc(), id])
          .then(() => this.event(id, 'crashed', { code, error: err }, null))
          .then(() => notify(this.db, this.hub, 'error', `Deployment #${id} stopped unexpectedly`, err, `/deployments/${id}`))
          .catch(() => undefined);
        reject(new Error(err));
      });
    });
  }

  async halt(id: number, userId: number | null, reason = 'stopped'): Promise<void> {
    const l = this.live.get(id);
    if (l) {
      l.stopping = true;
      l.proc.kill();
      this.live.delete(id);
    }
    await exec(this.db, "UPDATE deployments SET status = 'stopped', stopped_at = ?, worker_pid = NULL WHERE id = ?", [nowUtc(), id]);
    await this.event(id, reason, null, userId);
  }

  async predict(id: number, inputs: unknown): Promise<any> {
    const l = this.live.get(id);
    if (!l) throw new Error('Deployment is not running');
    const res = await httpJson(l.port, 'POST', '/predict', { inputs });
    if (res.status !== 200) {
      const e = new Error(res.data && res.data.error ? res.data.error : `Inference failed with HTTP ${res.status}`) as Error & { status?: number };
      throw e;
    }
    return res.data;
  }

  async health(id: number): Promise<any> {
    const l = this.live.get(id);
    if (!l) return { status: 'down' };
    try {
      const r = await httpJson(l.port, 'GET', '/health', undefined, 5000);
      return r.data;
    } catch (e) {
      return { status: 'unreachable', error: (e as Error).message };
    }
  }

  /** Every minute: latency/throughput/error metrics and drift checks for live deployments (MON-007 to MON-012). */
  async collect(): Promise<void> {
    const threshold = await getSetting<number>(this.db, 'drift.psiThreshold', 0.2);
    for (const [id, l] of this.live) {
      let stats: any;
      try { stats = (await httpJson(l.port, 'GET', '/stats', undefined, 5000)).data; } catch { continue; }
      if (!stats || !stats.requests) continue;
      const lat: number[] = (stats.latencies_ms || []).slice().sort((a: number, b: number) => a - b);
      const pct = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor((p / 100) * lat.length))] : null);
      await exec(this.db,
        'INSERT INTO inference_metrics (deployment_id, window_start, requests, errors, latency_p50_ms, latency_p95_ms, prediction_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, nowUtc(), stats.requests, stats.errors, pct(50), pct(95), json({ labels: stats.labels || {}, languages: stats.languages || {} })]);
      await this.checkDrift(id, stats, threshold);
    }
  }

  private async checkDrift(id: number, stats: any, threshold: number): Promise<void> {
    const rows = await all<{ prediction_json: string }>(this.db,
      'SELECT prediction_json FROM inference_metrics WHERE deployment_id = ? ORDER BY id DESC LIMIT 1000 OFFSET 1', [id]);
    for (const kind of ['labels', 'languages'] as const) {
      const base: Record<string, number> = {};
      for (const r of rows) {
        const d = parseJson<any>(r.prediction_json, {})[kind] || {};
        for (const k of Object.keys(d)) base[k] = (base[k] || 0) + d[k];
      }
      const cur: Record<string, number> = stats[kind] || {};
      const bn = Object.values(base).reduce((a, b) => a + b, 0);
      const cn = Object.values(cur).reduce((a: number, b: any) => a + Number(b), 0);
      if (bn < 100 || cn < 30) continue; // not enough evidence yet
      const score = psi(base, cur);
      if (score >= threshold) {
        const k = kind === 'labels' ? 'prediction_drift' : 'data_drift';
        await exec(this.db, 'INSERT INTO drift_events (deployment_id, kind, score, threshold, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [id, k, score, threshold, json({ baseline: base, current: cur }), nowUtc()]);
        await notify(this.db, this.hub, 'warning', `Deployment #${id}: ${k.replace('_', ' ')} (PSI ${score.toFixed(2)})`, null, `/deployments/${id}`);
      }
    }
  }
}
