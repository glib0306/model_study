import { MessageKey } from './messages';

export interface NavItem {
  key: MessageKey;
  href: string;
  /** Roadmap phase (SRS sections 85-94) that delivers this screen. */
  phase: number;
  /** Permission needed to open it, if any. */
  permission?: string;
}
export interface NavSection { key: MessageKey; items: NavItem[] }

/** Main navigation, following SRS section 70. Items in later phases render disabled. */
export const NAV: NavSection[] = [
  { key: 'nav.models', items: [
    { key: 'nav.modelLibrary', href: '/models', phase: 2, permission: 'models.read' },
    { key: 'nav.modelImport', href: '/models/import', phase: 2, permission: 'models.import' },
    { key: 'nav.onnxStudio', href: '/onnx', phase: 3, permission: 'onnx.run' },
    { key: 'nav.modelInspector', href: '/registry?inspect=1', phase: 3, permission: 'models.read' },
    { key: 'nav.modelComparison', href: '/models/compare', phase: 6, permission: 'models.read' },
    { key: 'nav.modelRegistry', href: '/registry', phase: 2, permission: 'models.read' },
  ] },
  { key: 'nav.data', items: [
    { key: 'nav.datasetManager', href: '/datasets', phase: 4, permission: 'datasets.read' },
    { key: 'nav.dataCleaning', href: '/datasets?intent=clean', phase: 4, permission: 'datasets.manage' },
    { key: 'nav.annotationStudio', href: '/annotation', phase: 4, permission: 'annotation.work' },
    { key: 'nav.dataValidation', href: '/datasets?intent=validate', phase: 4, permission: 'datasets.manage' },
    { key: 'nav.datasetVersioning', href: '/datasets?intent=versions', phase: 4, permission: 'datasets.read' },
  ] },
  { key: 'nav.training', items: [
    { key: 'nav.trainingStudio', href: '/training', phase: 6, permission: 'training.run' },
    { key: 'nav.retrainingStudio', href: '/training?mode=retrain_full', phase: 6, permission: 'training.run' },
    { key: 'nav.fineTuningStudio', href: '/training?mode=fine_tune', phase: 6, permission: 'training.run' },
    { key: 'nav.transferLearning', href: '/training?mode=fine_tune&transfer=1', phase: 6, permission: 'training.run' },
    { key: 'nav.trainingMonitor', href: '/training?view=monitor', phase: 5, permission: 'training.run' },
  ] },
  { key: 'nav.learning', items: [
    { key: 'nav.knowledgeManager', href: '/knowledge', phase: 8, permission: 'knowledge.manage' },
    { key: 'nav.feedbackManager', href: '/learning/feedback', phase: 8, permission: 'learning.review' },
    { key: 'nav.learningCycles', href: '/learning/cycles', phase: 8, permission: 'learning.review' },
    { key: 'nav.activeLearning', href: '/learning/cycles?view=active', phase: 8, permission: 'learning.review' },
    { key: 'nav.continualLearning', href: '/learning/cycles?view=continual', phase: 8, permission: 'learning.review' },
  ] },
  { key: 'nav.multilingual', items: [
    { key: 'nav.languageRegistry', href: '/languages', phase: 7, permission: 'languages.manage' },
    { key: 'nav.languageResources', href: '/languages/resources', phase: 7, permission: 'languages.manage' },
    { key: 'nav.tokenizerStudio', href: '/tokenizers', phase: 7, permission: 'languages.manage' },
    { key: 'nav.translationStudio', href: '/translation', phase: 7 },
    { key: 'nav.languageEvaluation', href: '/evaluation?view=languages', phase: 7, permission: 'evaluation.run' },
  ] },
  { key: 'nav.evaluation', items: [
    { key: 'nav.modelEvaluation', href: '/evaluation', phase: 6, permission: 'evaluation.run' },
    { key: 'nav.benchmarking', href: '/onnx?tab=1', phase: 3, permission: 'evaluation.run' },
    { key: 'nav.regressionTesting', href: '/evaluation?view=regression', phase: 6, permission: 'evaluation.run' },
    { key: 'nav.modelComparison', href: '/evaluation/compare', phase: 6, permission: 'evaluation.run' },
  ] },
  { key: 'nav.optimization', items: [
    { key: 'nav.onnxOptimization', href: '/optimization', phase: 9, permission: 'optimization.run' },
    { key: 'nav.quantization', href: '/onnx?tab=3', phase: 9, permission: 'optimization.run' },
    { key: 'nav.compression', href: '/optimization?compress=1', phase: 9, permission: 'optimization.run' },
    { key: 'nav.performanceTesting', href: '/onnx?tab=1&perf=1', phase: 9, permission: 'optimization.run' },
  ] },
  { key: 'nav.deployment', items: [
    { key: 'nav.modelDeployment', href: '/deployments', phase: 9, permission: 'deployments.manage' },
    { key: 'nav.runtimeManager', href: '/deployments?view=runtimes', phase: 9, permission: 'deployments.manage' },
    { key: 'nav.inferenceTesting', href: '/deployments?view=test', phase: 9, permission: 'deployments.manage' },
    { key: 'nav.rollbackManager', href: '/deployments?view=rollback', phase: 9, permission: 'deployments.manage' },
  ] },
  { key: 'nav.monitoring', items: [
    { key: 'nav.systemResources', href: '/monitoring', phase: 5, permission: 'monitoring.read' },
    { key: 'nav.gpuMonitor', href: '/monitoring?gpu=1', phase: 5, permission: 'monitoring.read' },
    { key: 'nav.modelMonitoring', href: '/monitoring/models', phase: 9, permission: 'monitoring.read' },
    { key: 'nav.driftDetection', href: '/monitoring/models?view=drift', phase: 9, permission: 'monitoring.read' },
  ] },
  { key: 'nav.admin', items: [
    { key: 'nav.jobs', href: '/jobs', phase: 5 },
    { key: 'nav.users', href: '/admin/users', phase: 1, permission: 'users.read' },
    { key: 'nav.roles', href: '/admin/roles', phase: 1, permission: 'roles.read' },
    { key: 'nav.auditLogs', href: '/admin/audit', phase: 1, permission: 'audit.read' },
    { key: 'nav.offlinePackages', href: '/admin/packages', phase: 10, permission: 'packages.manage' },
    { key: 'nav.backups', href: '/admin/backups', phase: 10, permission: 'backups.manage' },
    { key: 'nav.systemSettings', href: '/admin/settings', phase: 5, permission: 'settings.manage' },
  ] },
];

export const CURRENT_PHASE = 10;
