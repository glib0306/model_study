import { NextFunction, Request, Response } from 'express';
import { Db } from '../db/pool';
import { Config } from '../config';
import { PermissionCode } from '../auth/catalog';
import { resolveSession, SessionUser } from '../auth/sessions';
import { forbidden, HttpError, unauthorized } from '../lib/errors';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

/** Session token from the cookie (browser) or an Authorization: Bearer header (scripts, workers). */
export function tokenFrom(req: Request, cookieName: string): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) return header.slice(7).trim();
  const cookie = req.cookies ? req.cookies[cookieName] : undefined;
  return typeof cookie === 'string' && cookie ? cookie : null;
}

/** Attach req.user when a valid session exists. Does not reject anonymous requests. */
export function sessionMiddleware(db: Db, cfg: Config['session']) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = tokenFrom(req, cfg.cookieName);
    if (!token) return next();
    resolveSession(db, cfg, token)
      .then((user) => {
        if (user) req.user = user;
        next();
      })
      .catch(next);
  };
}

// Routes a user who must change their password may still call (full paths: req.path is relative inside mounted routers).
const PASSWORD_CHANGE_ALLOWED = new Set(['/api/v1/auth/me', '/api/v1/auth/logout', '/api/v1/auth/password/change', '/api/v1/auth/permissions']);

/** SEC-001: reject unauthenticated requests. Users flagged for a password change get only the routes above. */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(unauthorized());
  if (req.user.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.has(req.baseUrl + req.path)) {
    return next(new HttpError(403, 'password_change_required', 'Change your password before continuing'));
  }
  next();
}

/** SEC-006, SEC-007: require every listed permission. */
export function requirePermission(...perms: PermissionCode[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(unauthorized());
    const missing = perms.filter((p) => !req.user!.permissions.has(p));
    if (missing.length) return next(forbidden(`Missing permission: ${missing.join(', ')}`));
    next();
  };
}

/** Mutating requests must send JSON. With SameSite=Strict cookies this blocks cross-site form posts. */
export function requireJsonForWrites(req: Request, _res: Response, next: NextFunction): void {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const len = req.headers['content-length'];
    const hasBody = (len !== undefined && len !== '0') || req.headers['transfer-encoding'] !== undefined;
    // File uploads: raw bytes plus a custom header that cross-site forms cannot send without a CORS preflight.
    const isUpload = req.get('x-mars-upload') === '1' && req.is('application/octet-stream');
    if (hasBody && !isUpload && !req.is('application/json')) {
      return next(new HttpError(415, 'unsupported_media_type', 'Send request bodies as application/json'));
    }
  }
  next();
}

export function clientIp(req: Request): string | null {
  return (req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '') || null;
}
