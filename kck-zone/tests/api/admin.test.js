import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { setup, newAgent, registerClient, createAdminAgent } from '../helpers.js';
import { adminSubRouters } from '../../server/routes/admin/index.js';
import { checkLedger } from '../../scripts/check-ledger.js';

/** Every route on the admin sub-routers, e.g. { method: 'post', path: '/api/admin/users/1/balance' }. */
function listAdminRoutes(ctx) {
  const routes = [];
  for (const { mount, router } of adminSubRouters(ctx)) {
    for (const layer of router.stack) {
      if (!layer.route) continue;
      const p = (mount + (layer.route.path === '/' ? '' : layer.route.path)).replace(/:\w+/g, '1');
      for (const method of Object.keys(layer.route.methods)) routes.push({ method, path: `/api/admin${p}` });
    }
  }
  return routes;
}

describe('admin API', () => {
  let env;
  let admin;
  let client;
  before(async () => {
    env = setup();
    admin = await createAdminAgent(env.ctx, env.app);
    client = await registerClient(env.app, 'player1');
  });
  after(() => env.close());

  test('every admin route: 401 anonymous, 403 for a logged-in client', async () => {
    const routes = listAdminRoutes(env.ctx);
    assert.ok(routes.length >= 9, `found ${routes.length} admin routes`);
    const anon = await newAgent(env.app);
    for (const { method, path } of routes) {
      const a = await anon.send(method, path, {});
      assert.equal(a.status, 401, `${method.toUpperCase()} ${path} anonymous`);
      const c = await client.send(method, path, {});
      assert.equal(c.status, 403, `${method.toUpperCase()} ${path} as client`);
      assert.equal(c.body.error.code, 'ADMIN_ONLY');
    }
  });

  test('admin login with a valid client account gets the generic error', async () => {
    const agent = await newAgent(env.app);
    const res = await agent.send('post', '/api/admin/login', { username: 'player1', password: 'password123' });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_CREDENTIALS');
    assert.equal((await agent.get('/api/auth/me')).body.user, null);
  });

  test('credit 1000 ALL with a reason: balance, ledger (admin_credit, created_by) and audit', async () => {
    const res = await admin.send('post', `/api/admin/users/${client.user.id}/balance`, {
      direction: 'credit',
      amount: 1000,
      reason: 'Test credit',
      confirm: true,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.balance, 1500);

    const me = await client.get('/api/auth/me');
    assert.equal(me.body.user.balance, 1500);

    const row = env.ctx.db.prepare('SELECT * FROM ledger WHERE id = ?').get(res.body.ledgerId);
    assert.equal(row.type, 'admin_credit');
    assert.equal(row.amount, 1000);
    assert.equal(row.balance_after, 1500);
    assert.equal(row.created_by, admin.user.id);
    assert.equal(row.reason, 'Test credit');

    const audit = await admin.get(`/api/admin/audit?action=balance.credit&targetId=${client.user.id}`);
    assert.equal(audit.body.total, 1);
    assert.equal(audit.body.items[0].adminUsername, 'boss');
    assert.deepEqual(audit.body.items[0].payload, {
      amount: 1000,
      reason: 'Test credit',
      ledgerId: res.body.ledgerId,
      balanceAfter: 1500,
    });
  });

  test('balance adjustment requires reason, confirm:true and a positive integer amount', async () => {
    const url = `/api/admin/users/${client.user.id}/balance`;
    for (const body of [
      { direction: 'credit', amount: 100, confirm: true },
      { direction: 'credit', amount: 100, reason: '  ', confirm: true },
      { direction: 'credit', amount: 100, reason: 'ok reason' },
      { direction: 'credit', amount: 100, reason: 'ok reason', confirm: false },
      { direction: 'credit', amount: 0, reason: 'ok reason', confirm: true },
      { direction: 'credit', amount: 10.5, reason: 'ok reason', confirm: true },
      { direction: 'credit', amount: '100', reason: 'ok reason', confirm: true },
      { direction: 'steal', amount: 100, reason: 'ok reason', confirm: true },
    ]) {
      const res = await admin.send('post', url, body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal((await admin.send('post', '/api/admin/users/99999/balance', {
      direction: 'credit', amount: 5, reason: 'nobody', confirm: true,
    })).status, 404);
  });

  test('debit below 0 is refused (422) and writes neither ledger nor audit', async () => {
    const ledgerBefore = env.ctx.db.prepare('SELECT COUNT(*) FROM ledger').pluck().get();
    const auditBefore = env.ctx.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get();
    const res = await admin.send('post', `/api/admin/users/${client.user.id}/balance`, {
      direction: 'debit',
      amount: 1501,
      reason: 'Too much',
      confirm: true,
    });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'INSUFFICIENT_BALANCE');
    assert.equal(env.ctx.db.prepare('SELECT COUNT(*) FROM ledger').pluck().get(), ledgerBefore);
    assert.equal(env.ctx.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get(), auditBefore);
  });

  test('20 parallel debits of 100 on 500 ALL: exactly 5 succeed, ledger consistent', async () => {
    const victim = await registerClient(env.app, 'parallel');
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        admin.send('post', `/api/admin/users/${victim.user.id}/balance`, {
          direction: 'debit',
          amount: 100,
          reason: 'parallel debit',
          confirm: true,
        }),
      ),
    );
    const statuses = results.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 200).length, 5);
    assert.equal(statuses.filter((s) => s === 422).length, 15);
    assert.equal((await victim.get('/api/auth/me')).body.user.balance, 0);
    assert.deepEqual(checkLedger(env.ctx.db).problems, []);
  });

  test('block kills the session and login; unblock restores login', async () => {
    const target = await registerClient(env.app, 'blockme');
    assert.equal((await admin.send('post', `/api/admin/users/${admin.user.id}/block`, { reason: 'self' })).body.error.code, 'CANNOT_TARGET_SELF');

    const blocked = await admin.send('post', `/api/admin/users/${target.user.id}/block`, { reason: 'Testing block' });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.user.status, 'blocked');
    assert.equal((await target.get('/api/auth/me')).body.user, null);
    assert.equal((await target.get('/api/me/ledger')).status, 401);

    const login = await newAgent(env.app);
    const denied = await login.send('post', '/api/auth/login', { username: 'blockme', password: 'password123' });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'ACCOUNT_BLOCKED');
    // Wrong password on a blocked account still gets the generic error (no account-state leak).
    const wrong = await login.send('post', '/api/auth/login', { username: 'blockme', password: 'wrong-pass' });
    assert.equal(wrong.body.error.code, 'INVALID_CREDENTIALS');

    await admin.send('post', `/api/admin/users/${target.user.id}/unblock`, { reason: 'Testing unblock' });
    const again = await login.send('post', '/api/auth/login', { username: 'blockme', password: 'password123' });
    assert.equal(again.status, 200);

    const audit = await admin.get(`/api/admin/audit?targetType=user&targetId=${target.user.id}`);
    assert.deepEqual(audit.body.items.map((i) => i.action), ['user.unblock', 'user.block']);
  });

  test('reset password: old sessions end, new password works', async () => {
    const target = await registerClient(env.app, 'forgetful');
    const res = await admin.send('post', `/api/admin/users/${target.user.id}/reset-password`, { newPassword: 'brandnew123' });
    assert.equal(res.status, 200);
    assert.equal((await target.get('/api/auth/me')).body.user, null);
    const agent = await newAgent(env.app);
    assert.equal((await agent.send('post', '/api/auth/login', { username: 'forgetful', password: 'brandnew123' })).status, 200);
    assert.equal((await admin.send('post', `/api/admin/users/${target.user.id}/reset-password`, { newPassword: 'short' })).status, 400);
  });

  test('users search (LIKE wildcards escaped) and detail with ledger consistency', async () => {
    await registerClient(env.app, 'a_b');
    await registerClient(env.app, 'axb');
    const res = await admin.get('/api/admin/users?q=a_b');
    assert.deepEqual(res.body.items.map((u) => u.username), ['a_b']);
    const all = await admin.get('/api/admin/users?role=client&pageSize=2');
    assert.equal(all.body.items.length, 2);
    assert.ok(all.body.total >= 6);

    const d = await admin.get(`/api/admin/users/${client.user.id}`);
    assert.equal(d.body.user.balance, 1500);
    assert.equal(d.body.user.ledgerConsistent, true);
    assert.equal(d.body.user.password_hash, undefined);
    const l = await admin.get(`/api/admin/users/${client.user.id}/ledger`);
    assert.deepEqual(l.body.items.map((r) => r.type), ['admin_credit', 'signup_bonus']);
    assert.equal((await admin.get('/api/admin/users/99999')).status, 404);
  });

  test('settings: read, update with audit, invalid values refused', async () => {
    const get = await admin.get('/api/admin/settings');
    assert.equal(get.body.settings.min_stake, 50);

    const bad = await admin.send('put', '/api/admin/settings', { min_stake: -1, foo: 1 });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.details.issues.length, 2);

    const ok = await admin.send('put', '/api/admin/settings', { starting_balance: 750 });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.changed, ['starting_balance']);
    const newbie = await registerClient(env.app, 'newbie');
    assert.equal(newbie.user.balance, 750);

    const audit = await admin.get('/api/admin/audit?action=settings.update');
    assert.deepEqual(audit.body.items[0].payload, { before: { starting_balance: 500 }, after: { starting_balance: 750 } });
  });

  test('admin cannot be reached by a client even with a forged session role field', async () => {
    // Role comes from the users table on each request, not from anything the client sends.
    const res = await request(env.app).get('/api/admin/users').set('Cookie', 'kck.sid=forged');
    assert.equal(res.status, 401);
  });
});

