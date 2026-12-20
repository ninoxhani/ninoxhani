import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { io as connect } from 'socket.io-client';
import { setup, registerClient, createAdminAgent } from '../helpers.js';
import { attachSockets } from '../../server/sockets/index.js';

const cookieOf = (agent) =>
  agent.lastResponse.headers['set-cookie'].map((c) => c.split(';')[0]).find((c) => c.startsWith('kck.sid='));

function waitFor(socket, event, ms = 2000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
    socket.once(event, (data) => {
      clearTimeout(t);
      resolve(data);
    });
  });
}

describe('Socket.IO', () => {
  let env;
  let server;
  let sockets;
  let url;
  const open = [];

  const client = (cookie, extraHeaders = {}) => {
    const s = connect(url, {
      transports: ['websocket'],
      extraHeaders: { ...(cookie ? { cookie } : {}), ...extraHeaders },
      reconnection: false,
      forceNew: true,
    });
    open.push(s);
    return s;
  };

  before(async () => {
    env = setup();
    server = http.createServer(env.app);
    sockets = attachSockets(server, env.ctx, env.sessionMiddleware);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    for (const s of open) s.close();
    await sockets.close();
    env.close();
  });

  test('admin credit reaches only that user, live, with the new balance', async () => {
    const admin = await createAdminAgent(env.ctx, url);
    const alice = await registerClient(url, 'alice_ws');
    const bob = await registerClient(url, 'bob_ws');

    const sa = client(cookieOf(alice));
    const sb = client(cookieOf(bob));
    await Promise.all([waitFor(sa, 'connect'), waitFor(sb, 'connect')]);

    let bobGotEvent = false;
    sb.on('balance', () => {
      bobGotEvent = true;
    });
    const evt = waitFor(sa, 'balance');
    const res = await admin.send('post', `/api/admin/users/${alice.user.id}/balance`, {
      direction: 'credit',
      amount: 1000,
      reason: 'Socket test',
      confirm: true,
    });
    assert.equal(res.status, 200);
    const data = await evt;
    assert.deepEqual(data, { balance: 1500, delta: 1000, type: 'admin_credit', ref: { type: 'admin', id: admin.user.id } });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(bobGotEvent, false);
  });

  test('blocking a user sends session:revoked and disconnects the socket', async () => {
    const admin = await createAdminAgent(env.ctx, url, 'boss2');
    const carol = await registerClient(url, 'carol_ws');
    const sc = client(cookieOf(carol));
    await waitFor(sc, 'connect');
    const revoked = waitFor(sc, 'session:revoked');
    const disconnected = waitFor(sc, 'disconnect');
    await admin.send('post', `/api/admin/users/${carol.user.id}/block`, { reason: 'socket block' });
    assert.deepEqual(await revoked, { reason: 'blocked' });
    await disconnected;
  });

  test('anonymous sockets connect (public data) but join no user room; time sync works', async () => {
    const s = client(null);
    await waitFor(s, 'connect');
    const serverNow = await s.timeout(1000).emitWithAck('time');
    assert.equal(serverNow, env.clock.now());
    const rooms = [...(sockets.io.sockets.sockets.get(s.id)?.rooms ?? [])];
    assert.deepEqual(rooms, [s.id]);
  });

  test('client cannot join private rooms by name; public rooms are whitelisted', async () => {
    const s = client(null);
    await waitFor(s, 'connect');
    s.emit('sub', { room: 'user:1' });
    s.emit('sub', { room: 'admins' });
    s.emit('sub', { room: 'sports' });
    s.emit('sub', { room: 'match:12' });
    await s.timeout(1000).emitWithAck('time'); // ordering barrier
    const rooms = new Set(sockets.io.sockets.sockets.get(s.id).rooms);
    assert.ok(rooms.has('sports') && rooms.has('match:12'));
    assert.ok(!rooms.has('user:1') && !rooms.has('admins'));
  });

  test('connection from a foreign Origin is refused', async () => {
    const s = client(null, { origin: 'https://evil.example' });
    const err = await waitFor(s, 'connect_error');
    assert.ok(err);
  });
});
