import express from 'express';
import cookieParser from 'cookie-parser';
import { Db } from './db/pool';
import { Config } from './config';
import { errorHandler, notFound } from './lib/errors';
import { requireAuth, requireJsonForWrites, sessionMiddleware } from './middleware/auth';
import { createServices, Services } from './services/context';
import { authRouter } from './routes/auth';
import { usersRouter } from './routes/users';
import { rolesRouter } from './routes/roles';
import { auditRouter } from './routes/audit';
import { jobsRouter } from './routes/jobs';
import { modelsRouter } from './routes/models';
import { datasetsRouter } from './routes/datasets';
import { annotationRouter } from './routes/annotation';
import { trainingRouter } from './routes/training';
import { evaluationRouter } from './routes/evaluation';
import { learningRouter } from './routes/learning';
import { knowledgeRouter } from './routes/knowledge';
import { languagesRouter } from './routes/languages';
import { deploymentsRouter } from './routes/deployments';
import { monitoringRouter } from './routes/monitoring';
import { adminRouter } from './routes/admin';
import { dashboardRouter } from './routes/dashboard';

export const API_PREFIX = '/api/v1';

export function createApp(db: Db, cfg: Config, services?: Services): express.Express {
  const s = services || createServices(db, cfg);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback'); // the Next.js dev proxy runs on the same machine

  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  const api = express.Router();
  api.use(requireJsonForWrites);
  api.use(sessionMiddleware(db, cfg.session));

  api.get('/health', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ status: 'ok', database: 'ok', time: new Date().toISOString() });
    } catch {
      res.status(503).json({ status: 'degraded', database: 'unreachable', time: new Date().toISOString() });
    }
  });

  api.use('/auth', (req, res, next) => (req.path === '/login' ? next() : requireAuth(req, res, next)), authRouter(db, cfg));
  api.use(requireAuth);
  api.use('/users', usersRouter(db, cfg));
  api.use('/audit-logs', auditRouter(db));
  api.use('/jobs', jobsRouter(s));
  api.use('/models', modelsRouter(s));
  api.use('/datasets', datasetsRouter(s));
  api.use('/annotation', annotationRouter(s));
  api.use('/training', trainingRouter(s));
  api.use('/evaluations', evaluationRouter(s));
  api.use('/learning', learningRouter(s));
  api.use('/knowledge', knowledgeRouter(s));
  api.use('/deployments', deploymentsRouter(s));
  api.use('/monitoring', monitoringRouter(s));
  api.use('/admin', adminRouter(s));
  api.use('/', languagesRouter(s));
  api.use('/', dashboardRouter(s));
  api.use('/', rolesRouter(db));
  api.use((_req, _res, next) => next(notFound('Endpoint')));

  app.use(API_PREFIX, api);
  app.use(errorHandler);
  return app;
}