describe('admin dashboard', () => {
  let env;
  let admin;
  before(async () => {
    env = setup();
    env.ctx.scheduler.ensureFixtures();
    admin = await createAdminAgent(env.ctx, env.app);
  });
  after(() => env.close());

  test('stakes, payouts and GGR per product agree with the ledger; open-bet exposure; users', async () => {
    const p = await registerClient(env.app, 'dash_player');
    const m = env.ctx.sports.getMatch(env.ctx.sports.listMatches({ status: 'upcoming' })[0].id);
    const s = m.markets[0].selections[0];
    const betRes = await p.send('post', '/api/bets', { type: 'single', stake: 100, selections: [{ selectionId: s.id, odds: s.odds }], idempotencyKey: 'dash-bet-1' });
    assert.equal(betRes.status, 201);
    const dice = await p.send('post', '/api/games/dice/roll', { stake: 50, target: 5000, direction: 'under', idempotencyKey: 'dash-dice-1' });
    const res = await admin.get('/api/admin/dashboard?range=today');
    assert.equal(res.status, 200);
    const d = res.body;
    assert.equal(d.byProduct.sports.stakes, 100);
    assert.equal(d.byProduct.sports.payouts, 0);
    assert.equal(d.byProduct.dice.stakes, 50);
    assert.equal(d.byProduct.dice.payouts, dice.body.round.payout);
    assert.equal(d.byProduct.dice.ggr, 50 - dice.body.round.payout);
    assert.equal(d.total.stakes, 150);
    assert.deepEqual([d.openBets.count, d.openBets.stake, d.openBets.exposure], [1, 100, betRes.body.bet.potentialWin]);
    assert.equal(d.users.total, 1);
    assert.equal(d.users.active, 1);
    assert.equal(d.virtualSupply, 500 - 150 + dice.body.round.payout);
    const rounds = await admin.get(`/api/admin/users/${p.user.id}/rounds`);
    assert.equal(rounds.body.items.length, 1);
    assert.equal((await admin.get('/api/admin/dashboard?range=7d')).body.range, '7d');
  });
});
