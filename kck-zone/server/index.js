// Entry point: config → db + services → HTTP app → Socket.IO → listen.
import http from 'node:http';
import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { createApp } from './app.js';
import { attachSockets } from './sockets/index.js';

const config = loadConfig();
const ctx = createContext({ config });
const { app, sessionMiddleware } = createApp(ctx);
const server = http.createServer(app);
const sockets = attachSockets(server, ctx, sessionMiddleware);

server.listen(config.port, config.host, () => {
  ctx.provider.start();
  ctx.crash.start();
  console.log(`KÇK Zone (DEMO — virtual money only) on http://localhost:${config.port}  [${config.env}]`);
  console.log(`Admin panel: http://localhost:${config.port}/admin`);
});

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, shutting down...`);
  // io.close() also closes the HTTP server and waits for open connections.
  sockets.close().finally(() => {
    ctx.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
