import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup, testConfig, silentLog } from '../helpers.js';
import { createContext } from '../../server/context.js';
import { manualClock } from '../../server/lib/clock.js';
import { seededRandom } from '../../server/lib/rng.js';

const MIN = 60_000;
const count = (db, sql, ...a) => db.prepare(sql).pluck().get(...a);

describe('scheduler: fixtures', () => {
  let env;
  before(() => {
    env = setup();
  });
  after(() => env.close());

  test('creates 12 upcoming fixtures with 22 markets / 78 priced selections each', () => {
    const { db, scheduler } = env.ctx;
    assert.equal(scheduler.ensureFixtures(), 12);
    assert.equal(scheduler.ensureFixtures(), 0, 'nothing missing on the second call');
    const matches = db.prepare("SELECT * FROM matches WHERE status = 'scheduled' ORDER BY kickoff_at").all();
    assert.equal(matches.length, 12);
    const now = env.clock.now();
    let prev = 0;
    const teamsInUse = new Set();
    for (const m of matches) {
      assert.ok(m.kickoff_at >= now + 2 * MIN, 'kickoff at least 2 minutes ahead');
      assert.ok(m.kickoff_at - prev >= 2 * MIN || prev === 0, 'kickoffs at least 2 minutes apart');
      prev = m.kickoff_at;
      for (const t of [m.home_team_id, m.away_team_id]) {
        assert.ok(!teamsInUse.has(t), 'no team plays two matches at once');
        teamsInUse.add(t);
      }
      assert.equal(count(db, 'SELECT COUNT(*) FROM markets WHERE match_id = ?', m.id), 22);
      assert.equal(
        count(db, 'SELECT COUNT(*) FROM selections s JOIN markets mk ON mk.id = s.market_id WHERE mk.match_id = ?', m.id),
        78,
      );
      assert.equal(m.real_minutes, 10);
      assert.ok(m.lambda_home >= 0.15 && m.lambda_home <= 4);
    }
    // League rotation: fixtures spread over all four fictional leagues.
    assert.equal(new Set(matches.map((m) => m.league_name)).size, 4);
    // Every 1X2 book carries the 5% margin (implied sum between 1.05 and ~1.07).
    for (const m of matches) {
      const odds = db
        .prepare("SELECT s.odds FROM selections s JOIN markets mk ON mk.id = s.market_id WHERE mk.match_id = ? AND mk.type = '1X2'")
        .pluck()
        .all(m.id);
      const implied = odds.reduce((acc, o) => acc + 100 / o, 0);
      assert.ok(implied >= 1.05 && implied < 1.07, `implied ${implied}`);
    }
  });

  test('random walk moves λ within ±25 % of the rating value, records history, emits only changes', () => {
    const { db, engine, tx, bus } = env.ctx;
    const m = db.prepare("SELECT * FROM matches WHERE status = 'scheduled' LIMIT 1").get();
    const events = [];
    const onOdds = (e) => events.push(e);
    bus.on('odds', onOdds);
    const rand = seededRandom(3);
    for (let i = 0; i < 50; i++) tx(() => engine.walk(m.id, rand));
    bus.off('odds', onOdds);
    const after1 = db.prepare('SELECT * FROM matches WHERE id = ?').get(m.id);
    assert.notEqual(after1.lambda_home, m.lambda_home);
    // ratings-based value: stored λ at creation
    assert.ok(Math.abs(after1.lambda_home / m.lambda_home - 1) <= 0.25 + 1e-9);
    assert.ok(events.length > 0 && events.every((e) => e.matchId === m.id && e.changes.length > 0));
    // Only real changes are emitted: a new price, or an availability flip (which only happens at the
    // 1.01 / 500.00 clamps, where the engine withdraws a selection that would give the player an edge).
    for (const c of events.flatMap((e) => e.changes)) {
      assert.ok(c.o !== c.p || c.o === 101 || c.o === 50000, `no-op change emitted: ${JSON.stringify(c)}`);
    }
    const hist = count(db, 'SELECT MAX(n) FROM (SELECT COUNT(*) n FROM odds_history GROUP BY selection_id)');
    assert.ok(hist <= 50, 'history pruned to 50 per selection');
  });
});

