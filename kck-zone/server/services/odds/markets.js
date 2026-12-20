// Market catalogue + result rules.
// The SAME `resolve` function is used (a) to compute each selection's probability from the score
// distribution and (b) to settle bets in Phase 3, so a price can never disagree with its settlement.
//
// Lines are integers in tenths: 25 = 2.5, -15 = -1.5. Asian handicap lines apply to the HOME team
// (home -1.5 ⇔ away +1.5); only half lines are offered, so there is never a push.

export const OU_LINES = [5, 15, 25, 35, 45];
export const AH_LINES = [-25, -15, -5, 5, 15, 25];
export const TT_LINES = [5, 15];
export const CS_KEYS = (() => {
  const k = [];
  for (let h = 0; h <= 4; h++) for (let a = 0; a <= 4; a++) k.push(`${h}-${a}`);
  k.push('other');
  return k;
})();
export const HTFT_KEYS = ['1/1', '1/X', '1/2', 'X/1', 'X/X', 'X/2', '2/1', '2/X', '2/2'];

/** Margin setting key for each market type. */
export const MARGIN_KEY = {
  '1X2': '1X2', DC: 'DC', DNB: 'DNB', OU: 'OU', BTTS: 'BTTS', CS: 'CS', AH: 'AH',
  HT1X2: 'HT1X2', HTFT: 'HTFT', TT_HOME: 'TT', TT_AWAY: 'TT',
};

/** Markets shown in the match list (and broadcast to the `sports` room). */
export const MAIN_MARKETS = [
  { type: '1X2', line: null },
  { type: 'OU', line: 25 },
  { type: 'BTTS', line: null },
];

/** Every market created for a football match, in display order. */
export function marketCatalogue() {
  const list = [
    { type: '1X2', line: null, keys: ['1', 'X', '2'] },
    { type: 'DC', line: null, keys: ['1X', '12', 'X2'] },
    { type: 'DNB', line: null, keys: ['1', '2'] },
    ...OU_LINES.map((line) => ({ type: 'OU', line, keys: ['over', 'under'] })),
    { type: 'BTTS', line: null, keys: ['yes', 'no'] },
    { type: 'CS', line: null, keys: CS_KEYS },
    ...AH_LINES.map((line) => ({ type: 'AH', line, keys: ['home', 'away'] })),
    { type: 'HT1X2', line: null, keys: ['1', 'X', '2'] },
    { type: 'HTFT', line: null, keys: HTFT_KEYS },
    ...TT_LINES.map((line) => ({ type: 'TT_HOME', line, keys: ['over', 'under'] })),
    ...TT_LINES.map((line) => ({ type: 'TT_AWAY', line, keys: ['over', 'under'] })),
  ];
  return list;
}

const VALID_KEYS = new Map();
for (const m of marketCatalogue()) {
  if (!VALID_KEYS.has(m.type)) VALID_KEYS.set(m.type, new Set());
  for (const k of m.keys) VALID_KEYS.get(m.type).add(k);
}

const res1x2 = (h, a) => (h > a ? '1' : h === a ? 'X' : '2');
const wl = (cond) => (cond ? 'won' : 'lost');

/**
 * Result of one selection for a final (HT, FT) score.
 * @param {string} type
 * @param {number|null} line tenths
 * @param {string} key
 * @param {{ ht:[number,number], ft:[number,number] }} score
 * @returns {'won'|'lost'|'void'}
 */
export function resolve(type, line, key, { ht, ft }) {
  if (!VALID_KEYS.get(type)?.has(key)) throw new Error(`unknown selection ${type}/${line}/${key}`);
  const [h, a] = ft;
  switch (type) {
    case '1X2':
      return wl(res1x2(h, a) === key);
    case 'DC':
      if (key === '1X') return wl(h >= a);
      if (key === '12') return wl(h !== a);
      if (key === 'X2') return wl(h <= a);
      break;
    case 'DNB':
      if (h === a) return 'void';
      if (key === '1') return wl(h > a);
      if (key === '2') return wl(a > h);
      break;
    case 'OU':
      if (key === 'over') return wl((h + a) * 10 > line);
      if (key === 'under') return wl((h + a) * 10 < line);
      break;
    case 'BTTS':
      if (key === 'yes') return wl(h > 0 && a > 0);
      if (key === 'no') return wl(!(h > 0 && a > 0));
      break;
    case 'CS':
      if (key === 'other') return wl(h > 4 || a > 4);
      return wl(key === `${h}-${a}`);
    case 'AH': {
      const homeAdj = (h - a) * 10 + line; // never 0 for half lines
      if (homeAdj === 0) return 'void';
      if (key === 'home') return wl(homeAdj > 0);
      if (key === 'away') return wl(homeAdj < 0);
      break;
    }
    case 'HT1X2':
      return wl(res1x2(ht[0], ht[1]) === key);
    case 'HTFT':
      return wl(`${res1x2(ht[0], ht[1])}/${res1x2(h, a)}` === key);
    case 'TT_HOME':
      if (key === 'over') return wl(h * 10 > line);
      if (key === 'under') return wl(h * 10 < line);
      break;
    case 'TT_AWAY':
      if (key === 'over') return wl(a * 10 > line);
      if (key === 'under') return wl(a * 10 < line);
      break;
    default:
      break;
  }
  throw new Error(`unknown selection ${type}/${line}/${key}`);
}

