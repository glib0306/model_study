import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Db, nowUtc } from './pool';
import { backendRoot } from '../lib/paths';
import { DEFAULT_ROLES, PERMISSIONS, RoleCode } from '../auth/catalog';

export const MIGRATIONS_DIR = path.join(backendRoot(), 'migrations');

/**
 * Split a migration file into statements. Migrations are plain DDL/DML with
 * no stored procedures, so a semicolon at the end of a line ends a statement.
 */
export function splitStatements(sql: string): string[] {
  const withoutComments = sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  return withoutComments
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export interface MigrationResult { applied: string[]; skipped: string[] }

/**
 * Apply pending migrations in file-name order (DB-011). MySQL commits DDL
 * implicitly, so a failed migration can leave partial changes: the error says
 * which file and statement failed, and nothing after it runs.
 */
export async function runMigrations(db: Db, dir = MIGRATIONS_DIR, log: (m: string) => void = () => undefined): Promise<MigrationResult> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(191) NOT NULL,
    checksum CHAR(64) NOT NULL,
    applied_at DATETIME NOT NULL,
    PRIMARY KEY (name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [rows] = await db.query('SELECT name, checksum FROM schema_migrations');
  const applied = new Map((rows as Array<{ name: string; checksum: string }>).map((r) => [r.name, r.checksum]));

  const files = fs.readdirSync(dir).filter((f) => /^\d{3}_[\w-]+\.sql$/.test(f)).sort();
  const result: MigrationResult = { applied: [], skipped: [] };

  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const checksum = crypto.createHash('sha256').update(sql).digest('hex');
    const previous = applied.get(file);
    if (previous) {
      if (previous !== checksum) {
        throw new Error(`Migration ${file} was changed after it was applied. Add a new migration instead of editing it.`);
      }
      result.skipped.push(file);
      continue;
    }
    const statements = splitStatements(sql);
    for (let i = 0; i < statements.length; i++) {
      try {
        await db.query(statements[i]);
      } catch (err) {
        throw new Error(`Migration ${file}, statement ${i + 1} failed: ${(err as Error).message}`);
      }
    }
    await db.query('INSERT INTO schema_migrations (name, checksum, applied_at) VALUES (?, ?, ?)', [file, checksum, nowUtc()]);
    log(`applied ${file}`);
    result.applied.push(file);
  }
  return result;
}

/**
 * Bring permissions and default roles in line with the catalog. Adds missing
 * permissions and roles, and grants each default role its catalog permissions.
 * Grants an administrator added by hand are kept; SUPER_ADMIN always gets everything.
 */
export async function syncCatalog(db: Db): Promise<void> {
  const now = nowUtc();
  for (const [code, p] of Object.entries(PERMISSIONS)) {
    await db.query(
      'INSERT INTO permissions (code, module, description) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE module = VALUES(module), description = VALUES(description)',
      [code, p.module, p.description],
    );
  }
  for (const [code, role] of Object.entries(DEFAULT_ROLES) as Array<[RoleCode, typeof DEFAULT_ROLES[RoleCode]]>) {
    await db.query(
      'INSERT INTO roles (code, name, description, is_system, created_at) VALUES (?, ?, ?, 1, ?) ON DUPLICATE KEY UPDATE is_system = 1',
      [code, role.name, role.description, now],
    );
    if (role.permissions.length === 0) continue;
    await db.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id)
       SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN (?) WHERE r.code = ?`,
      [role.permissions, code],
    );
  }
}
