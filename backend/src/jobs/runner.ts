import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { Db, nowUtc } from '../db/pool';
import { Config } from '../config';
import { Hub } from '../lib/hub';
import { Storage } from '../lib/storage';
import { all, exec, json, one, parseJson } from '../lib/sql';
import { notify } from '../lib/notify';

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface JobRow {
  id: number;
  type: string;
  status: JobStatus;
  uses_gpu: number;
  params_json: string;
  result_json: string | null;
  progress: number;
  message: string | null;
  error: string | null;
  created_by: number | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface JobContext {
  job: JobRow;
  params: any;
  db: Db;
}

/** Hooks a domain module registers for a job type; they turn worker output into database records. */
export interface JobHandler {
  /** Runs when the worker reports a metric line, e.g. per-epoch training loss. */
  onMetric?(ctx: JobContext, metric: any): Promise<void>;
  /** Runs once the worker succeeds. Throwing here marks the job failed. Return value is merged into result_json. */
  onSuccess?(ctx: JobContext, result: any): Promise<unknown>;
  onFailure?(ctx: JobContext, error: string): Promise<void>;
}

export interface EnqueueOptions {
  userId: number | null;
  usesGpu?: boolean;
  priority?: number;
}

/** Resource snapshot the monitor keeps up to date; used for GPU admission (section 9). */
export interface GpuState { available: boolean; vramFreeMb: number | null }

interface Running { proc: ChildProcess; usesGpu: boolean; cancelled: boolean }

/**
 * AI Orchestrator (SRS section 57). Jobs are rows in `jobs`; this class claims
 * queued rows within the CPU/GPU limits, runs each in its own Python process
 * and records progress, metrics, logs and results.
 */
export class JobRunner {
  private handlers = new Map<string, JobHandler>();
  private running = new Map<number, Running>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  gpu: GpuState = { available: false, vramFreeMb: null };

  constructor(private db: Db, private cfg: Config, private storage: Storage, private hub: Hub) {}

  register(type: string, handler: JobHandler): void {
    this.handlers.set(type, handler);
  }

  async start(): Promise<void> {
    // NFR-016: a restart must not leave jobs stuck as "running". Mark them failed and tell their handlers.
    const orphans = await all<JobRow>(this.db, "SELECT * FROM jobs WHERE status = 'running'");
    for (const job of orphans) {
      await this.finish(job.id, 'failed', null, 'Interrupted: the backend restarted while this job was running');
      await this.callFailure(job, 'Interrupted by backend restart');
    }
    this.timer = setInterval(() => this.tick().catch((e) => console.error('job tick failed', e)), this.cfg.jobs.pollMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    for (const r of this.running.values()) r.proc.kill();
  }

  async enqueue(type: string, params: unknown, opts: EnqueueOptions): Promise<number> {
    const res = await exec(
      this.db,
      `INSERT INTO jobs (type, status, priority, uses_gpu, params_json, progress, created_by, created_at)
       VALUES (?, 'queued', ?, ?, ?, 0, ?, ?)`,
      [type, opts.priority ?? 0, opts.usesGpu ? 1 : 0, json(params), opts.userId, nowUtc()],
    );
    this.owners.set(res.insertId, opts.userId ?? null);
    this.publish(res.insertId, { status: 'queued', type });
    setImmediate(() => this.tick().catch(() => undefined));
    return res.insertId;
  }

  async cancel(id: number): Promise<boolean> {
    const r = this.running.get(id);
    if (r) {
      r.cancelled = true;
      r.proc.kill();
      return true;
    }
    const res = await exec(this.db, "UPDATE jobs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'queued'", [nowUtc(), id]);
    if (res.affectedRows) {
      this.publish(id, { status: 'cancelled' });
      const job = await one<JobRow>(this.db, 'SELECT * FROM jobs WHERE id = ?', [id]);
      if (job) await this.callFailure(job, 'Cancelled');
    }
    return res.affectedRows > 0;
  }

  runningCount(): { cpu: number; gpu: number } {
    let cpu = 0;
    let gpu = 0;
    for (const r of this.running.values()) (r.usesGpu ? gpu++ : cpu++);
    return { cpu, gpu };
  }

  /** Claim and start as many queued jobs as the limits allow. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const queued = await all<JobRow>(this.db, "SELECT * FROM jobs WHERE status = 'queued' ORDER BY priority DESC, id ASC LIMIT 20");
      for (const job of queued) {
        const counts = this.runningCount();
        let useGpu = !!job.uses_gpu;
        if (useGpu) {
          const params = parseJson<any>(job.params_json, {});
          const gpuOk = this.cfg.jobs.gpuEnabled && this.gpu.available &&
            (this.gpu.vramFreeMb === null || this.gpu.vramFreeMb >= this.cfg.jobs.vramReserveMb + (params.vram_required_mb || 0));
          if (!gpuOk) {
            if (params.allow_cpu_fallback === false) continue; // wait for the GPU
            useGpu = false; // HRS-013: CPU fallback
          } else if (counts.gpu >= this.cfg.jobs.maxGpuJobs) {
            continue; // HRS-015: one major GPU job at a time
          }
        }
        if (!useGpu && counts.cpu >= this.cfg.jobs.maxCpuJobs) continue;
        const claimed = await exec(this.db, "UPDATE jobs SET status = 'running', started_at = ?, uses_gpu = ? WHERE id = ? AND status = 'queued'", [nowUtc(), useGpu ? 1 : 0, job.id]);
        if (!claimed.affectedRows) continue;
        this.launch({ ...job, uses_gpu: useGpu ? 1 : 0, status: 'running' });
      }
    } finally {
      this.ticking = false;
    }
  }

  private launch(job: JobRow): void {
    const params = parseJson<any>(job.params_json, {});
    const workDir = this.storage.tempDir(`job-${job.id}`);
    const logRel = `logs/jobs/job-${job.id}.log`;
    const log = fs.createWriteStream(this.storage.abs(logRel), { flags: 'a' });
    log.write(`[${new Date().toISOString()}] start ${job.type} device=${job.uses_gpu ? 'gpu' : 'cpu'}\n`);

    // SEC-014 / SEC-018: a separate process, isolated interpreter (-I), minimal environment,
    // working directory inside storage/temporary. Imported models are never loaded in this Node process.
    const env: NodeJS.ProcessEnv = {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      TEMP: workDir,
      TMP: workDir,
      PYTHONIOENCODING: 'utf-8',
      PYTHONHASHSEED: String(params.seed ?? 0),
      OMP_NUM_THREADS: String(Math.max(1, Math.floor(6 / Math.max(1, this.cfg.jobs.maxCpuJobs)))),
      CUDA_VISIBLE_DEVICES: job.uses_gpu ? '0' : '',
    };
    const proc = spawn(this.cfg.pythonExe, ['-I', '-u', path.join(this.cfg.workerDir, 'run.py')], { cwd: workDir, env, windowsHide: true });
    this.running.set(job.id, { proc, usesGpu: !!job.uses_gpu, cancelled: false });
    this.owners.set(job.id, job.created_by ?? null);
    exec(this.db, 'UPDATE jobs SET worker_pid = ?, log_path = ? WHERE id = ?', [proc.pid ?? null, logRel, job.id]).catch(() => undefined);
    this.publish(job.id, { status: 'running', type: job.type, progress: 0 });

    const request = {
      job_id: job.id,
      type: job.type,
      params,
      device: job.uses_gpu ? 'cuda' : 'cpu',
      storage_root: this.storage.root,
      work_dir: workDir,
    };
    proc.stdin!.end(JSON.stringify(request));

    let result: any = null;
    let workerError: string | null = null;
    let lastProgressWrite = 0;
    const stderrTail: string[] = [];
    const ctx: JobContext = { job, params, db: this.db };
    let chain: Promise<void> = Promise.resolve(); // keep metric writes in order

    readline.createInterface({ input: proc.stdout! }).on('line', (line) => {
      let msg: any;
      try { msg = JSON.parse(line); } catch { log.write(line + '\n'); return; }
      switch (msg.event) {
        case 'progress': {
          const now = Date.now();
          this.publish(job.id, { status: 'running', progress: msg.progress, message: msg.message });
          if (now - lastProgressWrite > 500 || msg.progress >= 1) {
            lastProgressWrite = now;
            exec(this.db, 'UPDATE jobs SET progress = ?, message = ? WHERE id = ?', [Math.max(0, Math.min(1, Number(msg.progress) || 0)), String(msg.message || '').slice(0, 500), job.id]).catch(() => undefined);
          }
          break;
        }
        case 'metric': {
          const h = this.handlers.get(job.type);
          this.publish(job.id, { status: 'running', metric: msg });
          if (h && h.onMetric) chain = chain.then(() => h.onMetric!(ctx, msg)).catch((e) => { log.write(`metric handler error: ${e.message}\n`); });
          break;
        }
        case 'log':
          log.write(`${msg.message}\n`);
          break;
        case 'result':
          result = msg.data;
          break;
        case 'error':
          workerError = String(msg.message || 'Worker error');
          if (msg.traceback) log.write(msg.traceback + '\n');
          break;
        default:
          log.write(line + '\n');
      }
    });
    proc.stderr!.on('data', (d: Buffer) => {
      const text = d.toString('utf8');
      log.write(text);
      stderrTail.push(...text.split(/\r?\n/).filter(Boolean));
      if (stderrTail.length > 20) stderrTail.splice(0, stderrTail.length - 20);
    });

    const done = async (code: number | null, spawnError?: Error) => {
      const r = this.running.get(job.id);
      this.running.delete(job.id);
      await chain;
      log.write(`[${new Date().toISOString()}] exit code=${code}\n`);
      log.end();
      fs.rmdirSync(workDir, { recursive: true });
      try {
        if (r && r.cancelled) {
          await this.finish(job.id, 'cancelled', null, 'Cancelled by user');
          await this.callFailure(job, 'Cancelled');
        } else if (spawnError) {
          const msg = `Could not start the Python worker (${this.cfg.pythonExe}): ${spawnError.message}`;
          await this.finish(job.id, 'failed', null, msg);
          await this.callFailure(job, msg);
        } else if (code === 0 && result !== null && !workerError) {
          const h = this.handlers.get(job.type);
          let extra: unknown = null;
          if (h && h.onSuccess) extra = await h.onSuccess(ctx, result);
          const merged = extra && typeof extra === 'object' ? { ...result, ...(extra as object) } : result;
          await this.finish(job.id, 'succeeded', merged, null);
        } else {
          const msg = workerError || stderrTail.slice(-5).join('\n') || `Worker exited with code ${code}`;
          await this.finish(job.id, 'failed', null, msg);
          await this.callFailure(job, msg);
        }
      } catch (e) {
        const msg = `Recording the result failed: ${(e as Error).message}`;
        await this.finish(job.id, 'failed', result, msg).catch(() => undefined);
        await this.callFailure(job, msg);
      }
      setImmediate(() => this.tick().catch(() => undefined));
    };
    proc.on('error', (e) => { done(null, e).catch(() => undefined); });
    proc.on('exit', (code) => { done(code).catch((e) => console.error(e)); });
  }

  private async callFailure(job: JobRow, error: string): Promise<void> {
    const h = this.handlers.get(job.type);
    if (h && h.onFailure) {
      try { await h.onFailure({ job, params: parseJson(job.params_json, {}), db: this.db }, error); } catch (e) { console.error('onFailure handler failed', e); }
    }
  }

  private async finish(id: number, status: JobStatus, result: unknown, error: string | null): Promise<void> {
    await exec(
      this.db,
      `UPDATE jobs SET status = ?, result_json = ?, error = ?, finished_at = ?, progress = IF(? = 'succeeded', 1, progress) WHERE id = ?`,
      [status, result === null ? null : json(result), error ? error.slice(0, 60000) : null, nowUtc(), status, id],
    );
    const job = await one<JobRow>(this.db, 'SELECT id, type, created_by FROM jobs WHERE id = ?', [id]);
    this.publish(id, { status, error });
    if (status === 'failed' && job) {
      await notify(this.db, this.hub, 'error', `Job #${id} (${job.type}) failed`, error, `/jobs/${id}`).catch(() => undefined);
    }
  }

  /** Job owners, so progress goes only to the owner and to monitoring.read holders (same rule as GET /jobs/:id). */
  private owners = new Map<number, number | null>();

  private publish(id: number, data: Record<string, unknown>): void {
    const send = (owner: number | null) => this.hub.publish({ type: 'job', userId: owner ?? undefined, permission: 'monitoring.read', data: { id, ...data } });
    if (this.owners.has(id)) {
      send(this.owners.get(id) ?? null);
      if (['succeeded', 'failed', 'cancelled'].includes(String(data.status))) this.owners.delete(id);
      return;
    }
    one<{ created_by: number | null }>(this.db, 'SELECT created_by FROM jobs WHERE id = ?', [id])
      .then((j) => { if (j) send(j.created_by); })
      .catch(() => undefined);
  }
}
