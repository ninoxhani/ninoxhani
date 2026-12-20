// Socket.IO: shares the Express session; users only ever join their own room.
import { Server } from 'socket.io';

const PUBLIC_ROOM = /^(sports|crash|match:\d{1,10})$/;

/**
 * @param {import('node:http').Server} httpServer
 * @param {ReturnType<typeof import('../context.js').createContext>} ctx
 * @param {import('express').RequestHandler} sessionMiddleware
 */
export function attachSockets(httpServer, ctx, sessionMiddleware) {
  const io = new Server(httpServer, {
    serveClient: true, // /socket.io/socket.io.esm.min.js from our own origin (CSP 'self')
    // Browsers always send Origin on cross-site XHR and WebSocket; when present it must be ours.
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      if (!origin) return cb(null, true);
      try {
        cb(null, new URL(origin).host === req.headers.host);
      } catch {
        cb(null, false);
      }
    },
  });
  io.engine.use(sessionMiddleware);

  io.on('connection', (socket) => {
    const s = socket.request.session;
    const user = s?.userId ? ctx.users.getById(s.userId) : null;
    const valid = user && user.status === 'active' && user.sessionVersion === s.sv;
    if (valid) {
      socket.data.userId = user.id;
      socket.data.role = user.role;
      socket.join(`user:${user.id}`);
      if (user.role === 'admin') socket.join('admins');
    }

    socket.on('sub', (msg) => {
      if (typeof msg?.room === 'string' && PUBLIC_ROOM.test(msg.room)) socket.join(msg.room);
    });
    socket.on('unsub', (msg) => {
      if (typeof msg?.room === 'string' && PUBLIC_ROOM.test(msg.room)) socket.leave(msg.room);
    });
    socket.on('time', (ack) => {
      if (typeof ack === 'function') ack(ctx.clock.now());
    });
  });

  const onBalance = (e) =>
    io.to(`user:${e.userId}`).emit('balance', {
      balance: e.balance,
      delta: e.delta,
      type: e.type,
      ref: e.refType ? { type: e.refType, id: e.refId } : null,
    });
  const onRevoked = (e) => {
    io.to(`user:${e.userId}`).emit('session:revoked', { reason: e.reason });
    io.in(`user:${e.userId}`).disconnectSockets(true);
  };
  const onAdminActivity = (e) => io.to('admins').emit('admin:activity', e);

  ctx.bus.on('balance', onBalance);
  ctx.bus.on('session:revoked', onRevoked);
  ctx.bus.on('admin:activity', onAdminActivity);

  return {
    io,
    close() {
      ctx.bus.off('balance', onBalance);
      ctx.bus.off('session:revoked', onRevoked);
      ctx.bus.off('admin:activity', onAdminActivity);
      return io.close();
    },
  };
}
