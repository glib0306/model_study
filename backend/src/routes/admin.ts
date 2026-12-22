import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import { z } from 'zod';
import { nowUtc, withTransaction } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { all, exec, idOf, json, one, parseJson } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { discard, receiveUpload, Uploaded } from '../lib/upload';
import { dirSizeBytes } from '../lib/storage';
import { getSetting, setSetting, SETTING_DEFAULTS } from '../services/settings';
import { dumpDatabase } from '../services/backup';

const BACKUP_DIRS = ['models', 'datasets', 'knowledge', 'languages', 'tokenizers', 'experiments', 'checkpoints', 'evaluation', 'packages'];
const CreateBackup = z.object({
  include: z.array(z.enum(BACKUP_DIRS as [string, ...string[]])).default(BACKUP_DIRS),
  database: z.boolean().default(true),
  label: z.string().trim().regex(/^[A-Za-z0-9_-]{0,40}$/).optional(),
});
const PACKAGE_KINDS = ['python-wheel', 'npm-tarball', 'model', 'dataset', 'driver', 'installer', 'other'];

/** Same JSON type as the default, so a typo cannot store a string where a number is read. */
function checkSettingType(key: string, value: unknown): void {
  const def = SETTING_DEFAULTS[key];
  if (def === undefined) throw badRequest(`Unknown setting ${key}`);
  const t = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
  if (t(def) !== t(value)) throw badRequest(`${key} must be a ${t(def)}`);
  if (t(def) === 'object') {
    for (const [k, v] of Object.entries(def as Record<string, unknown>)) {
      if (t((value as any)[k]) !== t(v)) throw badRequest(`${key}.${k} must be a ${t(v)}`);
    }
  }
}

