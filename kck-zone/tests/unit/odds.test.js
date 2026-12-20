import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  poissonVector, scoreDistribution, lambdasFromRatings, minuteRates, remainingLambdas, HT_SHARE,
} from '../../server/services/odds/model.js';
import {
  marketCatalogue, marketProbabilities, resolve, isDecided, winnerKey, CS_KEYS, HTFT_KEYS,
} from '../../server/services/odds/markets.js';
import { priceSelection, MIN_ODDS, MAX_ODDS } from '../../server/services/odds/pricing.js';
import { SETTINGS_SCHEMA } from '../../server/services/settings.js';
import { seededRandom, samplePoisson } from '../../server/lib/rng.js';

const MARGINS = SETTINGS_SCHEMA.margins.default;
const marginFor = (type) => MARGINS[{ TT_HOME: 'TT', TT_AWAY: 'TT' }[type] ?? type];
const close = (a, b, tol = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (tol ${tol})`);
const byKey = (probs) => {
  const m = new Map();
  for (const mk of probs) m.set(`${mk.type}:${mk.line ?? ''}`, mk.selections);
  return m;
};
const pmf = (l, k) => {
  let p = Math.exp(-l);
  for (let i = 1; i <= k; i++) p = (p * l) / i;
  return p;
};

const STATES = [
  { name: 'pre-match balanced', lambdaHome: 1.45, lambdaAway: 1.15 },
  { name: 'pre-match strong home', lambdaHome: 2.6, lambdaAway: 0.6 },
  { name: 'pre-match low scoring', lambdaHome: 0.7, lambdaAway: 0.65 },
  { name: 'in-play 20\' 1-0', lambdaHome: 1.4, lambdaAway: 1.2, minute: 20, score: [1, 0] },
  { name: 'in-play 44\' 0-2', lambdaHome: 1.6, lambdaAway: 1.0, minute: 44, score: [0, 2] },
  { name: 'half-time 1-1', lambdaHome: 1.3, lambdaAway: 1.3, minute: 45, score: [1, 1], htScore: [1, 1] },
  { name: 'in-play 70\' 2-1 (HT 1-1)', lambdaHome: 1.3, lambdaAway: 1.3, minute: 70, score: [2, 1], htScore: [1, 1] },
  { name: 'in-play 89\' 0-0', lambdaHome: 1.5, lambdaAway: 1.1, minute: 89, score: [0, 0], htScore: [0, 0] },
];

describe('goal model', () => {
  test('Poisson vector sums to 1 and matches the pmf below the cap', () => {
    for (const l of [0.1, 0.65, 1.3, 2.4, 4]) {
      const v = poissonVector(l);
      close(v.reduce((s, x) => s + x, 0), 1, 1e-12, `sum λ=${l}`);
      for (let k = 0; k < 10; k++) close(v[k], pmf(l, k), 1e-15, `λ=${l} k=${k}`);
    }
    assert.deepEqual([...poissonVector(0)], [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  test('score distribution sums to 1 for every state', () => {
    for (const s of STATES) {
      const total = scoreDistribution(s).entries.reduce((acc, e) => acc + e.p, 0);
      close(total, 1, 1e-12, s.name);
    }
  });

  test('pre-match FT goals per team are Poisson(λ) (halves add up exactly)', () => {
    const { entries } = scoreDistribution({ lambdaHome: 1.45, lambdaAway: 1.15 });
    const home = new Float64Array(30);
    const away = new Float64Array(30);
    for (const e of entries) {
      home[e.ft[0]] += e.p;
      away[e.ft[1]] += e.p;
    }
    for (let k = 0; k <= 9; k++) {
      close(home[k], pmf(1.45, k), 1e-12, `home k=${k}`);
      close(away[k], pmf(1.15, k), 1e-12, `away k=${k}`);
    }
  });

  test('HT goals are Poisson(0.45·λ); remaining λ shrinks with the clock', () => {
    const { entries } = scoreDistribution({ lambdaHome: 1.45, lambdaAway: 1.15 });
    let p00 = 0;
    for (const e of entries) if (e.ht[0] === 0 && e.ht[1] === 0) p00 += e.p;
    close(p00, Math.exp(-HT_SHARE * (1.45 + 1.15)), 1e-12, 'P(HT 0-0)');
    const r = remainingLambdas(2, 1, 30);
    close(r.h1.home, 0.45 * 2 * (15 / 45));
    close(r.h2.home, 0.55 * 2);
    const r2 = remainingLambdas(2, 1, 60);
    assert.equal(r2.h1.home, 0);
    close(r2.h2.home, 0.55 * 2 * (30 / 45));
    // Simulator per-minute rates add up to the full λ.
    let sum = 0;
    for (let m = 1; m <= 90; m++) sum += minuteRates(2, 1, m).home;
    close(sum, 2, 1e-12, 'Σ minute rates');
  });

  test('ratings → λ: home advantage and clamping', () => {
    const avg = { rating_attack: 1, rating_defense: 1 };
    const { lambdaHome, lambdaAway } = lambdasFromRatings(avg, avg);
    assert.ok(lambdaHome > lambdaAway);
    close(lambdaHome, 1.3 * 1.12);
    const extreme = lambdasFromRatings({ rating_attack: 9, rating_defense: 9 }, { rating_attack: 0.01, rating_defense: 9 });
    assert.equal(extreme.lambdaHome, 4);
    assert.equal(extreme.lambdaAway, 0.15);
  });
});

describe('market probabilities', () => {
  test('catalogue: 22 markets, 78 selections', () => {
    const cat = marketCatalogue();
    assert.equal(cat.length, 22);
    assert.equal(cat.reduce((s, m) => s + m.keys.length, 0), 78);
  });

  test('fair probabilities of every market sum to 1 (all states)', () => {
    for (const s of STATES) {
      for (const m of marketProbabilities(scoreDistribution(s))) {
        const keys = Object.values(m.selections);
        const sumWonLostVoid = keys.map((k) => k.won + k.lost + k.void);
        for (const x of sumWonLostVoid) close(x, 1, 1e-12);
        if (m.type === 'DNB' && keys.every((k) => k.void >= 1 - 1e-12)) continue;
        // Double chance: every result is covered by two of the three keys, so the book sums to 2.
        const expected = m.type === 'DC' ? 2 : 1;
        close(keys.reduce((acc, k) => acc + k.p, 0), expected, 1e-9, `${s.name} ${m.type}${m.line ?? ''}`);
      }
    }
  });

  test('cross-market consistency (pre-match and in-play)', () => {
    for (const s of STATES) {
      const dist = scoreDistribution(s);
      const P = byKey(marketProbabilities(dist));
      const g = (t, l, k) => P.get(`${t}:${l ?? ''}`)[k].p;
      const raw = (pred) => dist.entries.reduce((acc, e) => acc + (pred(e) ? e.p : 0), 0);
      const tag = s.name;

      close(g('DC', null, '1X'), g('1X2', null, '1') + g('1X2', null, 'X'), 1e-12, `${tag} DC 1X`);
      close(g('DC', null, '12'), g('1X2', null, '1') + g('1X2', null, '2'), 1e-12, `${tag} DC 12`);
      close(g('DC', null, 'X2'), g('1X2', null, 'X') + g('1X2', null, '2'), 1e-12, `${tag} DC X2`);
      const p1 = g('1X2', null, '1');
      const p2 = g('1X2', null, '2');
      close(g('DNB', null, '1'), p1 / (p1 + p2), 1e-12, `${tag} DNB`);
      close(g('AH', -5, 'home'), p1, 1e-12, `${tag} AH-0.5 = home win`);
      close(g('AH', 5, 'home'), g('DC', null, '1X'), 1e-12, `${tag} AH+0.5 = 1X`);
      close(g('AH', -15, 'home'), raw((e) => e.ft[0] - e.ft[1] >= 2), 1e-12, `${tag} AH-1.5`);
      close(g('AH', 25, 'away'), raw((e) => e.ft[1] - e.ft[0] >= 3), 1e-12, `${tag} AH away -2.5`);
      close(g('OU', 25, 'over'), raw((e) => e.ft[0] + e.ft[1] >= 3), 1e-12, `${tag} O2.5`);
      close(g('OU', 5, 'under'), raw((e) => e.ft[0] + e.ft[1] === 0), 1e-12, `${tag} U0.5`);
      close(g('BTTS', null, 'yes'), raw((e) => e.ft[0] > 0 && e.ft[1] > 0), 1e-12, `${tag} BTTS`);
      close(g('TT_HOME', 5, 'over'), raw((e) => e.ft[0] >= 1), 1e-12, `${tag} home O0.5`);
      close(g('TT_AWAY', 15, 'under'), raw((e) => e.ft[1] <= 1), 1e-12, `${tag} away U1.5`);
      close(g('CS', null, '1-0'), raw((e) => e.ft[0] === 1 && e.ft[1] === 0), 1e-12, `${tag} CS 1-0`);
      close(CS_KEYS.reduce((acc, k) => acc + g('CS', null, k), 0), 1, 1e-12, `${tag} CS total`);
      close(g('HT1X2', null, 'X'), raw((e) => e.ht[0] === e.ht[1]), 1e-12, `${tag} HT X`);
      // HT/FT marginals equal HT 1X2 and FT 1X2.
      for (const r of ['1', 'X', '2']) {
        const htMarg = ['1', 'X', '2'].reduce((acc, f) => acc + g('HTFT', null, `${r}/${f}`), 0);
        const ftMarg = ['1', 'X', '2'].reduce((acc, h) => acc + g('HTFT', null, `${h}/${r}`), 0);
        close(htMarg, g('HT1X2', null, r), 1e-12, `${tag} HTFT ht ${r}`);
        close(ftMarg, g('1X2', null, r), 1e-12, `${tag} HTFT ft ${r}`);
      }
    }
  });

  test('in-play: decided markets and impossible selections are detected', () => {
    const P = marketProbabilities(scoreDistribution({ lambdaHome: 1.3, lambdaAway: 1.1, minute: 30, score: [1, 1] }));
    const find = (t, l) => P.find((m) => m.type === t && m.line === l);
    assert.equal(isDecided(find('OU', 5)), true, 'O0.5 decided at 1-1');
    assert.equal(isDecided(find('OU', 15)), true, 'O1.5 decided at 1-1');
    assert.equal(isDecided(find('BTTS', null)), true, 'BTTS decided at 1-1');
    assert.equal(isDecided(find('OU', 25)), false);
    assert.equal(find('CS', null).selections['0-0'].p, 0, 'CS 0-0 impossible');
    assert.equal(find('CS', null).selections['0-1'].p, 0, 'CS 0-1 impossible');
    assert.ok(find('CS', null).selections['2-1'].p > 0);

    const H = marketProbabilities(scoreDistribution({ lambdaHome: 1.3, lambdaAway: 1.1, minute: 50, score: [1, 0], htScore: [1, 0] }));
    const ht = H.find((m) => m.type === 'HT1X2');
    assert.equal(isDecided(ht), true, 'HT market decided in the second half');
    assert.equal(ht.selections['1'].won, 1);
    const htft = H.find((m) => m.type === 'HTFT');
    assert.equal(htft.selections['X/1'].p, 0, 'HT/FT with another HT result impossible');
    assert.equal(isDecided(htft), false);

    const end = marketProbabilities(scoreDistribution({ lambdaHome: 1.3, lambdaAway: 1.1, minute: 90, score: [2, 1], htScore: [0, 1] }));
    for (const m of end) assert.equal(isDecided(m), true, `${m.type} decided at full time`);
  });
});

describe('pricing', () => {
  test('odds = floor(1 / (p·(1+m))) in hundredths, clamped 1.01–500', () => {
    // p chosen so the exact price is 1.85 at 5% margin: must not drop to 1.84 through float noise.
    assert.deepEqual(priceSelection(1 / (1.85 * 1.05), 0.05), { odds: 185, available: true });
    assert.equal(priceSelection(0.5, 0.05).odds, 190); // 1.9047.. -> 1.90
    assert.equal(priceSelection(0.0001, 0.15).odds, MAX_ODDS);
    assert.equal(priceSelection(0.97, 0.05).odds, MIN_ODDS);
    assert.equal(priceSelection(0.97, 0.05).available, true, '0.97 × 1.01 < 1');
    assert.equal(priceSelection(0.995, 0.05).available, false, '0.995 × 1.01 > 1 → not offered');
    assert.equal(priceSelection(0, 0.05).available, false);
    assert.equal(priceSelection(1, 0.05).available, false);
  });

  test('book: implied sum ≥ 1 + margin, and only slightly above it from rounding', () => {
    for (const s of STATES.slice(0, 3)) {
      for (const m of marketProbabilities(scoreDistribution(s))) {
        const margin = marginFor(m.type);
        const priced = Object.values(m.selections).map((x) => ({ ...x, ...priceSelection(x.p, margin) }));
        if (priced.some((x) => x.odds === MAX_ODDS || x.odds === MIN_ODDS || !x.available)) continue; // clamped books checked below
        const implied = priced.reduce((acc, x) => acc + 100 / x.odds, 0);
        // Upper bound: each odds is at most 0.01 below its exact value.
        const upper = priced.reduce((acc, x) => acc + 1 / (1 / (x.p * (1 + margin)) - 0.01), 0);
        assert.ok(implied >= (m.type === 'DC' ? 2 : 1) * (1 + margin) - 1e-12, `${s.name} ${m.type}${m.line ?? ''} implied ${implied}`);
        assert.ok(implied <= upper + 1e-12, `${s.name} ${m.type}${m.line ?? ''} implied ${implied} > ${upper}`);
      }
    }
  });

  test('property: across 400 random states, every offered selection keeps a house edge (p × odds < 1)', () => {
    const rand = seededRandom(7);
    let offered = 0;
    for (let i = 0; i < 400; i++) {
      const minute = Math.floor(rand() * 91);
      const score = [Math.floor(rand() * 4), Math.floor(rand() * 4)];
      const htScore = minute >= 45 ? [Math.min(score[0], Math.floor(rand() * 3)), Math.min(score[1], Math.floor(rand() * 3))] : null;
      const s = { lambdaHome: 0.3 + rand() * 3, lambdaAway: 0.3 + rand() * 3, minute, score, htScore };
      for (const m of marketProbabilities(scoreDistribution(s))) {
        const margin = marginFor(m.type);
        for (const x of Object.values(m.selections)) {
          const pr = priceSelection(x.p, margin);
          if (!pr.available) continue;
          offered++;
          assert.ok((x.p * pr.odds) / 100 < 1, `edge lost: ${m.type} p=${x.p} odds=${pr.odds}`);
          assert.ok(pr.odds >= MIN_ODDS && pr.odds <= MAX_ODDS);
        }
      }
    }
    assert.ok(offered > 10000, `offered ${offered}`);
  });
});

describe('settlement rules (resolve)', () => {
  const S = (ft, ht = [0, 0]) => ({ ft, ht });
  const cases = [
    ['1X2', null, '1', S([2, 1]), 'won'], ['1X2', null, 'X', S([2, 1]), 'lost'], ['1X2', null, 'X', S([0, 0]), 'won'],
    ['DC', null, '1X', S([1, 1]), 'won'], ['DC', null, '12', S([1, 1]), 'lost'], ['DC', null, 'X2', S([0, 3]), 'won'],
    ['DNB', null, '1', S([1, 1]), 'void'], ['DNB', null, '2', S([2, 2]), 'void'], ['DNB', null, '1', S([3, 2]), 'won'], ['DNB', null, '2', S([3, 2]), 'lost'],
    ['OU', 25, 'over', S([2, 1]), 'won'], ['OU', 25, 'under', S([2, 1]), 'lost'], ['OU', 25, 'under', S([1, 1]), 'won'], ['OU', 5, 'over', S([0, 0]), 'lost'], ['OU', 45, 'over', S([3, 2]), 'won'],
    ['BTTS', null, 'yes', S([1, 1]), 'won'], ['BTTS', null, 'no', S([3, 0]), 'won'], ['BTTS', null, 'yes', S([3, 0]), 'lost'],
    ['CS', null, '2-1', S([2, 1]), 'won'], ['CS', null, '1-2', S([2, 1]), 'lost'], ['CS', null, 'other', S([5, 0]), 'won'], ['CS', null, 'other', S([4, 4]), 'lost'], ['CS', null, '4-4', S([4, 4]), 'won'], ['CS', null, 'other', S([2, 5]), 'won'],
    ['AH', -15, 'home', S([2, 0]), 'won'], ['AH', -25, 'home', S([2, 0]), 'lost'], ['AH', -25, 'away', S([2, 0]), 'won'], ['AH', 5, 'home', S([1, 1]), 'won'], ['AH', 5, 'away', S([1, 1]), 'lost'],
    ['AH', 15, 'home', S([0, 1]), 'won'], ['AH', 15, 'home', S([0, 2]), 'lost'], ['AH', 25, 'away', S([0, 3]), 'won'], ['AH', -5, 'away', S([0, 0]), 'won'],
    ['HT1X2', null, '2', S([3, 1], [0, 1]), 'won'], ['HT1X2', null, '1', S([3, 1], [0, 1]), 'lost'],
    ['HTFT', null, '2/1', S([3, 1], [0, 1]), 'won'], ['HTFT', null, 'X/X', S([1, 1], [0, 0]), 'won'], ['HTFT', null, '1/1', S([1, 1], [1, 0]), 'lost'],
    ['TT_HOME', 15, 'over', S([2, 0]), 'won'], ['TT_HOME', 15, 'under', S([1, 4]), 'won'], ['TT_AWAY', 5, 'over', S([3, 0]), 'lost'], ['TT_AWAY', 5, 'under', S([3, 0]), 'won'],
  ];
  for (const [t, l, k, s, want] of cases) {
    test(`${t}${l == null ? '' : ` ${l / 10}`} ${k} at ${s.ht.join('-')}/${s.ft.join('-')} → ${want}`, () => {
      assert.equal(resolve(t, l, k, s), want);
    });
  }
  test('fast winnerKey agrees with resolve for every market and every score 0..12 x 0..12 (HT ≤ FT)', () => {
    let checked = 0;
    for (const m of marketCatalogue()) {
      if (winnerKey(m.type, m.line, { ht: [0, 0], ft: [0, 0] }) === undefined) {
        assert.ok(m.type === 'DC' || m.type === 'DNB', `${m.type} must have a fast path`);
        continue;
      }
      for (let fh = 0; fh <= 12; fh++) for (let fa = 0; fa <= 12; fa++) {
        for (const ht of [[0, 0], [Math.min(1, fh), 0], [0, Math.min(1, fa)], [fh, fa]]) {
          const score = { ht, ft: [fh, fa] };
          const w = winnerKey(m.type, m.line, score);
          for (const k of m.keys) {
            assert.equal(resolve(m.type, m.line, k, score), k === w ? 'won' : 'lost', `${m.type}${m.line ?? ''} ${k} ${ht}/${fh}-${fa}`);
            checked++;
          }
        }
      }
    }
    assert.ok(checked > 40000);
  });

  test('every catalogue selection resolves, and within a market exactly one key wins (except DNB void)', () => {
    for (const ft of [[0, 0], [1, 0], [2, 2], [5, 1], [0, 4]]) {
      for (const ht of [[0, 0], [1, 0], [0, 1]]) {
        if (ht[0] > ft[0] || ht[1] > ft[1]) continue;
        for (const m of marketCatalogue()) {
          const results = m.keys.map((k) => resolve(m.type, m.line, k, { ht, ft }));
          const won = results.filter((r) => r === 'won').length;
          if (m.type === 'DNB' && ft[0] === ft[1]) assert.ok(results.every((r) => r === 'void'));
          else if (m.type === 'DC') assert.equal(won, 2, 'double chance: two of three keys win');
          else assert.equal(won, 1, `${m.type}${m.line ?? ''} at ${ht}/${ft}`);
        }
      }
    }
    assert.ok(HTFT_KEYS.length === 9);
    assert.throws(() => resolve('1X2', null, 'Z', { ht: [0, 0], ft: [0, 0] }));
  });
});

describe('simulator matches the pricing model (Monte Carlo)', () => {
  test('20 000 simulated matches: 1X2 / O2.5 / BTTS / HT X frequencies match the model', () => {
    const lambdaHome = 1.55;
    const lambdaAway = 1.05;
    const rand = seededRandom(2026);
    const N = 20000;
    const counts = { home: 0, draw: 0, away: 0, over25: 0, btts: 0, htDraw: 0 };
    for (let n = 0; n < N; n++) {
      let h = 0;
      let a = 0;
      let ht = null;
      for (let minute = 1; minute <= 90; minute++) {
        const r = minuteRates(lambdaHome, lambdaAway, minute);
        h += samplePoisson(r.home, rand);
        a += samplePoisson(r.away, rand);
        if (minute === 45) ht = [h, a];
      }
      counts[h > a ? 'home' : h === a ? 'draw' : 'away']++;
      if (h + a > 2.5) counts.over25++;
      if (h > 0 && a > 0) counts.btts++;
      if (ht[0] === ht[1]) counts.htDraw++;
    }
    const P = byKey(marketProbabilities(scoreDistribution({ lambdaHome, lambdaAway })));
    const g = (t, l, k) => P.get(`${t}:${l ?? ''}`)[k].p;
    // 4 standard errors at N = 20 000 is about 0.014 for p ≈ 0.5.
    const tol = 0.014;
    close(counts.home / N, g('1X2', null, '1'), tol, 'home');
    close(counts.draw / N, g('1X2', null, 'X'), tol, 'draw');
    close(counts.away / N, g('1X2', null, '2'), tol, 'away');
    close(counts.over25 / N, g('OU', 25, 'over'), tol, 'over 2.5');
    close(counts.btts / N, g('BTTS', null, 'yes'), tol, 'btts');
    close(counts.htDraw / N, g('HT1X2', null, 'X'), tol, 'HT draw');
  });
});
