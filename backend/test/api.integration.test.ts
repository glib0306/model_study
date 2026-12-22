/**
 * End-to-end API tests against a real MySQL server. Skipped unless MARS_TEST_DB
 * is set to a connection URL for a server where the test may create and drop
 * the database "mars_test", e.g. MARS_TEST_DB=mysql://root:pw@127.0.0.1:3306
 */
import mysql from 'mysql2/promise';
import request from 'supertest';
import { createApp } from '../src/app';
import { Config, loadConfig } from '../src/config';
import { createPool, Db } from '../src/db/pool';
import { runMigrations, syncCatalog } from '../src/db/migrate';
import { hashPassword } from '../src/auth/passwords';

const url = process.env.MARS_TEST_DB;
const d = url ? describe : describe.skip;
jest.setTimeout(60000);

d('API against MySQL', () => {
  let db: Db;
  let cfg: Config;
  let app: ReturnType<typeof createApp>;
  const ADMIN_PW = 'Admin-Pass-2026';

  beforeAll(async () => {
    const u = new URL(url!);
    const root = await mysql.createConnection({ host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) });
    await root.query('DROP DATABASE IF EXISTS mars_test');
    await root.query('CREATE DATABASE mars_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    await root.end();

    cfg = loadConfig();
    cfg.db = { host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: 'mars_test' };
    cfg.bcryptRounds = 4;
    cfg.login = { maxFailures: 3, windowMinutes: 15 };
    db = createPool(cfg.db);
    const first = await runMigrations(db);
    expect(first.applied).toContain('001_security_core.sql');
    expect((await runMigrations(db)).applied).toEqual([]); // second run is a no-op
    await syncCatalog(db);
    await syncCatalog(db); // idempotent

    const now = new Date();
    const [ins] = await db.query(
      "INSERT INTO users (username, display_name, password_hash, created_at, updated_at) VALUES ('root', 'Root', ?, ?, ?)",
      [await hashPassword(ADMIN_PW, 4), now, now],
    );
    await db.query("INSERT INTO user_roles (user_id, role_id, assigned_at) SELECT ?, id, ? FROM roles WHERE code = 'SUPER_ADMIN'", [(ins as { insertId: number }).insertId, now]);
    app = createApp(db, cfg);
  });

  afterAll(async () => { if (db) await db.end(); });

  async function login(username: string, password: string) {
    const res = await request(app).post('/api/v1/auth/login').send({ username, password });
    return { res, token: res.body.token as string };
  }
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  it('reports health', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.database).toBe('ok');
  });

  it('rejects anonymous access to protected routes', async () => {
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/v1/users')).status).toBe(401);
  });

  it('logs in with a cookie and a bearer token', async () => {
    const { res, token } = await login('ROOT', ADMIN_PW); // usernames are case-insensitive
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie'][0]).toMatch(/mars_session=.*HttpOnly.*SameSite=Strict/i);
    const me = await request(app).get('/api/v1/auth/me').set(bearer(token));
    expect(me.body).toMatchObject({ username: 'root', roles: ['SUPER_ADMIN'] });
    const cookieMe = await request(app).get('/api/v1/auth/me').set('Cookie', `mars_session=${token}`);
    expect(cookieMe.status).toBe(200);
  });

  it('creates a user with a role, forces a password change, and enforces RBAC', async () => {
    const { token: admin } = await login('root', ADMIN_PW);
    const created = await request(app).post('/api/v1/users').set(bearer(admin)).send({
      username: 'viewer1', displayName: 'Виктор 김 李', password: 'Viewer-Pass-1', roles: ['VIEWER'], preferredLanguage: 'ru',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ displayName: 'Виктор 김 李', roles: ['VIEWER'], mustChangePassword: true });

    const { token: v } = await login('viewer1', 'Viewer-Pass-1');
    const blocked = await request(app).get('/api/v1/users/' + created.body.id).set(bearer(v));
    expect(blocked.body.error.code).toBe('password_change_required');

    const changed = await request(app).post('/api/v1/auth/password/change').set(bearer(v))
      .send({ currentPassword: 'Viewer-Pass-1', newPassword: 'Viewer-Pass-2' });
    expect(changed.status).toBe(200);

    expect((await request(app).get('/api/v1/users').set(bearer(v))).status).toBe(403);
    expect((await request(app).get('/api/v1/audit-logs').set(bearer(v))).status).toBe(403);
    const self = await request(app).get('/api/v1/users/' + created.body.id).set(bearer(v));
    expect(self.status).toBe(200);
    const perms = await request(app).get('/api/v1/auth/permissions').set(bearer(v));
    expect(perms.body.permissions).toEqual(['datasets.read', 'models.read', 'monitoring.read']);
  });

  it('stops a SYSTEM_ADMIN from touching a SUPER_ADMIN', async () => {
    const { token: admin } = await login('root', ADMIN_PW);
    const made = await request(app).post('/api/v1/users').set(bearer(admin)).send({
      username: 'sysadmin', displayName: 'Sys', password: 'Ops-Keeper-71', roles: ['SYSTEM_ADMIN'], mustChangePassword: false,
    });
    expect(made.status).toBe(201);
    const { token: sa } = await login('sysadmin', 'Ops-Keeper-71');
    const users = await request(app).get('/api/v1/users').set(bearer(sa));
    const rootId = users.body.users.find((u: { username: string }) => u.username === 'root').id;
    expect((await request(app).post(`/api/v1/users/${rootId}/deactivate`).set(bearer(sa))).status).toBe(403);
    const selfPromote = await request(app).put(`/api/v1/users/${users.body.users.find((u: { username: string }) => u.username === 'sysadmin').id}/roles`)
      .set(bearer(sa)).send({ roles: ['SUPER_ADMIN'] });
    expect(selfPromote.status).toBe(403);
    const grantBeyond = await request(app).put('/api/v1/roles/VIEWER/permissions').set(bearer(sa)).send({ permissions: ['deployments.approve'] });
    expect(grantBeyond.status).toBe(403);
  });

  it('protects the last active super administrator', async () => {
    const { token: admin } = await login('root', ADMIN_PW);
    const me = await request(app).get('/api/v1/auth/me').set(bearer(admin));
    const res = await request(app).put(`/api/v1/users/${me.body.id}/roles`).set(bearer(admin)).send({ roles: ['VIEWER'] });
    expect(res.status).toBe(409);
    expect((await request(app).post(`/api/v1/users/${me.body.id}/deactivate`).set(bearer(admin))).status).toBe(400);
  });

  it('locks a username after repeated failures (SEC-005)', async () => {
    for (let i = 0; i < 3; i++) expect((await login('viewer1', 'nope')).res.status).toBe(401);
    const locked = await login('viewer1', 'Viewer-Pass-2');
    expect(locked.res.status).toBe(429);
    expect(Number(locked.res.headers['retry-after'])).toBeGreaterThan(0);
    // Unknown users get the same 401 as wrong passwords.
    expect((await login('ghost', 'whatever')).res.body.error.message).toBe('Invalid username or password');
  });

  it('revokes sessions on logout, deactivation and password reset', async () => {
    const { token: admin } = await login('root', ADMIN_PW);
    const made = await request(app).post('/api/v1/users').set(bearer(admin)).send({
      username: 'temp', displayName: 'Temp', password: 'Short-Lived-1', mustChangePassword: false,
    });
    expect(made.status).toBe(201);
    const { token: t1 } = await login('temp', 'Short-Lived-1');
    await request(app).post('/api/v1/auth/logout').set(bearer(t1));
    expect((await request(app).get('/api/v1/auth/me').set(bearer(t1))).status).toBe(401);

    const { token: t2 } = await login('temp', 'Short-Lived-1');
    const list = await request(app).get('/api/v1/users?q=temp').set(bearer(admin));
    const id = list.body.users[0].id;
    await request(app).post(`/api/v1/users/${id}/password/reset`).set(bearer(admin)).send({ newPassword: 'Short-Lived-2' });
    expect((await request(app).get('/api/v1/auth/me').set(bearer(t2))).status).toBe(401);

    const { token: t3 } = await login('temp', 'Short-Lived-2');
    await request(app).post(`/api/v1/users/${id}/deactivate`).set(bearer(admin));
    expect((await request(app).get('/api/v1/auth/me').set(bearer(t3))).status).toBe(401);
    expect((await login('temp', 'Short-Lived-2')).res.status).toBe(401);
  });

  it('records an audit trail and login history', async () => {
    const { token: admin } = await login('root', ADMIN_PW);
    const logs = await request(app).get('/api/v1/audit-logs?limit=500').set(bearer(admin));
    const actions = new Set(logs.body.entries.map((e: { action: string }) => e.action));
    for (const a of ['auth.login', 'auth.logout', 'user.create', 'auth.password_change', 'user.password_reset', 'user.deactivate']) {
      expect(actions).toContain(a);
    }
    const me = await request(app).get('/api/v1/auth/me').set(bearer(admin));
    const hist = await request(app).get(`/api/v1/users/${me.body.id}/login-history`).set(bearer(admin));
    expect(hist.body.attempts.length).toBeGreaterThan(0);
  });

  it('refuses a password that contains the username', async () => {
    const { token: admin } = await login('root', ADMIN_PW);
    const res = await request(app).post('/api/v1/users').set(bearer(admin)).send({ username: 'carol', displayName: 'C', password: 'Carol-Pass-2026' });
    expect(res.status).toBe(400);
    expect(res.body.error.details.problems.join()).toMatch(/username/);
  });

  it('rejects non-JSON writes and malformed input', async () => {
    const { token: admin } = await login('root', ADMIN_PW);
    const form = await request(app).post('/api/v1/users').set(bearer(admin)).type('form').send('username=x');
    expect(form.status).toBe(415);
    const bad = await request(app).post('/api/v1/users').set(bearer(admin)).send({ username: 'a b', displayName: '', password: 'x' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_failed');
  });

  it('lists roles with the SRS default set', async () => {
    const { token: admin } = await login('root', ADMIN_PW);
    const res = await request(app).get('/api/v1/roles').set(bearer(admin));
    expect(res.body.roles.map((r: { code: string }) => r.code)).toHaveLength(11);
  });
});