export function adminRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const settingsPerm = requirePermission('settings.manage');
  const backups = requirePermission('backups.manage');
  const packages = requirePermission('packages.manage');

  // ------------------------------------------------------------------ settings (ADMIN-004)
  r.get('/settings', settingsPerm, ah(async (_req, res) => {
    const rows = await all<any>(db, 'SELECT s.*, u.username FROM system_settings s LEFT JOIN users u ON u.id = s.updated_by');
    const stored = new Map(rows.map((x) => [x.setting_key, x]));
    res.json({
      settings: Object.keys(SETTING_DEFAULTS).map((key) => {
        const row = stored.get(key);
        return { key, value: row ? parseJson(row.value_json, null) : SETTING_DEFAULTS[key], default: SETTING_DEFAULTS[key], updatedBy: row ? row.username : null, updatedAt: row ? row.updated_at : null };
      }),
      runtime: { storageRoot: s.storage.root, pythonExe: s.cfg.pythonExe, maxCpuJobs: s.cfg.jobs.maxCpuJobs, maxGpuJobs: s.cfg.jobs.maxGpuJobs,
        gpuEnabled: s.cfg.jobs.gpuEnabled, vramReserveMb: s.cfg.jobs.vramReserveMb, uploadMaxMb: s.cfg.uploadMaxMb, note: 'Runtime values come from backend/.env and need a restart to change.' },
    });
  }));

  r.put('/settings/:key', settingsPerm, ah(async (req, res) => {
    const key = req.params.key;
    const b = z.object({ value: z.unknown() }).parse(req.body);
    checkSettingType(key, b.value);
    const before = await getSetting(db, key, null);
    await setSetting(db, key, b.value, req.user!.userId);
    await audit(db, { userId: req.user!.userId, action: 'settings.update', entityType: 'setting', details: { key, before, after: b.value }, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------------ storage overview
  r.get('/storage', settingsPerm, ah(async (_req, res) => {
    const dirs = ['models', 'datasets', 'knowledge', 'languages', 'tokenizers', 'checkpoints', 'evaluation', 'experiments', 'packages', 'backups', 'logs', 'temporary'];
    res.json({ root: s.storage.root, dirs: dirs.map((d) => ({ dir: d, bytes: fs.existsSync(s.storage.abs(d)) ? dirSizeBytes(s.storage.abs(d)) : 0 })) });
  }));

  r.post('/storage/clean-temporary', settingsPerm, ah(async (req, res) => {
    // Only entries older than a day, so running jobs keep their scratch space.
    const dir = s.storage.abs('temporary');
    const cutoff = Date.now() - 24 * 3600 * 1000;
    let removed = 0;
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) {
          if (fs.statSync(p).isDirectory()) fs.rmdirSync(p, { recursive: true }); else { fs.chmodSync(p, 0o666); fs.unlinkSync(p); }
          removed++;
        }
      } catch { /* in use */ }
    }
    await audit(db, { userId: req.user!.userId, action: 'storage.clean_temporary', details: { removed }, ip: clientIp(req) });
    res.json({ removed });
  }));

  // ------------------------------------------------------------------ backups (section 77)
  r.get('/backups', backups, ah(async (_req, res) => {
    const rows = await all<any>(db, 'SELECT b.*, u.username FROM backup_history b LEFT JOIN users u ON u.id = b.created_by ORDER BY b.id DESC LIMIT 200');
    res.json({ backups: rows.map((b) => ({ ...b, details: parseJson(b.details_json, null), details_json: undefined })) });
  }));

  r.post('/backups', backups, ah(async (req, res) => {
    const b = CreateBackup.parse(req.body || {});
    if (!b.include.length && !b.database) throw badRequest('Choose something to back up');
    const busy = await one(db, "SELECT id FROM backup_history WHERE status IN ('running', 'verifying')");
    if (busy) throw conflict('Another backup is still running');
    const ins = await exec(db, "INSERT INTO backup_history (kind, status, details_json, created_by, created_at) VALUES (?, 'running', ?, ?, ?)",
      [b.database ? (b.include.length ? 'full' : 'database') : 'files', json({ include: b.include, database: b.database }), req.user!.userId, nowUtc()]);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
    const name = `mars-backup-${ins.insertId}-${stamp}${b.label ? `-${b.label}` : ''}`;
    let dumpRel: string | undefined;
    if (b.database) {
      // Consistent enough for a single-node system: the dump is taken before files are archived.
      const dir = s.storage.tempDir(`dbdump-${ins.insertId}`);
      await dumpDatabase(s, dir);
      dumpRel = s.storage.rel(dir);
    }
    const jobId = await s.jobs.enqueue('backup.create', { backup_id: ins.insertId, name, include: b.include, db_dump_rel: dumpRel, created_at: new Date().toISOString() },
      { userId: req.user!.userId, priority: 1 });
    await exec(db, 'UPDATE backup_history SET job_id = ? WHERE id = ?', [jobId, ins.insertId]);
    await audit(db, { userId: req.user!.userId, action: 'backup.create', entityType: 'backup', entityId: ins.insertId, details: b, ip: clientIp(req) });
    res.status(202).json({ id: ins.insertId, jobId, name });
  }));

  async function backupRow(id: number) {
    const b = await one<any>(db, 'SELECT * FROM backup_history WHERE id = ?', [id]);
    if (!b) throw notFound('Backup');
    if (!b.rel_path) throw conflict('This backup has no archive');
    return b;
  }

  r.post('/backups/:id/verify', backups, ah(async (req, res) => {
    const b = await backupRow(idOf(req.params.id));
    await exec(db, "UPDATE backup_history SET status = 'verifying' WHERE id = ?", [b.id]);
    const jobId = await s.jobs.enqueue('backup.verify', { backup_id: b.id, rel_path: b.rel_path, sha256: b.sha256 }, { userId: req.user!.userId, priority: 1 });
    res.status(202).json({ jobId });
  }));

  // BACKUP-010: restore into a scratch database and compare row counts; the live database is untouched.
  r.post('/backups/:id/recovery-test', backups, ah(async (req, res) => {
    const b = await backupRow(idOf(req.params.id));
    if (b.status !== 'verified') throw conflict('Verify the backup before testing recovery');
    const target = (process.env.MARS_RESTORE_TEST_DB || 'mars_restore_test').replace(/[^A-Za-z0-9_]/g, '');
    if (target === s.cfg.db.database) throw new HttpError(500, 'config', 'MARS_RESTORE_TEST_DB must differ from the live database');
    const jobId = await s.jobs.enqueue('backup.extract', { backup_id: b.id, rel_path: b.rel_path, target: 'staging', target_database: target }, { userId: req.user!.userId, priority: 1 });
    await audit(db, { userId: req.user!.userId, action: 'backup.recovery_test', entityType: 'backup', entityId: b.id, details: { target }, ip: clientIp(req) });
    res.status(202).json({ jobId, targetDatabase: target });
  }));

  r.get('/backups/:id/download', backups, ah(async (req, res) => {
    const b = await backupRow(idOf(req.params.id));
    const p = s.storage.abs(b.rel_path);
    if (!fs.existsSync(p)) throw new HttpError(410, 'file_missing', 'Archive is missing');
    await audit(db, { userId: req.user!.userId, action: 'backup.download', entityType: 'backup', entityId: b.id, ip: clientIp(req) });
    res.download(p, path.basename(p));
  }));

  // ------------------------------------------------------------------ offline packages (section 78)
  r.get('/packages', packages, ah(async (_req, res) => {
    const rows = await all<any>(db, 'SELECT p.*, u.username FROM package_registry p LEFT JOIN users u ON u.id = p.imported_by ORDER BY p.imported_at DESC');
    res.json({ packages: rows.map((p) => ({ ...p, verified: !!p.verified, verification: parseJson(p.verification_json, null), verification_json: undefined })) });
  }));

  r.post('/packages', packages, ah(async (req, res) => {
    const q = (k: string) => (typeof req.query[k] === 'string' ? String(req.query[k]).trim() : '');
    const name = q('name');
    const version = q('version');
    const kind = q('kind') || 'other';
    const expected = q('sha256').toLowerCase();
    if (!/^[A-Za-z0-9._+-]{1,191}$/.test(name)) throw badRequest('name is required (letters, digits, . _ + -)');
    if (!/^[A-Za-z0-9._+-]{1,64}$/.test(version)) throw badRequest('version is required');
    if (!PACKAGE_KINDS.includes(kind)) throw badRequest(`kind must be one of ${PACKAGE_KINDS.join(', ')}`);
    if (expected && !/^[0-9a-f]{64}$/.test(expected)) throw badRequest('sha256 must be 64 hex characters');
    if (await one(db, 'SELECT id FROM package_registry WHERE name = ? AND version = ?', [name, version])) throw conflict('This package version is already registered');
    let up: Uploaded | null = null;
    try {
      up = await receiveUpload(req, s.storage, s.cfg.uploadMaxMb * 1048576);
      const verified = expected ? up.sha256 === expected : false;
      if (expected && !verified) throw new HttpError(422, 'checksum_mismatch', `SHA-256 mismatch: expected ${expected}, got ${up.sha256}. The file was not stored.`);
      const u = up;
      const id = await withTransaction(db, async (tx) => {
        const stored = await s.storage.adopt(u.tmpPath, `packages/${kind}`, `${name}-${version}-${u.fileName}`);
        const ins = await exec(tx, `INSERT INTO package_registry (name, version, kind, rel_path, size_bytes, sha256, verified, verification_json, imported_by, imported_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [name, version, kind, stored.relPath, stored.size, stored.sha256, verified ? 1 : 0,
          json({ expected_sha256: expected || null, method: expected ? 'sha256-match' : 'none (no checksum supplied)' }), req.user!.userId, nowUtc()]);
        return ins.insertId;
      });
      up = null;
      await audit(db, { userId: req.user!.userId, action: 'package.import', entityType: 'package', entityId: id, details: { name, version, kind, sha256: u.sha256, verified }, ip: clientIp(req) });
      res.status(201).json({ id, sha256: u.sha256, verified });
    } finally {
      discard(up);
    }
  }));

  r.post('/packages/:id/verify', packages, ah(async (req, res) => {
    const p = await one<any>(db, 'SELECT * FROM package_registry WHERE id = ?', [idOf(req.params.id)]);
    if (!p) throw notFound('Package');
    const b = z.object({ sha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional() }).parse(req.body || {});
    const { sha256File } = await import('../lib/storage');
    const actual = await sha256File(s.storage.abs(p.rel_path));
    const expected = (b.sha256 || parseJson<any>(p.verification_json, {}).expected_sha256 || p.sha256).toLowerCase();
    const ok = actual === expected && actual === p.sha256;
    await exec(db, 'UPDATE package_registry SET verified = ?, verification_json = ? WHERE id = ?', [ok ? 1 : 0, json({ expected_sha256: expected, actual_sha256: actual, checked_at: new Date().toISOString() }), p.id]);
    res.json({ ok, actual, expected });
  }));

  return r;
}
