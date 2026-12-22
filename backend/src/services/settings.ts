import { nowUtc, Queryable } from '../db/pool';
import { exec, json, one, parseJson } from '../lib/sql';

/** Keys an administrator may change (ADMIN-004, ADMIN-011, ADMIN-012). */
export const SETTING_DEFAULTS: Record<string, unknown> = {
  'monitoring.alerts': { cpuPercent: 95, ramPercent: 90, diskFreeGb: 20, gpuTempC: 85, vramPercent: 95 },
  'approval.requireEvaluation': true,
  'approval.regressionThreshold': 0.01,
  'deployment.requireApproval': true,
  'drift.psiThreshold': 0.2,
  'learning.minFeedbackForCycle': 10,
  'retention.jobLogDays': 90,
  'retention.monitoringDays': 30,
};

export async function getSetting<T>(db: Queryable, key: string, fallback: T): Promise<T> {
  const row = await one<{ value_json: string }>(db, 'SELECT value_json FROM system_settings WHERE setting_key = ?', [key]);
  if (!row) return (SETTING_DEFAULTS[key] as T) ?? fallback;
  return parseJson<T>(row.value_json, fallback);
}

export async function setSetting(db: Queryable, key: string, value: unknown, userId: number | null): Promise<void> {
  await exec(db,
    `INSERT INTO system_settings (setting_key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
    [key, json(value), userId, nowUtc()]);
}
