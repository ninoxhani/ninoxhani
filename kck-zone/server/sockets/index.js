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

  // Sports: the match room gets every change; the `sports` (list) room only the main markets.
  const strip = ({ main, ...rest }) => rest;
  const onOdds = ({ matchId, changes }) => {
    io.to(`match:${matchId}`).emit('odds', { matchId, changes: changes.map(strip) });
    const main = changes.filter((c) => c.main).map(strip);
    if (main.length) io.to('sports').emit('odds', { matchId, changes: main });
  };
  const onMarketStatus = ({ matchId, statuses }) => {
    io.to(`match:${matchId}`).emit('market:status', { matchId, statuses: statuses.map(strip) });
    const main = statuses.filter((x) => x.main).map(strip);
    if (main.length) io.to('sports').emit('market:status', { matchId, statuses: main });
  };
  const toMatchAndList = (event) => (e) => io.to('sports').to(`match:${e.id}`).emit(event, e);
  const onMatchUpdate = toMatchAndList('match:update');
  const onGoal = toMatchAndList('match:goal');
  const onMatchList = (e) => io.to('sports').emit('match:list', e);

  const onBetPlaced = (e) => io.to(`user:${e.userId}`).emit('bet:placed', { betId: e.bet.id, status: e.bet.status });
  const onBetSettled = (e) =>
    io.to(`user:${e.userId}`).emit('bet:settled', { betId: e.betId, status: e.status, payout: e.payout });

  const handlers = {
    balance: onBalance,
    'bet:placed': onBetPlaced,
    'bet:settled': onBetSettled,
    'session:revoked': onRevoked,
    'admin:activity': onAdminActivity,
    odds: onOdds,
    'market:status': onMarketStatus,
    'match:update': onMatchUpdate,
    'match:goal': onGoal,
    'match:list': onMatchList,
  };
  for (const [event, fn] of Object.entries(handlers)) ctx.bus.on(event, fn);

  return {
    io,
    close() {
      for (const [event, fn] of Object.entries(handlers)) ctx.bus.off(event, fn);
      return io.close();
    },
  };
}
