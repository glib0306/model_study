import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { loadConfig } from './config';
import { createPool } from './db/pool';
import { createApp, API_PREFIX } from './app';
import { resolveSession, SessionUser } from './auth/sessions';
import { createServices } from './services/context';
import { registerHandlers } from './jobs/handlers';
import { HubEvent } from './lib/hub';

const cfg = loadConfig();
const db = createPool(cfg.db);
const services = createServices(db, cfg);
registerHandlers(services);
const app = createApp(db, cfg, services);
const server = http.createServer(app);

/**
 * WebSocket channel at /api/v1/ws: job progress, monitoring samples,
 * deployment events and notifications, filtered per user and permission.
 */
const wss = new WebSocketServer({ noServer: true });
const clients = new Map<WebSocket, { user: SessionUser; token: string }>();

function mayReceive(user: SessionUser, e: HubEvent): boolean {
  if (e.userId !== undefined && e.userId !== null) return e.userId === user.userId || (!!e.permission && user.permissions.has(e.permission));
  return !e.permission || user.permissions.has(e.permission);
}

services.hub.on('event', (e: HubEvent) => {
  const msg = JSON.stringify({ type: e.type, data: e.data });
  for (const [ws, c] of clients) if (ws.readyState === WebSocket.OPEN && mayReceive(c.user, e)) ws.send(msg);
});

// Re-check sessions every minute so revoked or expired sessions stop receiving events.
const recheck = setInterval(() => {
  for (const [ws, c] of clients) {
    resolveSession(db, cfg.session, c.token).then((u) => {
      if (!u) ws.close(4001, 'session ended');
      else c.user = u;
    }).catch(() => undefined);
  }
}, 60000);

server.on('upgrade', (req, socket, head) => {
  if (!req.url || !req.url.startsWith(`${API_PREFIX}/ws`)) return socket.destroy();
  const cookie = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${cfg.session.cookieName}=`));
  const token = cookie ? decodeURIComponent(cookie.slice(cfg.session.cookieName.length + 1)) : '';
  resolveSession(db, cfg.session, token)
    .then((user) => {
      if (!user) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        return socket.destroy();
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        clients.set(ws, { user, token });
        ws.send(JSON.stringify({ type: 'hello', userId: user.userId }));
        const ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.ping(), 30000);
        ws.on('close', () => { clearInterval(ping); clients.delete(ws); });
      });
    })
    .catch(() => socket.destroy());
});

async function main(): Promise<void> {
  await services.jobs.start();
  services.monitor.start();
  await services.deployments.start();
  server.listen(cfg.port, cfg.host, () => {
    console.log(`MARS backend listening on http://${cfg.host}:${cfg.port}${API_PREFIX}`);
    console.log(`Storage: ${services.storage.root}`);
  });
}

main().catch((e) => {
  console.error('Startup failed:', e);
  process.exit(1);
});

let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  clearInterval(recheck);
  services.jobs.stop();
  services.monitor.stop();
  services.deployments.stopAll();
  wss.clients.forEach((c) => c.close(1001, 'server shutting down'));
  server.close(() => db.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(0), 10000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
