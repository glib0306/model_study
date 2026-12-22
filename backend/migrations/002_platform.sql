-- MARS-SRS-001 section 39: model, dataset, multilingual, training, evaluation,
-- self-learning, deployment and administration tables.
-- Same MySQL 5.6.3 rules as 001: no JSON type, no DATETIME defaults, indexed VARCHAR <= 191.
-- Structured fields named *_json hold JSON text.

-- ---------------------------------------------------------------- jobs
-- Queue for every long-running AI task (NFR-002). Domain tables point at jobs.id.
CREATE TABLE jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  type VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL,
  priority INT NOT NULL DEFAULT 0,
  uses_gpu TINYINT(1) NOT NULL DEFAULT 0,
  params_json MEDIUMTEXT NOT NULL,
  result_json MEDIUMTEXT NULL,
  progress DOUBLE NOT NULL DEFAULT 0,
  message VARCHAR(500) NULL,
  error TEXT NULL,
  log_path VARCHAR(500) NULL,
  worker_pid INT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY ix_jobs_status (status, priority, id),
  KEY ix_jobs_type (type, created_at),
  CONSTRAINT fk_jobs_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- languages
CREATE TABLE languages (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(16) NOT NULL,
  name VARCHAR(96) NOT NULL,
  native_name VARCHAR(96) NOT NULL,
  script VARCHAR(32) NOT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  config_json TEXT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_languages_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE language_resources (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  language_id INT UNSIGNED NOT NULL,
  kind VARCHAR(32) NOT NULL,
  name VARCHAR(191) NOT NULL,
  version_no INT NOT NULL,
  rel_path VARCHAR(500) NOT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  notes TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_language_resources (language_id, name, version_no),
  CONSTRAINT fk_language_resources_language FOREIGN KEY (language_id) REFERENCES languages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE tokenizers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  kind VARCHAR(32) NOT NULL,
  description TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tokenizers_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE tokenizer_versions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tokenizer_id BIGINT UNSIGNED NOT NULL,
  version_no INT NOT NULL,
  config_json TEXT NOT NULL,
  rel_path VARCHAR(500) NULL,
  sha256 CHAR(64) NULL,
  languages_json TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tokenizer_versions (tokenizer_id, version_no),
  CONSTRAINT fk_tokenizer_versions_tokenizer FOREIGN KEY (tokenizer_id) REFERENCES tokenizers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- datasets
CREATE TABLE datasets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  task VARCHAR(64) NULL,
  license VARCHAR(191) NULL,
  status VARCHAR(16) NOT NULL,
  owner_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_datasets_name (name),
  CONSTRAINT fk_datasets_owner FOREIGN KEY (owner_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE dataset_versions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  dataset_id BIGINT UNSIGNED NOT NULL,
  version_no INT NOT NULL,
  parent_version_id BIGINT UNSIGNED NULL,
  operation VARCHAR(32) NOT NULL,
  operation_json TEXT NULL,
  format VARCHAR(16) NOT NULL,
  row_count INT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  text_column VARCHAR(191) NULL,
  label_column VARCHAR(191) NULL,
  language_column VARCHAR(191) NULL,
  schema_json TEXT NULL,
  stats_json MEDIUMTEXT NULL,
  status VARCHAR(16) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  notes TEXT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_dataset_versions (dataset_id, version_no),
  KEY ix_dataset_versions_parent (parent_version_id),
  CONSTRAINT fk_dataset_versions_dataset FOREIGN KEY (dataset_id) REFERENCES datasets (id) ON DELETE CASCADE,
  CONSTRAINT fk_dataset_versions_parent FOREIGN KEY (parent_version_id) REFERENCES dataset_versions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE dataset_files (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  dataset_version_id BIGINT UNSIGNED NOT NULL,
  role VARCHAR(16) NOT NULL,
  rel_path VARCHAR(500) NOT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  row_count INT NULL,
  PRIMARY KEY (id),
  KEY ix_dataset_files_version (dataset_version_id, role),
  CONSTRAINT fk_dataset_files_version FOREIGN KEY (dataset_version_id) REFERENCES dataset_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE dataset_languages (
  dataset_version_id BIGINT UNSIGNED NOT NULL,
  language_code VARCHAR(16) NOT NULL,
  row_count INT NOT NULL,
  PRIMARY KEY (dataset_version_id, language_code),
  CONSTRAINT fk_dataset_languages_version FOREIGN KEY (dataset_version_id) REFERENCES dataset_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE dataset_labels (
  dataset_version_id BIGINT UNSIGNED NOT NULL,
  label VARCHAR(191) NOT NULL,
  row_count INT NOT NULL,
  PRIMARY KEY (dataset_version_id, label),
  CONSTRAINT fk_dataset_labels_version FOREIGN KEY (dataset_version_id) REFERENCES dataset_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE dataset_quality_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  dataset_version_id BIGINT UNSIGNED NOT NULL,
  job_id BIGINT UNSIGNED NULL,
  report_json MEDIUMTEXT NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_dq_version (dataset_version_id),
  CONSTRAINT fk_dq_version FOREIGN KEY (dataset_version_id) REFERENCES dataset_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- annotation
CREATE TABLE annotation_tasks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  dataset_version_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(32) NOT NULL,
  text_column VARCHAR(191) NOT NULL,
  labels_json TEXT NOT NULL,
  instructions TEXT NULL,
  annotators_per_item INT NOT NULL DEFAULT 1,
  item_count INT NOT NULL,
  status VARCHAR(16) NOT NULL,
  result_dataset_version_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_annotation_tasks_version FOREIGN KEY (dataset_version_id) REFERENCES dataset_versions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE annotation_assignments (
  task_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  assigned_at DATETIME NOT NULL,
  PRIMARY KEY (task_id, user_id),
  CONSTRAINT fk_annotation_assign_task FOREIGN KEY (task_id) REFERENCES annotation_tasks (id) ON DELETE CASCADE,
  CONSTRAINT fk_annotation_assign_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE annotation_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  task_id BIGINT UNSIGNED NOT NULL,
  item_index INT NOT NULL,
  annotator_id BIGINT UNSIGNED NOT NULL,
  label VARCHAR(191) NOT NULL,
  status VARCHAR(16) NOT NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_annotation_record (task_id, item_index, annotator_id),
  CONSTRAINT fk_annotation_records_task FOREIGN KEY (task_id) REFERENCES annotation_tasks (id) ON DELETE CASCADE,
  CONSTRAINT fk_annotation_records_user FOREIGN KEY (annotator_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- models
CREATE TABLE ai_models (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  family VARCHAR(96) NULL,
  task VARCHAR(64) NULL,
  description TEXT NULL,
  license VARCHAR(191) NULL,
  documentation TEXT NULL,
  status VARCHAR(16) NOT NULL,
  owner_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ai_models_name (name),
  CONSTRAINT fk_ai_models_owner FOREIGN KEY (owner_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE model_versions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  model_id BIGINT UNSIGNED NOT NULL,
  version_no INT NOT NULL,
  lifecycle VARCHAR(16) NOT NULL,
  source VARCHAR(16) NOT NULL,
  format VARCHAR(32) NOT NULL,
  framework VARCHAR(64) NULL,
  framework_version VARCHAR(64) NULL,
  architecture VARCHAR(191) NULL,
  size_bytes BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  trainable TINYINT(1) NOT NULL DEFAULT 0,
  inference_ready TINYINT(1) NOT NULL DEFAULT 0,
  training_capability VARCHAR(32) NOT NULL,
  inputs_json TEXT NULL,
  outputs_json TEXT NULL,
  metadata_json MEDIUMTEXT NULL,
  validation_json MEDIUMTEXT NULL,
  runtime_json TEXT NULL,
  parent_version_id BIGINT UNSIGNED NULL,
  notes TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_model_versions (model_id, version_no),
  KEY ix_model_versions_sha (sha256),
  CONSTRAINT fk_model_versions_model FOREIGN KEY (model_id) REFERENCES ai_models (id) ON DELETE CASCADE,
  CONSTRAINT fk_model_versions_parent FOREIGN KEY (parent_version_id) REFERENCES model_versions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE model_artifacts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  model_version_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(32) NOT NULL,
  rel_path VARCHAR(500) NOT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_model_artifacts_version (model_version_id),
  CONSTRAINT fk_model_artifacts_version FOREIGN KEY (model_version_id) REFERENCES model_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE model_dependencies (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  model_version_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(96) NOT NULL,
  version VARCHAR(64) NOT NULL,
  PRIMARY KEY (id),
  KEY ix_model_dependencies_version (model_version_id),
  CONSTRAINT fk_model_dependencies_version FOREIGN KEY (model_version_id) REFERENCES model_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE model_languages (
  model_version_id BIGINT UNSIGNED NOT NULL,
  language_code VARCHAR(16) NOT NULL,
  PRIMARY KEY (model_version_id, language_code),
  CONSTRAINT fk_model_languages_version FOREIGN KEY (model_version_id) REFERENCES model_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE model_approvals (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  model_version_id BIGINT UNSIGNED NOT NULL,
  decision VARCHAR(16) NOT NULL,
  comment TEXT NULL,
  decided_by BIGINT UNSIGNED NULL,
  decided_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_model_approvals_version (model_version_id),
  CONSTRAINT fk_model_approvals_version FOREIGN KEY (model_version_id) REFERENCES model_versions (id) ON DELETE CASCADE,
  CONSTRAINT fk_model_approvals_user FOREIGN KEY (decided_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE model_lifecycle_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  model_version_id BIGINT UNSIGNED NOT NULL,
  from_state VARCHAR(16) NULL,
  to_state VARCHAR(16) NOT NULL,
  reason VARCHAR(500) NULL,
  user_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_model_lifecycle_version (model_version_id, id),
  CONSTRAINT fk_model_lifecycle_version FOREIGN KEY (model_version_id) REFERENCES model_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- experiments and training
CREATE TABLE experiments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  kind VARCHAR(32) NOT NULL,
  parent_experiment_id BIGINT UNSIGNED NULL,
  archived TINYINT(1) NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_experiments_parent FOREIGN KEY (parent_experiment_id) REFERENCES experiments (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE training_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  experiment_id BIGINT UNSIGNED NOT NULL,
  job_id BIGINT UNSIGNED NULL,
  mode VARCHAR(16) NOT NULL,
  base_model_version_id BIGINT UNSIGNED NULL,
  dataset_version_id BIGINT UNSIGNED NOT NULL,
  config_json TEXT NOT NULL,
  environment_json TEXT NULL,
  seed INT NOT NULL,
  status VARCHAR(16) NOT NULL,
  result_model_version_id BIGINT UNSIGNED NULL,
  metrics_json TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY ix_training_runs_experiment (experiment_id),
  CONSTRAINT fk_training_runs_experiment FOREIGN KEY (experiment_id) REFERENCES experiments (id) ON DELETE CASCADE,
  CONSTRAINT fk_training_runs_job FOREIGN KEY (job_id) REFERENCES jobs (id) ON DELETE SET NULL,
  CONSTRAINT fk_training_runs_dataset FOREIGN KEY (dataset_version_id) REFERENCES dataset_versions (id),
  CONSTRAINT fk_training_runs_base FOREIGN KEY (base_model_version_id) REFERENCES model_versions (id) ON DELETE SET NULL,
  CONSTRAINT fk_training_runs_result FOREIGN KEY (result_model_version_id) REFERENCES model_versions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE training_metrics (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  run_id BIGINT UNSIGNED NOT NULL,
  step INT NOT NULL,
  name VARCHAR(64) NOT NULL,
  split VARCHAR(16) NOT NULL,
  value DOUBLE NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_training_metrics_run (run_id, name, step),
  CONSTRAINT fk_training_metrics_run FOREIGN KEY (run_id) REFERENCES training_runs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE checkpoints (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  run_id BIGINT UNSIGNED NOT NULL,
  step INT NOT NULL,
  rel_path VARCHAR(500) NOT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_checkpoints_run (run_id, step),
  CONSTRAINT fk_checkpoints_run FOREIGN KEY (run_id) REFERENCES training_runs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE model_lineage (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  child_version_id BIGINT UNSIGNED NOT NULL,
  parent_version_id BIGINT UNSIGNED NULL,
  relation VARCHAR(32) NOT NULL,
  dataset_version_id BIGINT UNSIGNED NULL,
  training_run_id BIGINT UNSIGNED NULL,
  details_json TEXT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_model_lineage_child (child_version_id),
  KEY ix_model_lineage_parent (parent_version_id),
  CONSTRAINT fk_model_lineage_child FOREIGN KEY (child_version_id) REFERENCES model_versions (id) ON DELETE CASCADE,
  CONSTRAINT fk_model_lineage_parent FOREIGN KEY (parent_version_id) REFERENCES model_versions (id) ON DELETE SET NULL,
  CONSTRAINT fk_model_lineage_dataset FOREIGN KEY (dataset_version_id) REFERENCES dataset_versions (id) ON DELETE SET NULL,
  CONSTRAINT fk_model_lineage_run FOREIGN KEY (training_run_id) REFERENCES training_runs (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- evaluation
CREATE TABLE evaluations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  job_id BIGINT UNSIGNED NULL,
  model_version_id BIGINT UNSIGNED NOT NULL,
  dataset_version_id BIGINT UNSIGNED NOT NULL,
  split VARCHAR(16) NOT NULL,
  baseline_version_id BIGINT UNSIGNED NULL,
  config_json TEXT NOT NULL,
  status VARCHAR(16) NOT NULL,
  results_json MEDIUMTEXT NULL,
  regression_json TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  finished_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY ix_evaluations_model (model_version_id),
  CONSTRAINT fk_evaluations_model FOREIGN KEY (model_version_id) REFERENCES model_versions (id) ON DELETE CASCADE,
  CONSTRAINT fk_evaluations_dataset FOREIGN KEY (dataset_version_id) REFERENCES dataset_versions (id),
  CONSTRAINT fk_evaluations_job FOREIGN KEY (job_id) REFERENCES jobs (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE evaluation_metrics (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  evaluation_id BIGINT UNSIGNED NOT NULL,
  language_code VARCHAR(16) NOT NULL,
  name VARCHAR(64) NOT NULL,
  value DOUBLE NOT NULL,
  PRIMARY KEY (id),
  KEY ix_evaluation_metrics (evaluation_id, language_code),
  CONSTRAINT fk_evaluation_metrics_eval FOREIGN KEY (evaluation_id) REFERENCES evaluations (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE model_benchmarks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  model_version_id BIGINT UNSIGNED NOT NULL,
  job_id BIGINT UNSIGNED NULL,
  provider VARCHAR(64) NOT NULL,
  batch_size INT NOT NULL,
  iterations INT NOT NULL,
  latency_p50_ms DOUBLE NULL,
  latency_p95_ms DOUBLE NULL,
  throughput_per_s DOUBLE NULL,
  peak_rss_mb DOUBLE NULL,
  details_json TEXT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_model_benchmarks_version (model_version_id),
  CONSTRAINT fk_model_benchmarks_version FOREIGN KEY (model_version_id) REFERENCES model_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- self-learning and knowledge
CREATE TABLE learning_feedback (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  model_version_id BIGINT UNSIGNED NULL,
  deployment_id BIGINT UNSIGNED NULL,
  input_text TEXT NOT NULL,
  predicted_label VARCHAR(191) NULL,
  correct_label VARCHAR(191) NULL,
  language_code VARCHAR(16) NULL,
  comment TEXT NULL,
  status VARCHAR(16) NOT NULL,
  submitted_by BIGINT UNSIGNED NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME NULL,
  learning_cycle_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_learning_feedback_status (status, id),
  CONSTRAINT fk_learning_feedback_model FOREIGN KEY (model_version_id) REFERENCES model_versions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE learning_cycles (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  baseline_version_id BIGINT UNSIGNED NOT NULL,
  base_dataset_version_id BIGINT UNSIGNED NOT NULL,
  learning_dataset_version_id BIGINT UNSIGNED NULL,
  training_run_id BIGINT UNSIGNED NULL,
  candidate_version_id BIGINT UNSIGNED NULL,
  candidate_evaluation_id BIGINT UNSIGNED NULL,
  baseline_evaluation_id BIGINT UNSIGNED NULL,
  status VARCHAR(24) NOT NULL,
  summary_json TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_learning_cycles_baseline FOREIGN KEY (baseline_version_id) REFERENCES model_versions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE learning_cycle_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  cycle_id BIGINT UNSIGNED NOT NULL,
  event VARCHAR(32) NOT NULL,
  comment TEXT NULL,
  user_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_learning_cycle_events (cycle_id, id),
  CONSTRAINT fk_learning_cycle_events_cycle FOREIGN KEY (cycle_id) REFERENCES learning_cycles (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE knowledge_sources (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  category VARCHAR(96) NULL,
  required_permission VARCHAR(96) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_knowledge_sources_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE knowledge_documents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  source_id BIGINT UNSIGNED NOT NULL,
  title VARCHAR(191) NOT NULL,
  version_no INT NOT NULL,
  language_code VARCHAR(16) NULL,
  rel_path VARCHAR(500) NOT NULL,
  sha256 CHAR(64) NOT NULL,
  size_bytes BIGINT NOT NULL,
  char_count INT NULL,
  status VARCHAR(16) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  approved_by BIGINT UNSIGNED NULL,
  approved_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_knowledge_documents (source_id, title, version_no),
  CONSTRAINT fk_knowledge_documents_source FOREIGN KEY (source_id) REFERENCES knowledge_sources (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE knowledge_chunks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id BIGINT UNSIGNED NOT NULL,
  chunk_index INT NOT NULL,
  language_code VARCHAR(16) NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (id),
  KEY ix_knowledge_chunks_doc (document_id, chunk_index),
  CONSTRAINT fk_knowledge_chunks_doc FOREIGN KEY (document_id) REFERENCES knowledge_documents (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- deployment and monitoring
CREATE TABLE deployments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  model_version_id BIGINT UNSIGNED NOT NULL,
  provider VARCHAR(32) NOT NULL,
  config_json TEXT NOT NULL,
  status VARCHAR(24) NOT NULL,
  port INT NULL,
  worker_pid INT NULL,
  previous_deployment_id BIGINT UNSIGNED NULL,
  approved_by BIGINT UNSIGNED NULL,
  approved_at DATETIME NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  started_at DATETIME NULL,
  stopped_at DATETIME NULL,
  last_error TEXT NULL,
  PRIMARY KEY (id),
  KEY ix_deployments_name (name, id),
  CONSTRAINT fk_deployments_model FOREIGN KEY (model_version_id) REFERENCES model_versions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE deployment_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  deployment_id BIGINT UNSIGNED NOT NULL,
  event VARCHAR(32) NOT NULL,
  details_json TEXT NULL,
  user_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_deployment_events (deployment_id, id),
  CONSTRAINT fk_deployment_events_dep FOREIGN KEY (deployment_id) REFERENCES deployments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE inference_metrics (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  deployment_id BIGINT UNSIGNED NOT NULL,
  window_start DATETIME NOT NULL,
  requests INT NOT NULL,
  errors INT NOT NULL,
  latency_p50_ms DOUBLE NULL,
  latency_p95_ms DOUBLE NULL,
  prediction_json TEXT NULL,
  PRIMARY KEY (id),
  KEY ix_inference_metrics (deployment_id, window_start),
  CONSTRAINT fk_inference_metrics_dep FOREIGN KEY (deployment_id) REFERENCES deployments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE monitoring_metrics (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  sampled_at DATETIME NOT NULL,
  cpu_percent DOUBLE NULL,
  ram_used_mb DOUBLE NULL,
  ram_total_mb DOUBLE NULL,
  gpu_percent DOUBLE NULL,
  vram_used_mb DOUBLE NULL,
  vram_total_mb DOUBLE NULL,
  gpu_temp_c DOUBLE NULL,
  disk_free_gb DOUBLE NULL,
  running_jobs INT NULL,
  PRIMARY KEY (id),
  KEY ix_monitoring_metrics_time (sampled_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE drift_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  deployment_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(32) NOT NULL,
  score DOUBLE NOT NULL,
  threshold DOUBLE NOT NULL,
  details_json TEXT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_drift_events (deployment_id, created_at),
  CONSTRAINT fk_drift_events_dep FOREIGN KEY (deployment_id) REFERENCES deployments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- administration
CREATE TABLE system_settings (
  setting_key VARCHAR(96) NOT NULL,
  value_json TEXT NOT NULL,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (setting_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE notification_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  level VARCHAR(16) NOT NULL,
  title VARCHAR(191) NOT NULL,
  body TEXT NULL,
  link VARCHAR(500) NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY ix_notification_history_time (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE backup_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  kind VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL,
  rel_path VARCHAR(500) NULL,
  size_bytes BIGINT NULL,
  sha256 CHAR(64) NULL,
  details_json TEXT NULL,
  job_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  finished_at DATETIME NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE package_registry (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  version VARCHAR(64) NOT NULL,
  kind VARCHAR(32) NOT NULL,
  rel_path VARCHAR(500) NOT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  verified TINYINT(1) NOT NULL,
  verification_json TEXT NULL,
  imported_by BIGINT UNSIGNED NULL,
  imported_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_package_registry (name, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
