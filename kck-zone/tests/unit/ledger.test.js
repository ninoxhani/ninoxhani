import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { setup, testConfig } from '../helpers.js';
import { createContext } from '../../server/context.js';
import { checkLedger } from '../../scripts/check-ledger.js';

describe('ledger service', () => {
  let env;
  let userId;
  before(async () => {
    env = setup();
    userId = (await env.ctx.users.register({ username: 'alice', password: 'password123' })).id;
  });
  after(() => env.close());

  const balanceOf = (id) => env.ctx.db.prepare('SELECT balance FROM users WHERE id = ?').pluck().get(id);

  test('signup bonus = starting balance, written as signup_bonus', () => {
    assert.equal(balanceOf(userId), 500);
    const rows = env.ctx.db.prepare('SELECT * FROM ledger WHERE user_id = ?').all(userId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, 'signup_bonus');
    assert.equal(rows[0].amount, 500);
    assert.equal(rows[0].balance_after, 500);
  });

  test('refuses to run outside a transaction', () => {
    assert.throws(() => env.ctx.ledger.apply({ userId, amount: 10, type: 'admin_credit' }), /inside tx/);
  });

  test('credit and debit keep balance_after in step', () => {
    const { tx, ledger } = env.ctx;
    const a = tx(() => ledger.apply({ userId, amount: 250, type: 'admin_credit', refType: 'admin', refId: 1 }));
    assert.equal(a.balance, 750);
    const b = tx(() => ledger.apply({ userId, amount: -50, type: 'bet_stake', refType: 'bet', refId: 1 }));
    assert.equal(b.balance, 700);
    assert.equal(balanceOf(userId), 700);
  });

  test('a debit larger than the balance is refused and changes nothing', () => {
    const { tx, ledger, db } = env.ctx;
    const rowsBefore = db.prepare('SELECT COUNT(*) FROM ledger').pluck().get();
    assert.throws(
      () => tx(() => ledger.apply({ userId, amount: -701, type: 'admin_debit', refType: 'admin', refId: 1 })),
      (err) => err.code === 'INSUFFICIENT_BALANCE' && err.status === 422 && err.details.balance === 700,
    );
    assert.equal(balanceOf(userId), 700);
    assert.equal(db.prepare('SELECT COUNT(*) FROM ledger').pluck().get(), rowsBefore);
  });

  test('debit down to exactly 0 is allowed', async () => {
    const { tx, ledger } = env.ctx;
    const u = await env.ctx.users.register({ username: 'zero', password: 'password123' });
    const r = tx(() => ledger.apply({ userId: u.id, amount: -500, type: 'admin_debit', refType: 'admin', refId: 1 }));
    assert.equal(r.balance, 0);
  });

  test('sign rules, unknown type and non-integer amounts are rejected', () => {
    const { tx, ledger } = env.ctx;
    const bad = [
      { amount: 10, type: 'bet_stake' },
      { amount: -10, type: 'bet_win' },
      { amount: 10, type: 'jackpot' },
      { amount: 10.5, type: 'admin_credit' },
      { amount: 0, type: 'admin_credit' },
      { amount: 2 ** 53, type: 'admin_credit' },
    ];
    for (const e of bad) assert.throws(() => tx(() => ledger.apply({ userId, ...e })), undefined, JSON.stringify(e));
    assert.equal(balanceOf(userId), 700);
  });

  test('the same bet cannot be paid twice: second bet_win rolls back the whole transaction', () => {
    const { tx, ledger } = env.ctx;
    tx(() => ledger.apply({ userId, amount: 185, type: 'bet_win', refType: 'bet', refId: 42 }));
    assert.equal(balanceOf(userId), 885);
    assert.throws(
      () => tx(() => ledger.apply({ userId, amount: 185, type: 'bet_win', refType: 'bet', refId: 42 })),
      (err) => err.code === 'LEDGER_DUPLICATE',
    );
    assert.equal(balanceOf(userId), 885);
  });

  test('ledger rows cannot be updated or deleted', () => {
    const { db } = env.ctx;
    assert.throws(() => db.prepare('UPDATE ledger SET amount = 1').run(), /append-only/);
    assert.throws(() => db.prepare('DELETE FROM ledger').run(), /append-only/);
  });

  test('balance event fires only after commit, never for a rolled back transaction', () => {
    const { tx, ledger, bus } = env.ctx;
    const seen = [];
    const listener = (e) => seen.push(e);
    bus.on('balance', listener);
    try {
      assert.throws(() =>
        tx(() => {
          ledger.apply({ userId, amount: 100, type: 'admin_credit', refType: 'admin', refId: 1 });
          assert.equal(seen.length, 0, 'not emitted before commit');
          throw new Error('boom');
        }),
      );
      assert.equal(seen.length, 0, 'not emitted after rollback');
      tx(() => ledger.apply({ userId, amount: 100, type: 'admin_credit', refType: 'admin', refId: 1 }));
      assert.equal(seen.length, 1);
      assert.equal(seen[0].balance, 985);
      assert.equal(seen[0].delta, 100);
    } finally {
      bus.off('balance', listener);
    }
  });

  test('check-ledger passes, then detects a tampered balance', () => {
    const { db } = env.ctx;
    assert.deepEqual(checkLedger(db).problems, []);
    db.prepare('UPDATE users SET balance = balance + 1 WHERE id = ?').run(userId);
    const r = checkLedger(db);
    assert.equal(r.ok, false);
    assert.match(r.problems[0], /balance 986 != ledger sum 985/);
    db.prepare('UPDATE users SET balance = balance - 1 WHERE id = ?').run(userId);
  });
});

describe('ledger under real concurrency (4 threads, separate connections, one DB file)', () => {
  let dir;
  let dbPath;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kck-ledger-'));
    dbPath = path.join(dir, 'kck.db');
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('1000 ALL, 4 workers x 60 debits of 10: exactly 100 succeed, balance 0, ledger consistent', async () => {
    const config = testConfig({ DB_PATH: dbPath });
    const ctx = createContext({ config });
    const user = await ctx.users.register({ username: 'race', password: 'password123' });
    ctx.tx(() => ctx.ledger.apply({ userId: user.id, amount: 500, type: 'admin_credit', refType: 'admin', refId: 1 }));
    ctx.close();

    const workerFile = new URL('./ledger-worker.js', import.meta.url);
    const results = await Promise.all(
      [0, 1, 2, 3].map(
        () =>
          new Promise((resolve, reject) => {
            const w = new Worker(workerFile, { workerData: { dbPath, userId: user.id, attempts: 60, amount: 10 } });
            w.once('message', resolve);
            w.once('error', reject);
          }),
      ),
    );
    const ok = results.reduce((s, r) => s + r.ok, 0);
    const refused = results.reduce((s, r) => s + r.refused, 0);
    const otherErrors = results.flatMap((r) => r.errors);
    assert.deepEqual(otherErrors, []);
    assert.equal(ok, 100);
    assert.equal(refused, 140);

    const check = createContext({ config });
    try {
      assert.equal(check.db.prepare('SELECT balance FROM users WHERE id = ?').pluck().get(user.id), 0);
      assert.deepEqual(checkLedger(check.db).problems, []);
    } finally {
      check.close();
    }
  });
});
