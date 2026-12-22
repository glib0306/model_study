import { Db } from '../db/pool';
import { Config } from '../config';
import { Hub } from '../lib/hub';
import { Storage } from '../lib/storage';
import { JobRunner } from '../jobs/runner';
import { MonitorService } from './monitor';
import { DeploymentManager } from './deployments';

/** Everything route modules need, created once per process. */
export interface Services {
  db: Db;
  cfg: Config;
  storage: Storage;
  hub: Hub;
  jobs: JobRunner;
  monitor: MonitorService;
  deployments: DeploymentManager;
}

export function createServices(db: Db, cfg: Config): Services {
  const storage = new Storage(cfg.storageRoot);
  storage.ensureLayout();
  const hub = new Hub();
  const jobs = new JobRunner(db, cfg, storage, hub);
  const monitor = new MonitorService(db, cfg, storage, hub, jobs);
  const deployments = new DeploymentManager(db, cfg, storage, hub);
  return { db, cfg, storage, hub, jobs, monitor, deployments };
}
