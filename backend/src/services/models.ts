import { nowUtc, Queryable } from '../db/pool';
import { all, exec, json, one, parseJson } from '../lib/sql';
import { badRequest, conflict, notFound } from '../lib/errors';

/** Model lifecycle from SRS section 33. */
export const LIFECYCLE = ['IMPORTED', 'VALIDATED', 'REGISTERED', 'TRAINED', 'EVALUATED', 'APPROVED', 'DEPLOYED', 'MONITORED', 'RETIRED'] as const;
export type Lifecycle = typeof LIFECYCLE[number];

/**
 * Allowed manual transitions. APPROVED is reached only through the approval
 * endpoint (REG-006), DEPLOYED/MONITORED only through the deployment manager.
 */
const MANUAL: Record<string, Lifecycle[]> = {
  IMPORTED: ['VALIDATED', 'RETIRED'],
  VALIDATED: ['REGISTERED', 'RETIRED'],
  REGISTERED: ['RETIRED'],
  TRAINED: ['REGISTERED', 'RETIRED'],
  EVALUATED: ['REGISTERED', 'RETIRED'],
  APPROVED: ['RETIRED'],
  DEPLOYED: [],
  MONITORED: [],
  RETIRED: ['REGISTERED'],
};

export function canTransition(from: string, to: string): boolean {
  return (MANUAL[from] || []).includes(to as Lifecycle);
}

/**
 * Format from extension and magic bytes (MODEL-003). A .marsmodel file
 * uploaded from outside is deliberately treated as an untrusted pickle: only
 * bundles MARS produced itself are ever loaded as mars-sklearn.
 */
export function detectFormat(fileName: string, head: Buffer): string | null {
  const ext = fileName.toLowerCase().split('.').pop() || '';
  if (ext === 'onnx') return 'onnx';
  if (ext === 'safetensors') return 'safetensors';
  if (ext === 'pt' || ext === 'pth' || ext === 'bin' || ext === 'ckpt') return 'pytorch';
  if (ext === 'tflite' || head.slice(4, 8).toString('latin1') === 'TFL3') return 'tflite';
  if (ext === 'zip') return 'savedmodel';
  if (ext === 'pkl' || ext === 'pickle' || ext === 'joblib' || ext === 'marsmodel') return 'sklearn-pickle';
  return null;
}

export const FORMAT_FRAMEWORK: Record<string, string> = {
  onnx: 'onnx', safetensors: 'unknown', pytorch: 'pytorch', tflite: 'tensorflow-lite', savedmodel: 'tensorflow',
  'sklearn-pickle': 'scikit-learn', 'mars-sklearn': 'scikit-learn',
};

