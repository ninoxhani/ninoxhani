import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import request from 'supertest';
import { io as connect } from 'socket.io-client';
import { setup } from '../helpers.js';
import { attachSockets } from '../../server/sockets/index.js';
import { seededRandom } from '../../server/lib/rng.js';

const MIN = 60_000;

function waitFor(socket, event, pred = () => true, ms = 2000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
    const h = (data) => {
      if (!pred(data)) return;
      clearTimeout(t);
      socket.off(event, h);
      resolve(data);
    };
    socket.on(event, h);
  });
}

describe('sports API', () => {
  let env;
  before(() => {
    env = setup({ clockStart: Date.UTC(2026, 5, 1, 12) });
    env.ctx.scheduler.ensureFixtures();
  });
  after(() => env.close());

  test('upcoming list: 12 matches with the three main markets and +N count', async () => {
    const res = await request(env.app).get('/api/sports/matches?status=upcoming');
    assert.equal(res.status, 200);
    assert.equal(res.body.matches.length, 12);
    const m = res.body.matches[0];
    assert.ok(m.home.name && m.away.name && m.league.startsWith('Liga '));
    assert.equal(m.marketCount, 22);
    assert.deepEqual(m.markets.map((x) => `${x.type}${x.line ?? ''}`), ['1X2', 'OU25', 'BTTS']);
    assert.deepEqual(m.markets[0].selections.map((s) => s.key), ['1', 'X', '2'], 'catalogue order, not object order');
    assert.ok(m.markets[0].selections.every((s) => Number.isInteger(s.odds) && s.odds >= 101 && s.available));
    for (let i = 1; i < res.body.matches.length; i++) {
      assert.ok(res.body.matches[i].kickoffAt >= res.body.matches[i - 1].kickoffAt, 'sorted by kickoff');
    }
  });

  test('league filter, validation, leagues summary', async () => {
    const all = (await request(env.app).get('/api/sports/matches?status=upcoming')).body.matches;
    const league = all[0].league;
    const f = await request(env.app).get(`/api/sports/matches?status=upcoming&league=${encodeURIComponent(league)}`);
    assert.ok(f.body.matches.length >= 1 && f.body.matches.every((m) => m.league === league));
    assert.equal((await request(env.app).get('/api/sports/matches?status=bogus')).status, 400);
    const leagues = await request(env.app).get('/api/sports/leagues');
    assert.equal(leagues.body.leagues.reduce((s, l) => s + l.upcoming, 0), 12);
  });

  test('match detail: 22 markets in catalogue order, every key, history; 404', async () => {
    const id = (await request(env.app).get('/api/sports/matches?status=upcoming')).body.matches[0].id;
    const res = await request(env.app).get(`/api/sports/matches/${id}`);
    assert.equal(res.status, 200);
    const mk = res.body.match.markets;
    assert.equal(mk.length, 22);
    assert.equal(mk[0].type, '1X2');
    assert.deepEqual(mk.find((x) => x.type === 'HTFT').selections.map((s) => s.key), ['1/1', '1/X', '1/2', 'X/1', 'X/X', 'X/2', '2/1', '2/X', '2/2']);
    assert.equal(mk.find((x) => x.type === 'CS').selections.length, 26);
    assert.deepEqual(mk.filter((x) => x.type === 'AH').map((x) => x.line), [-25, -15, -5, 5, 15, 25]);
    const selId = mk[0].selections[0].id;
    const h = await request(env.app).get(`/api/sports/selections/${selId}/history`);
    assert.ok(h.body.history.length >= 1);
    assert.equal((await request(env.app).get('/api/sports/matches/999999')).status, 404);
  });

  test('live and finished lists follow the clock', async () => {
    const { scheduler } = env.ctx;
    const first = (await request(env.app).get('/api/sports/matches?status=upcoming')).body.matches[0];
    env.clock.set(first.kickoffAt + 20 * (10 * MIN / 90) + 1);
    scheduler.tick();
    const live = await request(env.app).get('/api/sports/matches?status=live');
    const lm = live.body.matches.find((m) => m.id === first.id);
    assert.equal(lm.status, 'live');
    assert.equal(lm.minute, 20);
    env.clock.set(first.kickoffAt + 10 * MIN + 5);
    scheduler.tick();
    const results = await request(env.app).get('/api/sports/results');
    assert.ok(results.body.matches.some((m) => m.id === first.id && m.status === 'finished'));
  });
});

describe('sports over Socket.IO', () => {
  let env;
  let server;
  let sockets;
  let url;
  const open = [];
  const client = () => {
    const s = connect(url, { transports: ['websocket'], reconnection: false, forceNew: true });
    open.push(s);
    return s;
  };

  before(async () => {
    env = setup({ clockStart: Date.UTC(2026, 5, 1, 12) });
    env.ctx.scheduler.ensureFixtures();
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

  test('odds changes: match room gets everything, sports room only main markets', async () => {
    const { db, engine, tx } = env.ctx;
    const m = db.prepare("SELECT id FROM matches WHERE status = 'scheduled' ORDER BY kickoff_at LIMIT 1").get();
    const mainIds = new Set(
      db.prepare("SELECT id FROM markets WHERE match_id = ? AND ((type = '1X2') OR (type = 'OU' AND line = 25) OR type = 'BTTS')").pluck().all(m.id),
    );
    const listSock = client();
    const matchSock = client();
    await Promise.all([waitFor(listSock, 'connect'), waitFor(matchSock, 'connect')]);
    listSock.emit('sub', { room: 'sports' });
    matchSock.emit('sub', { room: `match:${m.id}` });
    await Promise.all([listSock.timeout(1000).emitWithAck('time'), matchSock.timeout(1000).emitWithAck('time')]);

    const gotMatch = waitFor(matchSock, 'odds', (e) => e.matchId === m.id);
    const gotList = waitFor(listSock, 'odds', (e) => e.matchId === m.id);
    // Walk until the main markets move (a single step may leave them unchanged after rounding).
    const rand = seededRandom(5);
    for (let i = 0; i < 20; i++) tx(() => engine.walk(m.id, rand));
    const [full, main] = await Promise.all([gotMatch, gotList]);
    assert.ok(full.changes.length >= main.changes.length);
    assert.ok(main.changes.every((c) => mainIds.has(c.m)), 'sports room only receives main markets');
    assert.ok(full.changes.some((c) => !mainIds.has(c.m)), 'match room receives other markets too');
    assert.ok(full.changes.every((c) => 'main' in c === false && typeof c.o === 'number' && typeof c.a === 'boolean'));
  });

  test('kickoff and minutes push match:update to subscribers', async () => {
    const { db, scheduler } = env.ctx;
    const m = db.prepare("SELECT * FROM matches WHERE status = 'scheduled' ORDER BY kickoff_at LIMIT 1").get();
    const s = client();
    await waitFor(s, 'connect');
    s.emit('sub', { room: 'sports' });
    await s.timeout(1000).emitWithAck('time');
    const kicked = waitFor(s, 'match:update', (e) => e.id === m.id && e.status === 'live');
    env.clock.set(m.kickoff_at);
    scheduler.tick();
    await kicked;
    const minute5 = waitFor(s, 'match:update', (e) => e.id === m.id && e.minute === 5);
    env.clock.set(m.kickoff_at + 5 * (10 * MIN / 90) + 1);
    scheduler.tick();
    const upd = await minute5;
    assert.equal(upd.status, 'live');
    assert.equal(upd.score.length, 2);
  });
});
