import mysql from 'mysql2/promise';
import { Config } from '../config';

export type Db = mysql.Pool;

export function createPool(cfg: Config['db']): Db {
  return mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    charset: 'utf8mb4_unicode_ci',
    // Store and read every DATETIME as UTC (section 38).
    timezone: 'Z',
    dateStrings: false,
    connectionLimit: 10,
    waitForConnections: true,
  });
}

/** Run a callback inside a transaction on one pooled connection. */
export async function withTransaction<T>(db: Db, fn: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const conn = await db.getConnection();
  try {
    await conn.query("SET time_zone = '+00:00'");
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export type Queryable = Pick<mysql.Pool, 'query'> | Pick<mysql.PoolConnection, 'query'>;

/** The schema avoids DATETIME defaults (MySQL 5.6.3 has none), so the app supplies UTC timestamps. */
export function nowUtc(): Date {
  const d = new Date();
  d.setMilliseconds(0);
  return d;
}
