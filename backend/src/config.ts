import path from 'path';
import dotenv from 'dotenv';
import { backendRoot, repoRoot } from './lib/paths';

dotenv.config({ path: path.join(backendRoot(), '.env') });

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  return n;
}

function str(name: string, fallback: string): string {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : raw;
}

export interface Config {
  port: number;
  host: string;
  db: { host: string; port: number; user: string; password: string; database: string };
  session: { idleMinutes: number; maxMinutes: number; cookieName: string; cookieSecure: boolean };
  login: { maxFailures: number; windowMinutes: number };
  bcryptRounds: number;
  storageRoot: string;
  pythonExe: string;
  workerDir: string;
  jobs: { maxCpuJobs: number; maxGpuJobs: number; pollMs: number; gpuEnabled: boolean; vramReserveMb: number };
  uploadMaxMb: number;
  monitorIntervalSec: number;
}

export function loadConfig(): Config {
  return {
    port: int('MARS_PORT', 4000),
    // Bind to loopback by default (SEC-031, SEC-035). LAN exposure is an explicit choice.
    host: str('MARS_HOST', '127.0.0.1'),
    db: {
      host: str('MARS_DB_HOST', '127.0.0.1'),
      port: int('MARS_DB_PORT', 3306),
      user: str('MARS_DB_USER', 'mars'),
      password: str('MARS_DB_PASSWORD', ''),
      database: str('MARS_DB_NAME', 'mars'),
    },
    session: {
      idleMinutes: int('MARS_SESSION_IDLE_MINUTES', 30),
      maxMinutes: int('MARS_SESSION_MAX_MINUTES', 720),
      cookieName: 'mars_session',
      cookieSecure: str('MARS_COOKIE_SECURE', 'false') === 'true',
    },
    login: {
      maxFailures: int('MARS_LOGIN_MAX_FAILURES', 5),
      windowMinutes: int('MARS_LOGIN_WINDOW_MINUTES', 15),
    },
    bcryptRounds: int('MARS_BCRYPT_ROUNDS', 12),
    // Section 59 storage layout lives here. Defaults to <repo>/MARS_STORAGE.
    storageRoot: path.resolve(str('MARS_STORAGE', path.join(repoRoot(), 'MARS_STORAGE'))),
    pythonExe: str('MARS_PYTHON', path.join(repoRoot(), 'ai-engine', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')),
    workerDir: path.join(repoRoot(), 'ai-engine', 'workers'),
    jobs: {
      // Six physical cores: keep two free for the UI, API and database (NFR-001).
      maxCpuJobs: int('MARS_MAX_CPU_JOBS', 2),
      // HRS-015 / section 57: one major GPU job at a time.
      maxGpuJobs: int('MARS_MAX_GPU_JOBS', 1),
      pollMs: int('MARS_JOB_POLL_MS', 1000),
      gpuEnabled: str('MARS_GPU_ENABLED', 'auto') !== 'false',
      vramReserveMb: int('MARS_VRAM_RESERVE_MB', 512),
    },
    uploadMaxMb: int('MARS_UPLOAD_MAX_MB', 4096),
    monitorIntervalSec: int('MARS_MONITOR_INTERVAL_SEC', 15),
  };
}
