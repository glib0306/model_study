import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';
import { Services } from './context';
import { all } from '../lib/sql';
import { runMigrations } from '../db/migrate';

const pad = (n: number) => String(n).padStart(2, '0');
const sqlDate = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;

/** Export every table to JSONL (BACKUP-001, BACKUP-005, BACKUP-006). Large binaries are files, not rows (DB-014). */
export async function dumpDatabase(s: Services, dir: string): Promise<Record<string, number>> {
  fs.mkdirSync(dir, { recursive: true });
  const tables = (await all<Record<string, string>>(s.db, 'SHOW TABLES')).map((r) => Object.values(r)[0]);
  const counts: Record<string, number> = {};
  for (const t of tables) {
    const rows = await all<Record<string, unknown>>(s.db, `SELECT * FROM \`${t}\``);
    // Convert dates first: JSON.stringify calls Date.toJSON before any replacer sees the value.
    const lines = rows.map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? sqlDate(v) : v]))));
    fs.writeFileSync(path.join(dir, `${t}.jsonl`), lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
    counts[t] = rows.length;
  }
  fs.writeFileSync(path.join(dir, '_counts.json'), JSON.stringify(counts));
  return counts;
}

/**
 * Load a dump into a separate database and compare row counts (BACKUP-010,
 * section 77). The live database is never touched here; scripts/restore-backup
 * performs a real restore after explicit confirmation.
 */
export async function importDatabaseDump(s: { cfg: Pick<Services['cfg'], 'db'> }, dir: string, target: string): Promise<{ ok: boolean; database: string; tables: Record<string, { expected: number; restored: number }>; error?: string }> {
  if (!/^[A-Za-z0-9_]+$/.test(target)) throw new Error('Invalid target database name');
  const c = s.cfg.db;
  const admin = await mysql.createConnection({ host: c.host, port: c.port, user: c.user, password: c.password });
  const report: Record<string, { expected: number; restored: number }> = {};
  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${target}\``);
    await admin.query(`CREATE DATABASE \`${target}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await admin.end();
  }
  const pool = mysql.createPool({ host: c.host, port: c.port, user: c.user, password: c.password, database: target, charset: 'utf8mb4_unicode_ci', timezone: 'Z', connectionLimit: 2 });
  try {
    await runMigrations(pool);
    const counts = JSON.parse(fs.readFileSync(path.join(dir, '_counts.json'), 'utf8')) as Record<string, number>;
    const conn = await pool.getConnection();
    try {
      await conn.query('SET FOREIGN_KEY_CHECKS = 0');
      for (const [table, expected] of Object.entries(counts)) {
        if (table === 'schema_migrations') { report[table] = { expected, restored: expected }; continue; }
        await conn.query(`DELETE FROM \`${table}\``);
        const file = path.join(dir, `${table}.jsonl`);
        const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
        for (let i = 0; i < rows.length; i += 200) {
          const batch = rows.slice(i, i + 200);
          const cols = Object.keys(batch[0]);
          await conn.query(`INSERT INTO \`${table}\` (${cols.map((k) => `\`${k}\``).join(', ')}) VALUES ?`, [batch.map((r) => cols.map((k) => r[k]))]);
        }
        const [cnt] = await conn.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
        report[table] = { expected, restored: Number((cnt as any)[0].n) };
      }
      await conn.query('SET FOREIGN_KEY_CHECKS = 1');
    } finally {
      conn.release();
    }
    const ok = Object.values(report).every((t) => t.expected === t.restored);
    return { ok, database: target, tables: report };
  } catch (e) {
    return { ok: false, database: target, tables: report, error: (e as Error).message };
  } finally {
    await pool.end();
  }
}
