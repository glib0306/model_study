import { Queryable } from '../db/pool';
import { badRequest } from './errors';

/** Small typed helpers over mysql2's query(). */
export async function all<T = Record<string, any>>(db: Queryable, sql: string, args: unknown[] = []): Promise<T[]> {
  const [rows] = await db.query(sql, args);
  return rows as T[];
}

export async function one<T = Record<string, any>>(db: Queryable, sql: string, args: unknown[] = []): Promise<T | null> {
  const rows = await all<T>(db, sql, args);
  return rows[0] ?? null;
}

export async function exec(db: Queryable, sql: string, args: unknown[] = []): Promise<{ insertId: number; affectedRows: number }> {
  const [res] = await db.query(sql, args);
  return res as { insertId: number; affectedRows: number };
}

export function parseJson<T = unknown>(s: string | null | undefined, fallback: T): T {
  if (s === null || s === undefined || s === '') return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

export const json = (v: unknown): string => JSON.stringify(v === undefined ? null : v);

/** Escape LIKE wildcards in user input. */
export const likeEscape = (s: string): string => s.replace(/[%_\\]/g, '\\$&');

export function idOf(v: unknown, what = 'id'): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`Invalid ${what}`);
  return n;
}
