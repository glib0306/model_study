import { ChildProcess, spawn } from 'child_process';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { Db, nowUtc } from '../db/pool';
import { Config } from '../config';
import { Hub } from '../lib/hub';
import { Storage } from '../lib/storage';
import { exec } from '../lib/sql';
import { notify } from '../lib/notify';
import { JobRunner } from '../jobs/runner';
import { getSetting } from './settings';

export interface Sample {
  time: number;
  cpu_percent: number | null;
  cpu_per_core?: number[];
  cpu_temp_c?: number | null;
  ram_used_mb: number | null;
  ram_total_mb: number | null;
  disk_free_gb: number | null;
  disk_total_gb?: number | null;
  disk_read_mb_s?: number | null;
  disk_write_mb_s?: number | null;
  gpu: null | { name?: string; util_percent?: number | null; vram_used_mb?: number | null; vram_total_mb?: number | null; temp_c?: number | null; driver?: string; error?: string };
  running_jobs?: { cpu: number; gpu: number };
  source: 'worker' | 'node';
}

export const DEFAULT_ALERTS = { cpuPercent: 95, ramPercent: 90, diskFreeGb: 20, gpuTempC: 85, vramPercent: 95 };

/**
 * Hardware monitor (section 9, MON-001 to MON-005, MON-013, MON-014).
 * Uses the Python sampler for disk, per-core and GPU figures; falls back to
 * Node's os module for CPU and RAM if Python is unavailable.
 */
export class MonitorService {
  private proc: ChildProcess | null = null;
  private fallbackTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private lastCpu = os.cpus();
  private alertState = new Map<string, number>();
  latest: Sample | null = null;
  recent: Sample[] = [];

  constructor(private db: Db, private cfg: Config, private storage: Storage, private hub: Hub, private jobs: JobRunner) {}

  start(): void {
    this.stopped = false;
    this.spawnSampler();
  }

  stop(): void {
    this.stopped = true;
    if (this.proc) this.proc.kill();
    if (this.fallbackTimer) clearInterval(this.fallbackTimer);
  }

  private spawnSampler(): void {
    const script = path.join(this.cfg.workerDir, 'monitor.py');
    const proc = spawn(this.cfg.pythonExe, ['-I', '-u', script, this.storage.root, String(this.cfg.monitorIntervalSec)], { windowsHide: true, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } });
    this.proc = proc;
    readline.createInterface({ input: proc.stdout! }).on('line', (line) => {
      try { this.ingest({ ...JSON.parse(line), source: 'worker' }).catch((e) => console.error('monitor ingest', e)); } catch { /* ignore */ }
    });
    proc.stderr!.on('data', () => undefined);
    proc.on('error', () => this.useFallback());
    proc.on('exit', () => {
      this.proc = null;
      if (!this.stopped) setTimeout(() => this.spawnSampler(), 10000);
    });
  }

  /** CPU and RAM from Node when the Python sampler cannot run. */
  private useFallback(): void {
    if (this.fallbackTimer) return;
    this.fallbackTimer = setInterval(() => {
      const now = os.cpus();
      const per = now.map((c, i) => {
        const a = this.lastCpu[i] ? this.lastCpu[i].times : c.times;
        const idle = c.times.idle - a.idle;
        const total = Object.keys(c.times).reduce((s, k) => s + ((c.times as any)[k] - (a as any)[k]), 0);
        return total > 0 ? 100 * (1 - idle / total) : 0;
      });
      this.lastCpu = now;
      this.ingest({
        time: Date.now() / 1000, cpu_percent: per.reduce((a, b) => a + b, 0) / per.length, cpu_per_core: per,
        ram_used_mb: (os.totalmem() - os.freemem()) / 1048576, ram_total_mb: os.totalmem() / 1048576,
        disk_free_gb: null, gpu: null, source: 'node',
      }).catch(() => undefined);
    }, this.cfg.monitorIntervalSec * 1000);
  }

  private async ingest(s: Sample): Promise<void> {
    s.running_jobs = this.jobs.runningCount();
    this.latest = s;
    this.recent.push(s);
    if (this.recent.length > 240) this.recent.shift();
    const g = s.gpu && !s.gpu.error ? s.gpu : null;
    this.jobs.gpu = {
      available: !!(g && g.vram_total_mb),
      vramFreeMb: g && g.vram_total_mb != null && g.vram_used_mb != null ? g.vram_total_mb - g.vram_used_mb : null,
    };
    this.hub.publish({ type: 'monitor', permission: 'monitoring.read', data: s });
    await exec(this.db,
      `INSERT INTO monitoring_metrics (sampled_at, cpu_percent, ram_used_mb, ram_total_mb, gpu_percent, vram_used_mb, vram_total_mb, gpu_temp_c, disk_free_gb, running_jobs)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [nowUtc(), s.cpu_percent, s.ram_used_mb, s.ram_total_mb, g ? g.util_percent : null, g ? g.vram_used_mb : null, g ? g.vram_total_mb : null,
        g ? g.temp_c : null, s.disk_free_gb, s.running_jobs.cpu + s.running_jobs.gpu]);
    await this.checkAlerts(s);
  }

  private async checkAlerts(s: Sample): Promise<void> {
    const t = { ...DEFAULT_ALERTS, ...(await getSetting<Partial<typeof DEFAULT_ALERTS>>(this.db, 'monitoring.alerts', {})) };
    const g = s.gpu && !s.gpu.error ? s.gpu : null;
    const checks: Array<[string, boolean, string]> = [
      ['cpu', s.cpu_percent != null && s.cpu_percent >= t.cpuPercent, `CPU at ${Math.round(s.cpu_percent || 0)}%`],
      ['ram', s.ram_total_mb != null && s.ram_used_mb != null && (100 * s.ram_used_mb) / s.ram_total_mb >= t.ramPercent, `RAM at ${Math.round((100 * (s.ram_used_mb || 0)) / (s.ram_total_mb || 1))}%`],
      ['disk', s.disk_free_gb != null && s.disk_free_gb < t.diskFreeGb, `Only ${Math.round((s.disk_free_gb || 0) * 10) / 10} GB free on the storage drive`],
      ['gpu_temp', !!(g && g.temp_c != null && g.temp_c >= t.gpuTempC), `GPU at ${g && g.temp_c} C`],
      ['vram', !!(g && g.vram_total_mb && g.vram_used_mb != null && (100 * g.vram_used_mb) / g.vram_total_mb >= t.vramPercent), 'GPU memory nearly full'],
    ];
    const now = Date.now();
    for (const [key, firing, msg] of checks) {
      if (!firing) continue;
      const last = this.alertState.get(key) || 0;
      if (now - last < 15 * 60000) continue; // at most one alert per kind every 15 minutes
      this.alertState.set(key, now);
      await notify(this.db, this.hub, 'warning', `Resource alert: ${msg}`, null, '/monitoring');
    }
  }
}
