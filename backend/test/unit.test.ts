import { splitStatements } from '../src/db/migrate';
import { passwordProblems, hashPassword, verifyPassword } from '../src/auth/passwords';
import { hashToken, newToken } from '../src/auth/sessions';
import { ALL_PERMISSIONS, DEFAULT_ROLES, PERMISSIONS, ROLE_CODES } from '../src/auth/catalog';
import fs from 'fs';
import path from 'path';

describe('splitStatements', () => {
  it('drops comment lines and splits on line-ending semicolons', () => {
    const sql = '-- header\nCREATE TABLE a (x INT);\n\n-- note\nCREATE TABLE b (\n  y VARCHAR(10) DEFAULT \'a;b\'\n);\n';
    expect(splitStatements(sql)).toEqual(['CREATE TABLE a (x INT)', "CREATE TABLE b (\n  y VARCHAR(10) DEFAULT 'a;b'\n)"]);
  });

  it('parses every shipped migration into CREATE statements', () => {
    const dir = path.join(__dirname, '..', 'migrations');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql'))) {
      const stmts = splitStatements(fs.readFileSync(path.join(dir, f), 'utf8'));
      expect(stmts.length).toBeGreaterThan(0);
      for (const s of stmts) expect(s).toMatch(/^(CREATE|ALTER|INSERT|DROP|UPDATE)\b/);
    }
  });

  it('keeps migrations inside the MySQL 5.6.3 feature set', () => {
    const dir = path.join(__dirname, '..', 'migrations');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql'))) {
      const sql = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
      expect(sql).not.toMatch(/\bJSON\b/);                          // 5.7.8+
      expect(sql).not.toMatch(/DEFAULT\s+CURRENT_TIMESTAMP/i);      // DATETIME default: 5.6.5+
      expect(sql).not.toMatch(/DATETIME\(\d\)/i);                   // fractional seconds: 5.6.4+
      // Every indexed utf8mb4 VARCHAR must fit InnoDB's 767-byte key prefix: 191 chars x 4 bytes.
      for (const table of sql.split(/CREATE TABLE/i).slice(1)) {
        const lengths = new Map<string, number>();
        const colRe = /^\s*(\w+)\s+VARCHAR\((\d+)\)/gim;
        let m: RegExpExecArray | null;
        while ((m = colRe.exec(table))) lengths.set(m[1], Number(m[2]));
        const keyRe = /(?:PRIMARY KEY|UNIQUE KEY \w+|KEY \w+)\s*\(([^)]*)\)/g;
        while ((m = keyRe.exec(table))) {
          for (const col of m[1].split(',').map((c) => c.trim())) {
            expect([col, lengths.get(col) ?? 0]).toEqual([col, Math.min(lengths.get(col) ?? 0, 191)]);
          }
        }
      }
    }
  });
});

describe('password policy', () => {
  it('accepts a strong password', () => {
    expect(passwordProblems('Tr0ub4dor&3x', 'alice')).toEqual([]);
  });
  it('rejects short, single-class and username-containing passwords', () => {
    expect(passwordProblems('Ab1!', 'x').join()).toMatch(/at least 10/);
    expect(passwordProblems('aaaaaaaaaaaa', 'x').join()).toMatch(/three of/);
    expect(passwordProblems('Alice-2026-Pass', 'alice').join()).toMatch(/username/);
  });
  it('rejects passwords over bcrypt\'s 72-byte limit, counting UTF-8 bytes', () => {
    expect(passwordProblems('Aa1!' + '한'.repeat(23), 'x').join()).toMatch(/72 bytes/);
  });
  it('hashes and verifies', async () => {
    const h = await hashPassword('Correct-Horse-9', 4);
    expect(await verifyPassword('Correct-Horse-9', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
  });
});

describe('session tokens', () => {
  it('are 64 hex chars and stored only as a different hash', () => {
    const t = newToken();
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).not.toEqual(t);
    expect(newToken()).not.toEqual(t);
  });
});

describe('role catalog', () => {
  it('defines the eleven default roles from SRS section 19', () => {
    expect(ROLE_CODES.sort()).toEqual([
      'AI_ENGINEER', 'DATA_ANNOTATOR', 'DATA_MANAGER', 'DATA_SCIENTIST', 'DEPLOYMENT_MANAGER',
      'ML_ENGINEER', 'MODEL_EVALUATOR', 'RESEARCHER', 'SUPER_ADMIN', 'SYSTEM_ADMIN', 'VIEWER',
    ]);
  });
  it('grants only permissions that exist', () => {
    for (const role of Object.values(DEFAULT_ROLES)) {
      for (const p of role.permissions) expect(PERMISSIONS).toHaveProperty([p]);
    }
  });
  it('gives SUPER_ADMIN everything and VIEWER nothing that writes', () => {
    expect(DEFAULT_ROLES.SUPER_ADMIN.permissions).toEqual(ALL_PERMISSIONS);
    for (const p of DEFAULT_ROLES.VIEWER.permissions) expect(p).toMatch(/\.read$/);
  });
  it('separates deployment approval from model building (SEC-009)', () => {
    expect(DEFAULT_ROLES.AI_ENGINEER.permissions).not.toContain('deployments.approve');
    expect(DEFAULT_ROLES.DEPLOYMENT_MANAGER.permissions).toContain('deployments.approve');
  });
});
