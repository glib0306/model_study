import { Db, nowUtc } from '../db/pool';
import { Hub } from './hub';
import { exec } from './sql';

/** Record a system notification (DASH-014) and push it to connected clients. */
export async function notify(db: Db, hub: Hub, level: 'info' | 'warning' | 'error' | 'success', title: string, body?: string | null, link?: string): Promise<void> {
  const res = await exec(db, 'INSERT INTO notification_history (level, title, body, link, created_at) VALUES (?, ?, ?, ?, ?)', [
    level, title.slice(0, 191), body ? body.slice(0, 5000) : null, link ?? null, nowUtc(),
  ]);
  hub.publish({ type: 'notification', data: { id: res.insertId, level, title, body, link } });
}
