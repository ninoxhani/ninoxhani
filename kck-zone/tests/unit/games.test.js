import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as S from '../../server/services/games/fair.js';
import * as C from '../../public/js/fair/core.js';
import {
  diceWinCount, diceMultiplier, diceWins, minesMultiplier, rouletteCoverage, roulettePayout, RED, LEGAL,
} from '../../server/services/games/instant.js';

const seedOf = (i) => crypto.createHash('sha256').update(`server-${i}`).digest('hex');

describe('provably fair: server and browser verifier agree', () => {
  test('floats and every game outcome are identical for 40 random seed/nonce vectors', async () => {
    for (let i = 0; i < 40; i++) {
      const server = seedOf(i);
      const client = `client${i}`;
      const nonce = i * 7;
      const a = S.floats(server, client, nonce, 24);
      const b = await C.floats(server, client, nonce, 24);
      assert.deepEqual(a, b);
      assert.equal(S.diceRoll(a[0]), C.diceRoll(b[0]));
      assert.equal(S.rouletteNumber(a[0]), C.rouletteNumber(b[0]));
      assert.deepEqual(S.minePositions(a, 1 + (i % 24)), C.minePositions(b, 1 + (i % 24)));
      assert.equal(S.crashPoint(server, 'salt', 300), await C.crashPoint(server, 'salt', 300));
      assert.equal(S.sha256Hex(server), await C.sha256Hex(server));
    }
  });

  test('specification vector: HMAC-SHA256(serverSeed, "client:nonce:cursor"), 4 bytes per float', () => {
    const server = 'a'.repeat(64);
    const b = crypto.createHmac('sha256', server).update('my-seed:5:0').digest();
    const f0 = b[0] / 256 + b[1] / 65536 + b[2] / 16777216 + b[3] / 4294967296;
    const f8 = (() => {
      const c = crypto.createHmac('sha256', server).update('my-seed:5:1').digest();
      return c[0] / 256 + c[1] / 65536 + c[2] / 16777216 + c[3] / 4294967296;
    })();
    const fl = S.floats(server, 'my-seed', 5, 9);
    assert.equal(fl[0], f0);
    assert.equal(fl[8], f8, 'ninth float comes from cursor 1');
    assert.ok(fl.every((f) => f >= 0 && f < 1));
  });

  test('mine positions: distinct cells in 0..24, count = mines', () => {
    for (let m = 1; m <= 24; m++) {
      const pos = S.minePositions(S.floats(seedOf(m), 'c', m, 24), m);
      assert.equal(pos.length, m);
      assert.equal(new Set(pos).size, m);
      assert.ok(pos.every((p) => p >= 0 && p <= 24));
    }
  });
});

describe('game math', () => {
  test('dice: win count, multiplier = (1 − edge) × 100 / chance, RTP never above 1 − edge', () => {
    assert.equal(diceWinCount(5000, 'under'), 5000);
    assert.equal(diceWinCount(5000, 'over'), 4999);
    assert.equal(diceMultiplier(5000, 0.01), 19800); // 50 % → 1.98x
    assert.equal(diceMultiplier(4950, 0.01), 20000); // 49.5 % → 2.00x
    assert.equal(diceMultiplier(200, 0.01), 495000); // 2 % → 49.5x
    assert.equal(diceMultiplier(9800, 0.01), 10102); // 98 % → 1.0102x
    assert.ok(diceWins(4999, 5000, 'under') && !diceWins(5000, 5000, 'under'));
    assert.ok(diceWins(5001, 5000, 'over') && !diceWins(5000, 5000, 'over'));
    for (let count = 200; count <= 9800; count++) {
      const rtp = (count / 10000) * (diceMultiplier(count, 0.01) / 10000);
      assert.ok(rtp <= 0.99 + 1e-12 && rtp > 0.99 - 1e-3, `count ${count}: ${rtp}`);
    }
  });

  test('mines: multiplier = (1 − edge) × Π (25 − i)/(25 − mines − i)', () => {
    assert.equal(minesMultiplier(3, 1, 0.01), Math.floor((9900 * 25) / 22));
    assert.equal(minesMultiplier(1, 24, 0.01), 9900 * 25); // all 24 safe cells with 1 mine → 24.75x
    assert.equal(minesMultiplier(24, 1, 0.01), 9900 * 25); // one pick with 24 mines → 24.75x
    const exact = (m, k) => {
      let x = 0.99;
      for (let i = 0; i < k; i++) x *= (25 - i) / (25 - m - i);
      return x;
    };
    for (const [m, k] of [[3, 5], [5, 4], [10, 7], [12, 13]]) {
      assert.ok(Math.abs(minesMultiplier(m, k, 0.01) / 10000 - exact(m, k)) < 1e-4 * Math.max(1, exact(m, k)));
    }
  });

  test('roulette: every legal layout pays 36/n; illegal layouts are refused; outside bets lose on 0', () => {
    assert.equal(LEGAL.straight.size, 37);
    assert.equal(LEGAL.split.size, 60); // 57 inside splits + 0-1, 0-2, 0-3
    assert.equal(LEGAL.street.size, 14); // 12 streets + 2 trios with zero
    assert.equal(LEGAL.corner.size, 23); // 22 corners + first four
    assert.equal(LEGAL.line.size, 11);
    assert.equal(RED.size, 18);
    const bet = (kind, extra, amount = 10) => ({ kind, ...extra, amount, coverage: rouletteCoverage({ kind, ...extra }) });
    assert.equal(roulettePayout([bet('straight', { numbers: [17] })], 17), 360);
    assert.equal(roulettePayout([bet('split', { numbers: [17, 20] })], 20), 180);
    assert.equal(roulettePayout([bet('street', { numbers: [16, 17, 18] })], 18), 120);
    assert.equal(roulettePayout([bet('corner', { numbers: [17, 18, 20, 21] })], 21), 90);
    assert.equal(roulettePayout([bet('line', { numbers: [13, 14, 15, 16, 17, 18] })], 13), 60);
    assert.equal(roulettePayout([bet('dozen', { value: 2 })], 24), 30);
    assert.equal(roulettePayout([bet('column', { value: 1 })], 34), 30);
    for (const k of ['red', 'black', 'odd', 'even', 'low', 'high']) {
      assert.equal(roulettePayout([bet(k, {})], 0), 0, `${k} loses on zero`);
      assert.equal(rouletteCoverage({ kind: k }).length, 18);
    }
    assert.equal(roulettePayout([bet('red', {})], 1), 20);
    assert.equal(roulettePayout([bet('black', {})], 2), 20);
    for (const illegal of [
      { kind: 'split', numbers: [3, 4] },
      { kind: 'split', numbers: [1, 5] },
      { kind: 'street', numbers: [2, 3, 4] },
      { kind: 'corner', numbers: [3, 4, 6, 7] },
      { kind: 'line', numbers: [2, 3, 4, 5, 6, 7] },
      { kind: 'straight', numbers: [37] },
      { kind: 'dozen', value: 4 },
      { kind: 'jackpot' },
    ]) {
      assert.throws(() => rouletteCoverage(illegal), (e) => e.code === 'ILLEGAL_BET', JSON.stringify(illegal));
    }
    // Multiple chips on one spin: theoretical RTP of any combination is 36/37.
    const chips = [bet('straight', { numbers: [7] }, 5), bet('red', {}, 20), bet('dozen', { value: 3 }, 15)];
    let total = 0;
    for (let n = 0; n <= 36; n++) total += roulettePayout(chips, n);
    assert.equal(total / 37 / 40, 36 / 37);
  });

  test('crash: formula, floor at 1.00x, cap, curve and timing', () => {
    assert.equal(S.crashFromU(0, 300), 100);
    assert.equal(S.crashFromU(0.5, 300), 194);
    // 1 − 0.990234375 = 0.009765625 exactly in binary: 9700 / 0.9765625 = 9932.8 → 99.32x
    assert.equal(S.crashFromU(0.990234375, 300), 9932);
    assert.equal(S.crashFromU(1 - 1e-12, 300), S.MAX_CRASH);
    assert.equal(S.crashMultiplierAt(0), 100);
    assert.equal(S.crashMultiplierAt(S.crashTimeFor(200)), 200);
    assert.ok(S.crashMultiplierAt(S.crashTimeFor(200) - 1) < 200);
    assert.ok(Math.abs(S.crashTimeFor(200) - Math.log(2) / 0.00006) < 1e-6);
  });
});

