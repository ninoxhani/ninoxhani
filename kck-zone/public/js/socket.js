// Socket.IO client: reconnects, re-subscribes rooms, forwards server events to the store as `ws:<event>`.
import { io } from '/socket.io/socket.io.esm.min.js';
import { state, emit } from './store.js';

const FORWARD = [
  'balance', 'bet:placed', 'bet:settled', 'session:revoked', 'admin:activity',
  'odds', 'market:status', 'match:update', 'match:goal', 'match:list',
  'crash:state', 'crash:betting', 'crash:start', 'crash:tick', 'crash:bet', 'crash:cashout', 'crash:end',
];

let socket = null;
const rooms = new Map(); // room -> refcount

async function syncTime() {
  try {
    const t0 = Date.now();
    const serverNow = await socket.timeout(3000).emitWithAck('time');
    const t1 = Date.now();
    state.serverOffset = serverNow - (t0 + t1) / 2;
  } catch {
    /* keep previous offset */
  }
}

export function connect() {
  socket = io({ transports: ['websocket', 'polling'] });
  socket.on('connect', () => {
    state.connected = true;
    for (const room of rooms.keys()) socket.emit('sub', { room });
    syncTime();
    emit('socket', { connected: true });
  });
  socket.on('disconnect', () => {
    state.connected = false;
    emit('socket', { connected: false });
  });
  for (const ev of FORWARD) socket.on(ev, (data) => emit(`ws:${ev}`, data));
  return socket;
}

/** The session is read at handshake: reconnect after login/logout to join the right user room. */
export function reconnect() {
  if (!socket) return;
  socket.disconnect();
  socket.connect();
}

export function sub(room) {
  rooms.set(room, (rooms.get(room) ?? 0) + 1);
  if (rooms.get(room) === 1 && socket?.connected) socket.emit('sub', { room });
  return () => unsub(room);
}

export function unsub(room) {
  const n = (rooms.get(room) ?? 0) - 1;
  if (n > 0) return rooms.set(room, n);
  rooms.delete(room);
  if (socket?.connected) socket.emit('unsub', { room });
}

export function emitWithAck(event, data, ms = 3000) {
  return socket.timeout(ms).emitWithAck(event, data);
}

export const getSocket = () => socket;