export async function ensureModel(db: Queryable, name: string, fields: { task?: string | null; family?: string | null; description?: string | null; license?: string | null }, ownerId: number | null): Promise<number> {
  const existing = await one<{ id: number }>(db, 'SELECT id FROM ai_models WHERE name = ?', [name]);
  if (existing) return existing.id;
  const now = nowUtc();
  const res = await exec(db,
    `INSERT INTO ai_models (name, family, task, description, license, status, owner_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    [name, fields.family ?? null, fields.task ?? null, fields.description ?? null, fields.license ?? null, ownerId, now, now]);
  return res.insertId;
}

export interface NewVersion {
  modelId: number;
  format: string;
  source: 'import' | 'training' | 'optimization' | 'retraining' | 'conversion';
  lifecycle: Lifecycle;
  relPath: string;
  size: number;
  sha256: string;
  framework?: string | null;
  frameworkVersion?: string | null;
  architecture?: string | null;
  trainable?: boolean;
  inferenceReady?: boolean;
  trainingCapability?: string;
  inputs?: unknown;
  outputs?: unknown;
  metadata?: unknown;
  parentVersionId?: number | null;
  notes?: string | null;
  createdBy: number | null;
  languages?: string[];
  extraArtifacts?: Array<{ kind: string; relPath: string; size: number; sha256: string }>;
}

export async function createVersion(db: Queryable, v: NewVersion): Promise<number> {
  const max = await one<{ n: number | null }>(db, 'SELECT MAX(version_no) AS n FROM model_versions WHERE model_id = ? FOR UPDATE', [v.modelId]);
  const versionNo = Number(max && max.n ? max.n : 0) + 1;
  const now = nowUtc();
  const res = await exec(db,
    `INSERT INTO model_versions (model_id, version_no, lifecycle, source, format, framework, framework_version, architecture, size_bytes, sha256,
       trainable, inference_ready, training_capability, inputs_json, outputs_json, metadata_json, parent_version_id, notes, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [v.modelId, versionNo, v.lifecycle, v.source, v.format, v.framework ?? FORMAT_FRAMEWORK[v.format] ?? null, v.frameworkVersion ?? null,
      v.architecture ?? null, v.size, v.sha256, v.trainable ? 1 : 0, v.inferenceReady ? 1 : 0, v.trainingCapability || 'unknown',
      v.inputs === undefined ? null : json(v.inputs), v.outputs === undefined ? null : json(v.outputs), v.metadata === undefined ? null : json(v.metadata),
      v.parentVersionId ?? null, v.notes ?? null, v.createdBy, now, now]);
  const id = res.insertId;
  await exec(db, 'INSERT INTO model_artifacts (model_version_id, kind, rel_path, size_bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, 'model', v.relPath, v.size, v.sha256, now]);
  for (const a of v.extraArtifacts || []) {
    await exec(db, 'INSERT INTO model_artifacts (model_version_id, kind, rel_path, size_bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, a.kind, a.relPath, a.size, a.sha256, now]);
  }
  for (const code of v.languages || []) {
    await exec(db, 'INSERT IGNORE INTO model_languages (model_version_id, language_code) VALUES (?, ?)', [id, code]);
  }
  await exec(db, 'INSERT INTO model_lifecycle_events (model_version_id, from_state, to_state, reason, user_id, created_at) VALUES (?, NULL, ?, ?, ?, ?)',
    [id, v.lifecycle, `created by ${v.source}`, v.createdBy, now]);
  await exec(db, 'UPDATE ai_models SET updated_at = ? WHERE id = ?', [now, v.modelId]);
  return id;
}

export async function setLifecycle(db: Queryable, versionId: number, to: Lifecycle, userId: number | null, reason: string): Promise<void> {
  const v = await one<{ lifecycle: string }>(db, 'SELECT lifecycle FROM model_versions WHERE id = ?', [versionId]);
  if (!v) throw notFound('Model version');
  if (v.lifecycle === to) return;
  await exec(db, 'UPDATE model_versions SET lifecycle = ?, updated_at = ? WHERE id = ?', [to, nowUtc(), versionId]);
  await exec(db, 'INSERT INTO model_lifecycle_events (model_version_id, from_state, to_state, reason, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [versionId, v.lifecycle, to, reason.slice(0, 500), userId, nowUtc()]);
}

export async function manualTransition(db: Queryable, versionId: number, to: string, userId: number, reason: string): Promise<void> {
  if (!(LIFECYCLE as readonly string[]).includes(to)) throw badRequest(`Unknown lifecycle state ${to}`);
  const v = await one<{ lifecycle: string }>(db, 'SELECT lifecycle FROM model_versions WHERE id = ?', [versionId]);
  if (!v) throw notFound('Model version');
  if (!canTransition(v.lifecycle, to)) throw conflict(`Cannot move a model version from ${v.lifecycle} to ${to} manually`);
  await setLifecycle(db, versionId, to as Lifecycle, userId, reason || 'manual');
}

export async function addLineage(db: Queryable, child: number, parent: number | null, relation: string, extra: { datasetVersionId?: number | null; trainingRunId?: number | null; details?: unknown } = {}): Promise<void> {
  await exec(db, `INSERT INTO model_lineage (child_version_id, parent_version_id, relation, dataset_version_id, training_run_id, details_json, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?)`,
  [child, parent, relation, extra.datasetVersionId ?? null, extra.trainingRunId ?? null, extra.details === undefined ? null : json(extra.details), nowUtc()]);
}

export interface VersionRef { id: number; model_id: number; format: string; rel_path: string; sha256: string; lifecycle: string; source: string; metadata_json: string | null }

/** The primary artifact of a version, as the worker needs it. */
export async function versionRef(db: Queryable, versionId: number): Promise<VersionRef> {
  const v = await one<VersionRef>(db,
    `SELECT v.id, v.model_id, v.format, a.rel_path, a.sha256, v.lifecycle, v.source, v.metadata_json
       FROM model_versions v JOIN model_artifacts a ON a.model_version_id = v.id AND a.kind = 'model'
      WHERE v.id = ?`, [versionId]);
  if (!v) throw notFound('Model version');
  return v;
}

/** Worker-facing reference. mars-sklearn always carries its recorded hash so the worker can refuse a modified file. */
export function workerModel(v: VersionRef): { format: string; rel_path: string; sha256: string; task?: string } {
  const meta = parseJson<any>(v.metadata_json, {});
  return { format: v.format, rel_path: v.rel_path, sha256: v.sha256, task: meta && meta.task };
}

export async function versionSummary(db: Queryable, modelId: number) {
  return all(db,
    `SELECT v.id, v.version_no, v.lifecycle, v.source, v.format, v.framework, v.framework_version, v.size_bytes, v.sha256,
            v.inference_ready, v.trainable, v.training_capability, v.parent_version_id, v.created_at, u.username AS created_by
       FROM model_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.model_id = ? ORDER BY v.version_no DESC`, [modelId]);
}