describe('empirical RTP over 100 000 rounds (fixed seeds)', () => {
  const N = 100_000;
  const server = seedOf('rtp');
  const tol = (sd) => 4 * sd / Math.sqrt(N); // 4 standard errors

  test('dice 49.5 % under (edge 1 %): RTP ≈ 0.99', () => {
    const count = 4950;
    const mult = diceMultiplier(count, 0.01);
    let paid = 0;
    for (let n = 0; n < N; n++) {
      const roll = S.diceRoll(S.floats(server, 'dice', n, 1)[0]);
      if (diceWins(roll, count, 'under')) paid += mult / 10000;
    }
    const rtp = paid / N;
    assert.ok(Math.abs(rtp - 0.99) < tol(1), `dice RTP ${rtp}`);
  });

  test('roulette red (European): RTP ≈ 36/37; every number appears', () => {
    const red = { kind: 'red', amount: 1, coverage: rouletteCoverage({ kind: 'red' }) };
    let paid = 0;
    const seen = new Array(37).fill(0);
    for (let n = 0; n < N; n++) {
      const num = S.rouletteNumber(S.floats(server, 'roulette', n, 1)[0]);
      seen[num]++;
      paid += roulettePayout([red], num);
    }
    assert.ok(Math.abs(paid / N - 36 / 37) < tol(1), `roulette RTP ${paid / N}`);
    assert.ok(seen.every((c) => Math.abs(c - N / 37) < 6 * Math.sqrt(N / 37)), 'uniform numbers');
  });

  test('mines 3 mines, cash out after 2 picks (edge 1 %): RTP ≈ 0.99', () => {
    const mult = minesMultiplier(3, 2, 0.01) / 10000;
    let paid = 0;
    for (let n = 0; n < N; n++) {
      const mines = S.minePositions(S.floats(server, 'mines', n, 24), 3);
      if (!mines.includes(0) && !mines.includes(1)) paid += mult; // player always opens cells 0 and 1
    }
    assert.ok(Math.abs(paid / N - 0.99) < tol(0.6), `mines RTP ${paid / N}`);
  });

  test('KÇK Rocket (edge 3 %): RTP ≈ 0.97 for auto cash-out at 2.00x and at 1.50x', () => {
    let paid2 = 0;
    let paid15 = 0;
    for (let n = 0; n < N; n++) {
      const crash = S.crashPoint(seedOf(`crash-${n}`), 'salt', 300);
      if (crash >= 200) paid2 += 2;
      if (crash >= 150) paid15 += 1.5;
    }
    assert.ok(Math.abs(paid2 / N - 0.97) < tol(1), `crash@2x RTP ${paid2 / N}`);
    assert.ok(Math.abs(paid15 / N - 0.97) < tol(0.75), `crash@1.5x RTP ${paid15 / N}`);
  });
});
