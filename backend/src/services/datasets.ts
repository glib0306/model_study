import crypto from 'crypto';
import { nowUtc, Queryable } from '../db/pool';
import { all, exec, json, one, parseJson } from '../lib/sql';
import { conflict, notFound } from '../lib/errors';

export const TABULAR_FORMATS = ['csv', 'tsv', 'json', 'jsonl', 'txt', 'xml', 'xlsx', 'pdf', 'docx'];
export const MEDIA_FORMATS = ['zip'];

export function datasetFormat(fileName: string): string | null {
  const ext = (fileName.toLowerCase().split('.').pop() || '').trim();
  if (TABULAR_FORMATS.includes(ext)) return ext;
  if (ext === 'zip') return 'zip';
  // Single media files are wrapped by the client into a zip; the SRS media types are listed for documentation.
  return null;
}

export interface DatasetVersionRow {
  id: number; dataset_id: number; version_no: number; parent_version_id: number | null; operation: string; format: string;
  row_count: number | null; text_column: string | null; label_column: string | null; language_column: string | null;
  status: string; stats_json: string | null;
}

const PENDING_SHA = '0'.repeat(64);

/** Reserve the next version number with status 'processing'; the job handler fills it in (DATA-014, DATA-015). */
export async function reserveVersion(db: Queryable, datasetId: number, parentId: number | null, operation: string, opDetails: unknown,
  cols: { text: string | null; label: string | null; language: string | null }, userId: number | null, format = 'jsonl'): Promise<{ id: number; versionNo: number }> {
  const max = await one<{ n: number | null }>(db, 'SELECT MAX(version_no) AS n FROM dataset_versions WHERE dataset_id = ? FOR UPDATE', [datasetId]);
  const versionNo = Number(max && max.n ? max.n : 0) + 1;
  const res = await exec(db,
    `INSERT INTO dataset_versions (dataset_id, version_no, parent_version_id, operation, operation_json, format, row_count, size_bytes, sha256,
       text_column, label_column, language_column, status, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, 'processing', ?, ?)`,
    [datasetId, versionNo, parentId, operation, json(opDetails), format, PENDING_SHA, cols.text, cols.label, cols.language, userId, nowUtc()]);
  await exec(db, 'UPDATE datasets SET updated_at = ? WHERE id = ?', [nowUtc(), datasetId]);
  return { id: res.insertId, versionNo };
}

export async function addFile(db: Queryable, versionId: number, role: string, relPath: string, size: number, sha256: string, rows: number | null): Promise<void> {
  await exec(db, 'INSERT INTO dataset_files (dataset_version_id, role, rel_path, size_bytes, sha256, row_count) VALUES (?, ?, ?, ?, ?, ?)',
    [versionId, role, relPath, size, sha256, rows]);
}

/** Record profile output: stats, language distribution (DATA-017) and label counts. */
export async function applyProfile(db: Queryable, versionId: number, profile: any, jobId: number | null): Promise<void> {
  await exec(db, 'UPDATE dataset_versions SET stats_json = ?, row_count = COALESCE(?, row_count) WHERE id = ?', [json(profile), profile.rows ?? null, versionId]);
  await exec(db, 'DELETE FROM dataset_languages WHERE dataset_version_id = ?', [versionId]);
  const langs = profile.languages_declared || profile.languages_detected || {};
  for (const [code, n] of Object.entries(langs)) {
    await exec(db, 'INSERT INTO dataset_languages (dataset_version_id, language_code, row_count) VALUES (?, ?, ?)', [versionId, String(code).slice(0, 16), Number(n)]);
  }
  await exec(db, 'DELETE FROM dataset_labels WHERE dataset_version_id = ?', [versionId]);
  for (const [label, n] of Object.entries(profile.labels || {})) {
    await exec(db, 'INSERT INTO dataset_labels (dataset_version_id, label, row_count) VALUES (?, ?, ?)', [versionId, String(label).slice(0, 191), Number(n)]);
  }
  await exec(db, 'INSERT INTO dataset_quality_reports (dataset_version_id, job_id, report_json, created_at) VALUES (?, ?, ?, ?)', [versionId, jobId, json(profile), nowUtc()]);
}

export async function finishVersion(db: Queryable, versionId: number, sha256: string, size: number, rows: number | null): Promise<void> {
  await exec(db, "UPDATE dataset_versions SET status = 'ready', sha256 = ?, size_bytes = ?, row_count = ? WHERE id = ?", [sha256, size, rows, versionId]);
}

export async function failVersion(db: Queryable, versionId: number, error: string): Promise<void> {
  await exec(db, "UPDATE dataset_versions SET status = 'failed', notes = ? WHERE id = ? AND status = 'processing'", [error.slice(0, 5000), versionId]);
}

/** Combined hash for multi-file versions (e.g. train/validation/test). */
export function combinedSha(hashes: string[]): string {
  return crypto.createHash('sha256').update(hashes.join('\n')).digest('hex');
}

export async function getVersion(db: Queryable, versionId: number): Promise<DatasetVersionRow> {
  const v = await one<DatasetVersionRow>(db, 'SELECT * FROM dataset_versions WHERE id = ?', [versionId]);
  if (!v) throw notFound('Dataset version');
  return v;
}

/** The file a worker should read for a version and role ('main' = the single data file). */
export async function fileFor(db: Queryable, versionId: number, role = 'main'): Promise<{ rel_path: string; format: string }> {
  const v = await getVersion(db, versionId);
  if (v.status !== 'ready') throw conflict(`Dataset version ${v.version_no} is ${v.status}`);
  const f = await one<{ rel_path: string; role: string }>(db,
    role === 'main' ? "SELECT rel_path, role FROM dataset_files WHERE dataset_version_id = ? AND role IN ('raw', 'processed', 'labeled') ORDER BY id LIMIT 1"
      : 'SELECT rel_path, role FROM dataset_files WHERE dataset_version_id = ? AND role = ? LIMIT 1',
    role === 'main' ? [versionId] : [versionId, role]);
  if (!f) throw notFound(`'${role}' file for dataset version ${v.version_no}`);
  return { rel_path: f.rel_path, format: f.role === 'raw' ? v.format : 'jsonl' };
}

export async function hasSplits(db: Queryable, versionId: number): Promise<boolean> {
  const rows = await all(db, "SELECT role FROM dataset_files WHERE dataset_version_id = ? AND role IN ('train', 'validation', 'test')", [versionId]);
  return rows.length === 3;
}

export function versionColumns(v: DatasetVersionRow) {
  return { text: v.text_column, label: v.label_column, language: v.language_column };
}

export { parseJson };