describe('scheduler: a match from kickoff to full time', () => {
  let env;
  before(() => {
    env = setup({ clockStart: Date.UTC(2026, 5, 1, 12) });
    env.ctx.scheduler.ensureFixtures();
  });
  after(() => env.close());

  test('kickoff → 90 minutes → finished; goals = events; HT recorded; minutes are processed once', () => {
    const { db, scheduler } = env.ctx;
    const m = db.prepare("SELECT * FROM matches WHERE status = 'scheduled' ORDER BY kickoff_at LIMIT 1").get();
    env.clock.set(m.kickoff_at);
    scheduler.tick();
    assert.equal(db.prepare('SELECT status FROM matches WHERE id = ?').pluck().get(m.id), 'live');

    env.clock.set(m.kickoff_at + 30 * (10 * MIN / 90) + 1);
    scheduler.tick();
    const mid = db.prepare('SELECT * FROM matches WHERE id = ?').get(m.id);
    assert.equal(mid.minute, 30);
    assert.equal(scheduler.processMinute(m.id, 30), false, 'minute 30 cannot be processed twice');
    assert.equal(scheduler.processMinute(m.id, 35), false, 'minutes cannot be skipped');

    env.clock.set(m.kickoff_at + 10 * MIN + 1);
    scheduler.tick();
    const end = db.prepare('SELECT * FROM matches WHERE id = ?').get(m.id);
    assert.equal(end.status, 'finished');
    assert.equal(end.minute, 90);
    assert.notEqual(end.ht_home_goals, null);
    assert.ok(end.ht_home_goals <= end.home_goals && end.ht_away_goals <= end.away_goals);
    const goals = db.prepare("SELECT team, COUNT(*) n FROM match_events WHERE match_id = ? AND type = 'goal' GROUP BY team").all(m.id);
    const g = Object.fromEntries(goals.map((x) => [x.team, x.n]));
    assert.equal(g.home ?? 0, end.home_goals);
    assert.equal(g.away ?? 0, end.away_goals);
    const htGoals = db
      .prepare("SELECT COUNT(*) FROM match_events WHERE match_id = ? AND type = 'goal' AND minute <= 45 AND team = 'home'")
      .pluck()
      .get(m.id);
    assert.equal(htGoals, end.ht_home_goals);
    assert.equal(count(db, "SELECT COUNT(*) FROM markets WHERE match_id = ? AND status = 'open'", m.id), 0, 'no open market after FT');
    assert.equal(scheduler.processMinute(m.id, 91), false);
  });

  test('the scheduler tops the upcoming list back up to 12', () => {
    const { db, scheduler } = env.ctx;
    scheduler.tick();
    assert.equal(count(db, "SELECT COUNT(*) FROM matches WHERE status = 'scheduled'"), 12);
  });
});

