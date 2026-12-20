// Match lifecycle, 24/7: fixtures → kickoff → simulated minutes (goals) → full time → settlement hook.
//
// Restart safety: every simulated minute is one transaction guarded by
//   UPDATE matches SET minute = m WHERE id = ? AND status = 'live' AND minute = m - 1
// so a minute is processed at most once, whatever the timing. After a restart the scheduler simply
// catches up to the wall-clock minute (no duplicate goals, finish/settlement happen exactly once).
import { lambdasFromRatings, minuteRates } from '../odds/model.js';
import { secureRandom, samplePoisson, randomInt } from '../../lib/rng.js';
import { LEAGUE_NAMES, ensureTeams } from './teams.js';

const WALKS_PER_TICK = 4;

export function createScheduler({ db, tx, clock, settings, bus, engine, rand = secureRandom, log = console }) {
  const hooks = { finished: [] };
  const lastWalk = new Map();
  let timer = null;
  let leagueCursor = 0;

  const q = {
    countScheduled: db.prepare("SELECT COUNT(*) FROM matches WHERE status = 'scheduled'"),
    lastKickoff: db.prepare("SELECT MAX(kickoff_at) FROM matches WHERE status IN ('scheduled','live')"),
    busyTeams: db.prepare(
      "SELECT home_team_id AS t FROM matches WHERE status IN ('scheduled','live') UNION SELECT away_team_id FROM matches WHERE status IN ('scheduled','live')",
    ),
    leagueTeams: db.prepare('SELECT * FROM teams WHERE league_name = ? ORDER BY id'),
    insertMatch: db.prepare(
      `INSERT INTO matches (league_name, home_team_id, away_team_id, kickoff_at, lambda_home, lambda_away,
                            real_minutes, source, created_at)
       VALUES (@league, @home, @away, @kickoff, @lh, @la, @realMinutes, @source, @now) RETURNING id`,
    ),
    dueKickoffs: db.prepare("SELECT id FROM matches WHERE status = 'scheduled' AND kickoff_at <= ? ORDER BY kickoff_at"),
    live: db.prepare("SELECT * FROM matches WHERE status = 'live' ORDER BY kickoff_at"),
    scheduled: db.prepare("SELECT id FROM matches WHERE status = 'scheduled' ORDER BY kickoff_at"),
    match: db.prepare('SELECT * FROM matches WHERE id = ?'),
    kickoff: db.prepare("UPDATE matches SET status = 'live', minute = 0 WHERE id = ? AND status = 'scheduled'"),
    advance: db.prepare("UPDATE matches SET minute = @m WHERE id = @id AND status = 'live' AND minute = @m - 1"),
    goals: db.prepare(
      'UPDATE matches SET home_goals = home_goals + @gh, away_goals = away_goals + @ga, suspended_until = @until WHERE id = @id',
    ),
    halfTime: db.prepare('UPDATE matches SET ht_home_goals = home_goals, ht_away_goals = away_goals WHERE id = ?'),
    fullTime: db.prepare("UPDATE matches SET status = 'finished' WHERE id = ? AND status = 'live'"),
    clearSuspension: db.prepare('UPDATE matches SET suspended_until = NULL WHERE id = ?'),
    event: db.prepare(
      `INSERT INTO match_events (match_id, minute, seq, type, team, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ),
  };

  const minuteMs = (match) => (match.real_minutes * 60_000) / 90;

  // ───────────── fixtures ─────────────

  /**
   * Create one fixture. Used by the scheduler (auto) and by admins (manual, with explicit teams/time).
   * Must run inside tx(). Returns the new match id.
   */
  function createMatch({ homeTeamId, awayTeamId, kickoffAt, source = 'auto' }) {
    const teams = db.prepare('SELECT * FROM teams WHERE id IN (?, ?)').all(homeTeamId, awayTeamId);
    const home = teams.find((t) => t.id === homeTeamId);
    const away = teams.find((t) => t.id === awayTeamId);
    if (!home || !away || homeTeamId === awayTeamId) throw new Error('invalid teams for fixture');
    const { lambdaHome, lambdaAway } = lambdasFromRatings(home, away);
    const id = q.insertMatch.get({
      league: home.league_name,
      home: homeTeamId,
      away: awayTeamId,
      kickoff: kickoffAt,
      lh: lambdaHome,
      la: lambdaAway,
      realMinutes: settings.get('match_real_minutes'),
      source,
      now: clock.now(),
    }).id;
    engine.createMarkets(id);
    tx.afterCommit(() => bus.emit('match:list', { added: [id], removed: [] }));
    return id;
  }

  /** Keep at least `min_upcoming_matches` scheduled fixtures, kicking off 2–5 minutes apart. */
  function ensureFixtures() {
    const target = settings.get('min_upcoming_matches');
    let missing = target - q.countScheduled.pluck().get();
    if (missing <= 0) return 0;
    let created = 0;
    tx(() => {
      const now = clock.now();
      const busy = new Set(q.busyTeams.pluck().all());
      let last = q.lastKickoff.pluck().get() ?? now;
      while (missing > 0) {
        let made = false;
        for (let tries = 0; tries < LEAGUE_NAMES.length && !made; tries++) {
          const league = LEAGUE_NAMES[leagueCursor % LEAGUE_NAMES.length];
          leagueCursor++;
          const free = q.leagueTeams.all(league).filter((t) => !busy.has(t.id));
          if (free.length < 2) continue;
          const i = randomInt(0, free.length - 1, rand);
          let j = randomInt(0, free.length - 2, rand);
          if (j >= i) j++;
          const kickoffAt = Math.max(now + 120_000, last + randomInt(120, 300, rand) * 1000);
          const roundedKickoff = Math.ceil(kickoffAt / 1000) * 1000;
          createMatch({ homeTeamId: free[i].id, awayTeamId: free[j].id, kickoffAt: roundedKickoff });
          busy.add(free[i].id).add(free[j].id);
          last = roundedKickoff;
          made = true;
          created++;
          missing--;
        }
        if (!made) break; // every league is fully booked
      }
    });
    return created;
  }

  // ───────────── live play ─────────────

  function kickoff(matchId) {
    tx(() => {
      if (q.kickoff.run(matchId).changes === 0) return;
      q.event.run(matchId, 0, 0, 'kickoff', null, clock.now());
      engine.reprice(matchId);
      announce(matchId);
    });
  }

  /** Simulate minute `m` of a live match. Returns false when the minute was already processed. */
  function processMinute(matchId, m) {
    return tx(() => {
      if (q.advance.run({ id: matchId, m }).changes === 0) return false;
      const match = q.match.get(matchId);
      const rates = minuteRates(match.lambda_home, match.lambda_away, m);
      const gh = samplePoisson(rates.home, rand);
      const ga = samplePoisson(rates.away, rand);
      const now = clock.now();
      const scored = [];
      if (gh + ga > 0) {
        // The goal window starts at the minute's own wall-clock time, so catch-up after a restart
        // does not suspend markets for goals that "happened" while the server was down.
        const minuteAt = match.kickoff_at + m * minuteMs(match);
        const until = minuteAt + settings.get('goal_suspend_seconds') * 1000;
        q.goals.run({ id: matchId, gh, ga, until: until > now ? until : match.suspended_until });
        let seq = 0;
        for (let k = 0; k < gh; k++) {
          q.event.run(matchId, m, ++seq, 'goal', 'home', now);
          scored.push('home');
        }
        for (let k = 0; k < ga; k++) {
          q.event.run(matchId, m, ++seq, 'goal', 'away', now);
          scored.push('away');
        }
      }
      if (m === 45) {
        q.halfTime.run(matchId);
        q.event.run(matchId, 45, 90, 'ht', null, now);
      }
      if (m === 90) {
        q.fullTime.run(matchId);
        q.event.run(matchId, 90, 99, 'ft', null, now);
      }
      engine.reprice(matchId);
      if (m === 90) for (const fn of hooks.finished) fn(matchId);
      const after = q.match.get(matchId);
      tx.afterCommit(() => {
        for (const team of scored) {
          bus.emit('match:goal', { id: matchId, team, minute: m, score: [after.home_goals, after.away_goals] });
        }
        if (m === 90) bus.emit('match:list', { added: [], removed: [matchId] });
      });
      announce(matchId);
      return true;
    });
  }

  /** Queue a match:update event with the public summary of the match (inside tx). */
  function announce(matchId) {
    const m = q.match.get(matchId);
    tx.afterCommit(() =>
      bus.emit('match:update', {
        id: m.id,
        status: m.status,
        minute: m.minute,
        score: [m.home_goals, m.away_goals],
        ht: m.ht_home_goals == null ? null : [m.ht_home_goals, m.ht_away_goals],
        suspendedUntil: m.suspended_until,
      }),
    );
  }

  function runLive() {
    const now = clock.now();
    for (const match of q.live.all()) {
      const target = Math.min(90, Math.floor((now - match.kickoff_at) / minuteMs(match)));
      for (let m = match.minute + 1; m <= target; m++) processMinute(match.id, m);
      const fresh = q.match.get(match.id);
      if (fresh.status === 'live' && fresh.suspended_until != null && fresh.suspended_until <= now) {
        tx(() => {
          q.clearSuspension.run(match.id);
          engine.reprice(match.id);
          announce(match.id);
        });
      }
    }
  }

  function runWalks() {
    const now = clock.now();
    const every = settings.get('odds_walk_seconds') * 1000;
    let done = 0;
    for (const id of q.scheduled.pluck().all()) {
      if (done >= WALKS_PER_TICK) break;
      const last = lastWalk.get(id);
      if (last === undefined) {
        // Spread first walks over the interval instead of repricing everything in one tick.
        lastWalk.set(id, now - Math.floor(rand() * every));
        continue;
      }
      if (now - last < every) continue;
      tx(() => engine.walk(id, rand));
      lastWalk.set(id, now);
      done++;
    }
  }

  /** One scheduler step. Each part is isolated so one failure does not stop the others. */
  function tick() {
    const now = clock.now();
    for (const [name, fn] of [
      ['kickoffs', () => q.dueKickoffs.pluck().all(now).forEach(kickoff)],
      ['live', runLive],
      ['fixtures', ensureFixtures],
      ['walks', runWalks],
    ]) {
      try {
        fn();
      } catch (err) {
        log.error(`[scheduler] ${name} failed:`, err);
      }
    }
  }

  return {
    tick,
    ensureFixtures,
    createMatch,
    processMinute,
    kickoff,
    onFinished(fn) {
      hooks.finished.push(fn);
    },
    start(intervalMs = 1000) {
      ensureTeams(db);
      tick();
      timer = setInterval(tick, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
