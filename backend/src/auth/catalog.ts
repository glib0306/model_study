/**
 * Permission and role catalog. The migrate script syncs this into the
 * permissions / roles / role_permissions tables, so code and database agree.
 *
 * Permissions for modules built in later phases are declared now, so role
 * assignments made today keep working when those modules arrive.
 */
export const PERMISSIONS = {
  // Phase 1: foundation
  'users.read': { module: 'administration', description: 'View users and their roles' },
  'users.manage': { module: 'administration', description: 'Create, update, deactivate users and reset passwords' },
  'roles.read': { module: 'administration', description: 'View roles and permissions' },
  'roles.manage': { module: 'administration', description: 'Assign roles and edit role permissions' },
  'audit.read': { module: 'administration', description: 'View audit logs and login history' },
  'sessions.manage': { module: 'administration', description: 'Revoke other users\' sessions' },
  'settings.manage': { module: 'administration', description: 'Change system settings and resource limits' },
  'packages.manage': { module: 'administration', description: 'Import and verify offline packages' },
  'backups.manage': { module: 'administration', description: 'Run and restore backups' },
  // Later phases
  'models.read': { module: 'models', description: 'View model library and registry' },
  'models.import': { module: 'models', description: 'Import and register models' },
  'models.delete': { module: 'models', description: 'Archive or delete models (SEC-008)' },
  'onnx.run': { module: 'onnx', description: 'Run ONNX inspection, inference and benchmarks' },
  'datasets.read': { module: 'datasets', description: 'View datasets' },
  'datasets.manage': { module: 'datasets', description: 'Import, clean, split and version datasets' },
  'annotation.work': { module: 'annotation', description: 'Annotate assigned tasks' },
  'annotation.review': { module: 'annotation', description: 'Review and approve annotations' },
  'training.run': { module: 'training', description: 'Create and run training and retraining jobs' },
  'learning.review': { module: 'learning', description: 'Review feedback and learning cycles' },
  'learning.approve': { module: 'learning', description: 'Approve or reject learning cycles (LEARN-015)' },
  'languages.manage': { module: 'multilingual', description: 'Manage languages, tokenizers and resources' },
  'evaluation.run': { module: 'evaluation', description: 'Run evaluation and comparison jobs' },
  'optimization.run': { module: 'optimization', description: 'Optimize and quantize models' },
  'models.approve': { module: 'registry', description: 'Approve model versions for production' },
  'deployments.manage': { module: 'deployment', description: 'Start, stop and roll back deployments' },
  'deployments.approve': { module: 'deployment', description: 'Approve deployments (SEC-009)' },
  'monitoring.read': { module: 'monitoring', description: 'View hardware and model monitoring' },
  'knowledge.manage': { module: 'knowledge', description: 'Import and manage knowledge sources' },
} as const;

export type PermissionCode = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as PermissionCode[];

export type RoleCode =
  | 'SUPER_ADMIN' | 'SYSTEM_ADMIN' | 'AI_ENGINEER' | 'ML_ENGINEER' | 'DATA_SCIENTIST'
  | 'DATA_MANAGER' | 'DATA_ANNOTATOR' | 'MODEL_EVALUATOR' | 'DEPLOYMENT_MANAGER'
  | 'RESEARCHER' | 'VIEWER';

const READ_ONLY: PermissionCode[] = ['models.read', 'datasets.read', 'monitoring.read'];
const ENGINEER: PermissionCode[] = [
  ...READ_ONLY, 'models.import', 'onnx.run', 'datasets.manage', 'training.run',
  'evaluation.run', 'optimization.run', 'learning.review', 'languages.manage', 'knowledge.manage',
];

/** Default role definitions (section 19). SUPER_ADMIN always holds every permission. */
export const DEFAULT_ROLES: Record<RoleCode, { name: string; description: string; permissions: PermissionCode[] }> = {
  SUPER_ADMIN: { name: 'Super administrator', description: 'Full access, including other administrators', permissions: ALL_PERMISSIONS },
  SYSTEM_ADMIN: {
    name: 'System administrator', description: 'Users, settings, packages, backups and audit',
    permissions: ['users.read', 'users.manage', 'roles.read', 'roles.manage', 'audit.read', 'sessions.manage',
      'settings.manage', 'packages.manage', 'backups.manage', 'monitoring.read'],
  },
  AI_ENGINEER: { name: 'AI engineer', description: 'Model, training and optimization work', permissions: [...ENGINEER, 'models.delete'] },
  ML_ENGINEER: { name: 'ML engineer', description: 'Model, training and optimization work', permissions: ENGINEER },
  DATA_SCIENTIST: {
    name: 'Data scientist', description: 'Datasets, training and evaluation',
    permissions: [...READ_ONLY, 'onnx.run', 'datasets.manage', 'training.run', 'evaluation.run', 'learning.review'],
  },
  DATA_MANAGER: {
    name: 'Data manager', description: 'Dataset lifecycle and annotation review',
    permissions: [...READ_ONLY, 'datasets.manage', 'annotation.review', 'knowledge.manage'],
  },
  DATA_ANNOTATOR: { name: 'Data annotator', description: 'Annotation tasks', permissions: ['datasets.read', 'annotation.work'] },
  MODEL_EVALUATOR: {
    name: 'Model evaluator', description: 'Evaluation, comparison and model approval',
    permissions: [...READ_ONLY, 'evaluation.run', 'models.approve', 'learning.approve'],
  },
  DEPLOYMENT_MANAGER: {
    name: 'Deployment manager', description: 'Deployment approval and runtime control',
    permissions: [...READ_ONLY, 'deployments.manage', 'deployments.approve'],
  },
  RESEARCHER: {
    name: 'Researcher', description: 'Experiments without approval rights',
    permissions: [...READ_ONLY, 'onnx.run', 'training.run', 'evaluation.run'],
  },
  VIEWER: { name: 'Viewer', description: 'Read-only access', permissions: READ_ONLY },
};

export const ROLE_CODES = Object.keys(DEFAULT_ROLES) as RoleCode[];
