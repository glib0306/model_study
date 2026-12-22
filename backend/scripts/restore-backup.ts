/**
 * Restore a MARS backup archive into the live system (section 77, BACKUP-007..BACKUP-009).
 *
 * Usage (backend stopped):
 *   npm run restore-backup -- <path-to-backup.zip> [--database] [--files] [--overwrite-files] --yes
 *
 *   --database         replace the live database with the archive's dump (drops and recreates it)
 *   --files            copy archived storage files that are missing from MARS_STORAGE
 *   --overwrite-files  with --files, also replace files that already exist
 *   --yes              required: confirms that you stopped the backend and want to proceed
 *
 * Every archive entry is checked against manifest.json before anything is changed.
 * Test first with the Recovery test button on the Backups page, which restores into
 * a scratch database and leaves the live one alone.
 */
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { loadConfig } from '../src/config';
import { importDatabaseDump } from '../src/services/backup';

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function backendIsUp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/v1/health', timeout: 2000 }, (res) => { res.resume(); resolve(true); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function walk(dir: string, out: string[] = []): string[] {
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n);
    if (fs.statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const archive = args.find((a) => !a.startsWith('--'));
  const flag = (f: string) => args.includes(f);
  if (!archive) throw new Error('Usage: npm run restore-backup -- <backup.zip> [--database] [--files] [--overwrite-files] --yes');
  if (!flag('--database') && !flag('--files')) throw new Error('Choose what to restore: --database, --files, or both');
  if (!flag('--yes')) throw new Error('Add --yes to confirm. Stop the backend first; this changes live data.');
  const zip = path.resolve(archive);
  if (!fs.existsSync(zip)) throw new Error(`Not found: ${zip}`);

  const cfg = loadConfig();
  if (await backendIsUp(cfg.port)) throw new Error(`The backend is still answering on port ${cfg.port}. Stop it before restoring.`);

  // Python's zipfile refuses absolute paths and '..' entries, so extraction stays inside the staging folder.
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'mars-restore-'));
  try {
    console.log(`Extracting to ${staging} ...`);
    const r = spawnSync(cfg.pythonExe, ['-I', '-m', 'zipfile', '-e', zip, staging], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('Extraction failed');

    const manifest = JSON.parse(fs.readFileSync(path.join(staging, 'manifest.json'), 'utf8')) as { name: string; files: Record<string, { sha256: string }> };
    console.log(`Checking ${Object.keys(manifest.files).length} entries of ${manifest.name} ...`);
    const bad = Object.entries(manifest.files).filter(([arc, info]) => {
      const p = path.join(staging, ...arc.split('/'));
      return !fs.existsSync(p) || sha256(p) !== info.sha256;
    });
    if (bad.length) throw new Error(`Archive is damaged: ${bad.length} entries fail the manifest check (first: ${bad[0][0]}). Nothing was changed.`);

    if (flag('--database')) {
      const dumpDir = path.join(staging, 'database');
      if (!fs.existsSync(path.join(dumpDir, '_counts.json'))) throw new Error('This archive has no database dump');
      console.log(`Restoring database ${cfg.db.database} ...`);
      const report = await importDatabaseDump({ cfg }, dumpDir, cfg.db.database);
      const wrong = Object.entries(report.tables).filter(([, t]) => t.expected !== t.restored);
      if (!report.ok) throw new Error(`Database restore failed: ${report.error || wrong.map(([t, c]) => `${t} ${c.restored}/${c.expected}`).join(', ')}`);
      console.log(`Database restored: ${Object.keys(report.tables).length} tables, row counts match.`);
    }

    if (flag('--files')) {
      const src = path.join(staging, 'storage');
      let copied = 0;
      let kept = 0;
      if (fs.existsSync(src)) {
        for (const f of walk(src)) {
          const rel = path.relative(src, f);
          const dst = path.join(cfg.storageRoot, rel);
          if (fs.existsSync(dst) && !flag('--overwrite-files')) { kept++; continue; }
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(f, dst);
          copied++;
        }
      }
      console.log(`Files: ${copied} copied, ${kept} already present and kept.`);
    }
    console.log('Done. Start the backend and check the dashboard.');
  } finally {
    fs.rmdirSync(staging, { recursive: true });
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