const usesHalfTime = (type) => type === 'HT1X2' || type === 'HTFT';
const onlyHalfTime = (type) => type === 'HT1X2';

/**
 * Fast path for markets where exactly one key wins for every score (no void, no overlap):
 * returns the winning key. Must agree with `resolve` for every score — a unit test checks this
 * exhaustively, so pricing (which uses this) and settlement (which uses resolve) cannot diverge.
 * Returns undefined for DC and DNB, which go through `resolve`.
 */
export function winnerKey(type, line, { ht, ft }) {
  const [h, a] = ft;
  switch (type) {
    case '1X2':
      return res1x2(h, a);
    case 'OU':
      return (h + a) * 10 > line ? 'over' : 'under';
    case 'BTTS':
      return h > 0 && a > 0 ? 'yes' : 'no';
    case 'CS':
      return h > 4 || a > 4 ? 'other' : `${h}-${a}`;
    case 'AH':
      return (h - a) * 10 + line > 0 ? 'home' : 'away';
    case 'HT1X2':
      return res1x2(ht[0], ht[1]);
    case 'HTFT':
      return `${res1x2(ht[0], ht[1])}/${res1x2(h, a)}`;
    case 'TT_HOME':
      return h * 10 > line ? 'over' : 'under';
    case 'TT_AWAY':
      return a * 10 > line ? 'over' : 'under';
    default:
      return undefined;
  }
}

/**
 * Probabilities for every selection of every market from a score distribution.
 * Returns, per market, for each key: P(won), P(lost), P(void) and the fair probability used for pricing,
 * p = P(won) / (1 − P(void))  (for DNB a draw refunds the stake, so the price is conditional on no draw).
 * @param {{ entries: Array<{ht:[number,number], ft:[number,number], p:number}> }} dist
 */
export function marketProbabilities(dist) {
  // Aggregate the joint distribution once into FT and HT marginals (exact, same mass).
  const ft = new Map();
  const ht = new Map();
  let mass = 0;
  for (const e of dist.entries) {
    const fk = e.ft[0] * 1000 + e.ft[1];
    const hk = e.ht[0] * 1000 + e.ht[1];
    ft.set(fk, (ft.get(fk) ?? 0) + e.p);
    ht.set(hk, (ht.get(hk) ?? 0) + e.p);
    mass += e.p;
  }
  const split = (k) => [Math.floor(k / 1000), k % 1000];
  const ftCells = [...ft].map(([k, p]) => ({ ft: split(k), ht: [0, 0], p }));
  const htCells = [...ht].map(([k, p]) => ({ ht: split(k), ft: [0, 0], p }));

  const out = [];
  for (const m of marketCatalogue()) {
    const cells = !usesHalfTime(m.type) ? ftCells : onlyHalfTime(m.type) ? htCells : dist.entries;
    const acc = {};
    for (const key of m.keys) acc[key] = { won: 0, lost: 0, void: 0 };

    if (winnerKey(m.type, m.line, cells[0]) !== undefined) {
      for (const c of cells) acc[winnerKey(m.type, m.line, c)].won += c.p;
      for (const key of m.keys) acc[key].lost = mass - acc[key].won;
    } else {
      for (const c of cells) {
        for (const key of m.keys) acc[key][resolve(m.type, m.line, key, c)] += c.p;
      }
    }

    const sel = {};
    for (const key of m.keys) {
      // Normalise away float drift so certain outcomes are exactly 0 or 1.
      const total = acc[key].won + acc[key].lost + acc[key].void;
      let won = acc[key].won / total;
      let lost = acc[key].lost / total;
      const voided = acc[key].void / total;
      if (won < 1e-15) won = 0;
      if (lost < 1e-15) lost = 0;
      const fair = voided >= 1 - 1e-12 ? 0 : Math.min(1, Math.max(0, won / (1 - voided)));
      sel[key] = { won: Math.min(1, won), lost: Math.min(1, lost), void: voided, p: fair };
    }
    out.push({ type: m.type, line: m.line, keys: m.keys, selections: sel });
  }
  return out;
}

/** A market is decided when every selection's result is already certain. */
export function isDecided(market) {
  return Object.values(market.selections).every(
    (s) => s.won >= 1 - 1e-12 || s.lost >= 1 - 1e-12 || s.void >= 1 - 1e-12,
  );
}