describe('scheduler: goals suspend markets, decided markets stay closed', () => {
  let env;
  before(() => {
    // rand always 0.999 → both teams score every minute (deterministic goal storm).
    const clock = manualClock(Date.UTC(2026, 5, 1, 12));
    const config = testConfig();
    const ctx = createContext({ config, clock, rand: () => 0.999, log: silentLog });
    env = { ctx, clock, close: () => ctx.close() };
    ctx.scheduler.ensureFixtures();
  });
  after(() => env.close());

  test('goal → all markets suspended for 10 s → reopened with new odds; O0.5/BTTS decided for good', () => {
    const { db, scheduler, bus } = env.ctx;
    const m = db.prepare("SELECT * FROM matches WHERE status = 'scheduled' ORDER BY kickoff_at LIMIT 1").get();
    const minuteMs = (10 * MIN) / 90;
    const goals = [];
    bus.on('match:goal', (e) => goals.push(e));
    const before1x2 = db
      .prepare("SELECT s.key, s.odds FROM selections s JOIN markets mk ON mk.id = s.market_id WHERE mk.match_id = ? AND mk.type = '1X2'")
      .all(m.id);

    env.clock.set(m.kickoff_at);
    scheduler.tick(); // kickoff
    env.clock.set(m.kickoff_at + minuteMs);
    scheduler.tick(); // minute 1: 1-1
    const live = db.prepare('SELECT * FROM matches WHERE id = ?').get(m.id);
    assert.deepEqual([live.home_goals, live.away_goals], [1, 1]);
    assert.equal(goals.length, 2);
    assert.equal(live.suspended_until, m.kickoff_at + minuteMs + 10_000);
    assert.equal(count(db, "SELECT COUNT(*) FROM markets WHERE match_id = ? AND status = 'open'", m.id), 0, 'all suspended');

    // Just before the window ends: still suspended. Clock between minute 1 and 2.
    env.clock.set(m.kickoff_at + minuteMs + 1000);
    scheduler.tick();
    assert.equal(count(db, "SELECT COUNT(*) FROM markets WHERE match_id = ? AND status = 'open'", m.id), 0);

    const decided = db.prepare("SELECT type, line, decided FROM markets WHERE match_id = ? AND decided = 1 ORDER BY id").all(m.id);
    const names = decided.map((d) => `${d.type}${d.line ?? ''}`);
    assert.ok(names.includes('OU5') && names.includes('OU15') && names.includes('BTTS'), names.join(','));
    assert.ok(names.includes('TT_HOME5') && names.includes('TT_AWAY5'));
    assert.ok(!names.includes('1X2'));

    // CS 0-0 is impossible now → not offered.
    const cs00 = db
      .prepare("SELECT s.available FROM selections s JOIN markets mk ON mk.id = s.market_id WHERE mk.match_id = ? AND mk.type = 'CS' AND s.key = '0-0'")
      .pluck()
      .get(m.id);
    assert.equal(cs00, 0);

    const after1x2 = db
      .prepare("SELECT s.key, s.odds FROM selections s JOIN markets mk ON mk.id = s.market_id WHERE mk.match_id = ? AND mk.type = '1X2'")
      .all(m.id);
    assert.notDeepEqual(after1x2, before1x2, '1X2 repriced in-play');
  });

  test('when the goal window expires the undecided markets reopen, decided ones do not', () => {
    const { db, scheduler } = env.ctx;
    // Freeze the goal storm: replace λ so no more goals matter; just move to a time with no new minute.
    const m = db.prepare("SELECT * FROM matches WHERE status = 'live' LIMIT 1").get();
    db.prepare('UPDATE matches SET suspended_until = ? WHERE id = ?').run(env.clock.now() - 1, m.id);
    scheduler.tick();
    const open = db.prepare("SELECT type, line FROM markets WHERE match_id = ? AND status = 'open'").all(m.id);
    assert.ok(open.some((x) => x.type === '1X2'), '1X2 reopened');
    assert.ok(!open.some((x) => x.type === 'BTTS'), 'BTTS stays closed (decided)');
  });
});

describe('scheduler: restart in the middle of a match (file DB)', () => {
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kck-restart-'));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('a new process catches up from the stored minute: no duplicate minutes or goals, finishes once', () => {
    const config = testConfig({ DB_PATH: path.join(dir, 'kck.db') });
    const clock = manualClock(Date.UTC(2026, 5, 1, 12));
    const finished = [];

    const a = createContext({ config, clock, rand: seededRandom(11), log: silentLog });
    a.scheduler.ensureFixtures();
    const m = a.db.prepare("SELECT * FROM matches WHERE status = 'scheduled' ORDER BY kickoff_at LIMIT 1").get();
    const minuteMs = (10 * MIN) / 90;
    clock.set(m.kickoff_at);
    a.scheduler.tick();
    clock.set(m.kickoff_at + 40 * minuteMs + 1);
    a.scheduler.tick();
    assert.equal(a.db.prepare('SELECT minute FROM matches WHERE id = ?').pluck().get(m.id), 40);
    a.close(); // "server stops"

    clock.set(m.kickoff_at + 20 * MIN); // server down past full time
    const b = createContext({ config, clock, rand: seededRandom(12), log: silentLog });
    b.scheduler.onFinished((id) => finished.push(id));
    b.scheduler.tick();
    b.scheduler.tick();
    const end = b.db.prepare('SELECT * FROM matches WHERE id = ?').get(m.id);
    assert.equal(end.status, 'finished');
    assert.equal(end.minute, 90);
    assert.deepEqual(finished.filter((id) => id === m.id), [m.id], 'finished hook ran exactly once');
    const perMinute = b.db
      .prepare("SELECT minute, COUNT(*) n FROM match_events WHERE match_id = ? AND type IN ('ht','ft','kickoff') GROUP BY type")
      .all(m.id);
    assert.equal(perMinute.length, 3, 'one kickoff, one ht, one ft event');
    const goalEvents = b.db.prepare("SELECT COUNT(*) FROM match_events WHERE match_id = ? AND type = 'goal'").pluck().get(m.id);
    assert.equal(goalEvents, end.home_goals + end.away_goals);
    b.close();
  });
});
