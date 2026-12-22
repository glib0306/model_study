/**
 * Create the first SUPER_ADMIN. MARS ships with no default account or password.
 * Usage: npm run create-admin -- <username> "<display name>"
 * The password is read from the MARS_ADMIN_PASSWORD environment variable, so it
 * stays out of shell history and process listings.
 */
import { loadConfig } from '../src/config';
import { createPool, nowUtc, withTransaction } from '../src/db/pool';
import { hashPassword, passwordProblems } from '../src/auth/passwords';
import { audit } from '../src/lib/audit';

async function main(): Promise<void> {
  const [username, displayName] = process.argv.slice(2);
  const password = process.env.MARS_ADMIN_PASSWORD || '';
  if (!username || !displayName) throw new Error('Usage: npm run create-admin -- <username> "<display name>"  (password in MARS_ADMIN_PASSWORD)');
  const name = username.toLowerCase();
  if (!/^[a-z0-9._-]{3,64}$/.test(name)) throw new Error('Username must be 3-64 characters: a-z, 0-9, dot, underscore, hyphen');
  const problems = passwordProblems(password, name);
  if (problems.length) throw new Error(`MARS_ADMIN_PASSWORD ${problems.join('; ')}`);

  const cfg = loadConfig();
  const db = createPool(cfg.db);
  try {
    const hash = await hashPassword(password, cfg.bcryptRounds);
    await withTransaction(db, async (conn) => {
      const [existing] = await conn.query('SELECT id FROM users WHERE username = ?', [name]);
      if ((existing as unknown[]).length) throw new Error(`User "${name}" already exists`);
      const now = nowUtc();
      const [ins] = await conn.query(
        `INSERT INTO users (username, display_name, password_hash, preferred_language, is_active, must_change_password, created_at, updated_at)
         VALUES (?, ?, ?, 'en', 1, 0, ?, ?)`,
        [name, displayName, hash, now, now],
      );
      const id = (ins as { insertId: number }).insertId;
      const [roleRows] = await conn.query("SELECT id FROM roles WHERE code = 'SUPER_ADMIN'");
      const role = (roleRows as Array<{ id: number }>)[0];
      if (!role) throw new Error('SUPER_ADMIN role missing: run npm run migrate first');
      await conn.query('INSERT INTO user_roles (user_id, role_id, assigned_at) VALUES (?, ?, ?)', [id, role.id, now]);
      await audit(conn, { userId: null, action: 'user.create_super_admin', entityType: 'user', entityId: id, details: { username: name, via: 'cli' } });
    });
    console.log(`Created super administrator "${name}".`);
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
