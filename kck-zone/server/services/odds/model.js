// Goal model: expected goals from team ratings, and the full (half-time, full-time) score
// distribution for any match state (pre-match or in-play).
//
// Model: each team's goals in each half are independent Poisson variables.
//   first half  ~ Poisson(HT_SHARE × λ)          second half ~ Poisson((1 − HT_SHARE) × λ)
// Because Poisson variables add, the full-time goals are Poisson(λ), so every market (FT, HT, HT/FT)
// is derived from one consistent distribution.

export const HT_SHARE = 0.45;
export const GOAL_CAP = 10; // max goals per team per half segment; the tail mass is folded into the cap

export const MODEL = Object.freeze({
  base: 1.3, // league-average goals per team per match
  homeAdvantage: 1.12,
  awayFactor: 0.92,
  minLambda: 0.15,
  maxLambda: 4.0,
});

export const clampLambda = (l) => Math.min(MODEL.maxLambda, Math.max(MODEL.minLambda, l));

/**
 * Expected goals for a fixture. rating_attack > 1 scores more; rating_defense > 1 concedes more.
 * @param {{rating_attack:number, rating_defense:number}} home
 * @param {{rating_attack:number, rating_defense:number}} away
 */
export function lambdasFromRatings(home, away) {
  return {
    lambdaHome: clampLambda(MODEL.base * home.rating_attack * away.rating_defense * MODEL.homeAdvantage),
    lambdaAway: clampLambda(MODEL.base * away.rating_attack * home.rating_defense * MODEL.awayFactor),
  };
}

/** Poisson probabilities for 0..cap goals; P(X ≥ cap) is folded into the last entry so the vector sums to 1. */
export function poissonVector(lambda, cap = GOAL_CAP) {
  const v = new Float64Array(cap + 1);
  if (!(lambda > 0)) {
    v[0] = 1;
    return v;
  }
  let p = Math.exp(-lambda);
  let sum = 0;
  for (let k = 0; k < cap; k++) {
    v[k] = p;
    sum += p;
    p = (p * lambda) / (k + 1);
  }
  v[cap] = Math.max(0, 1 - sum);
  return v;
}

/**
 * Remaining expected goals (per team) for each half given the minutes already played.
 * Minutes 1–45 belong to the first half, 46–90 to the second.
 */
export function remainingLambdas(lambdaHome, lambdaAway, minute) {
  const m = Math.max(0, Math.min(90, minute));
  const firstLeft = m < 45 ? (45 - m) / 45 : 0;
  const secondLeft = m < 45 ? 1 : (90 - m) / 45;
  return {
    h1: { home: HT_SHARE * lambdaHome * firstLeft, away: HT_SHARE * lambdaAway * firstLeft },
    h2: { home: (1 - HT_SHARE) * lambdaHome * secondLeft, away: (1 - HT_SHARE) * lambdaAway * secondLeft },
  };
}

/**
 * Joint distribution of (HT score, FT score) for a match state.
 * @param {{ lambdaHome:number, lambdaAway:number, minute?:number, score?:[number,number],
 *           htScore?:[number,number]|null, cap?:number }} s
 * @returns {{ entries: Array<{ht:[number,number], ft:[number,number], p:number}> }}
 *   entries with p > 0; probabilities sum to 1 (up to float rounding).
 */
export function scoreDistribution({ lambdaHome, lambdaAway, minute = 0, score = [0, 0], htScore = null, cap = GOAL_CAP }) {
  const rem = remainingLambdas(lambdaHome, lambdaAway, minute);

  // First-half outcome: either already known (minute ≥ 45) or current score + remaining first-half goals.
  const htCells = [];
  if (minute >= 45) {
    const ht = htScore ?? score;
    htCells.push({ h: ht[0], a: ht[1], p: 1 });
  } else {
    const vh = poissonVector(rem.h1.home, cap);
    const va = poissonVector(rem.h1.away, cap);
    for (let i = 0; i <= cap; i++) {
      if (vh[i] === 0) continue;
      for (let j = 0; j <= cap; j++) {
        const p = vh[i] * va[j];
        if (p > 0) htCells.push({ h: score[0] + i, a: score[1] + j, p });
      }
    }
  }

  // Second-half goals still to come.
  const wh = poissonVector(rem.h2.home, cap);
  const wa = poissonVector(rem.h2.away, cap);
  // After half-time, goals already scored in the second half are part of `score`, not of the HT score.
  const base2 = minute >= 45 ? score : null;

  const entries = [];
  for (const c of htCells) {
    const startH = base2 ? base2[0] : c.h;
    const startA = base2 ? base2[1] : c.a;
    for (let i = 0; i <= cap; i++) {
      if (wh[i] === 0) continue;
      for (let j = 0; j <= cap; j++) {
        const p = c.p * wh[i] * wa[j];
        if (p > 0) entries.push({ ht: [c.h, c.a], ft: [startH + i, startA + j], p });
      }
    }
  }
  return { entries };
}

/**
 * Per-minute goal rate for the simulator: minute 1–45 uses the first-half share, 46–90 the second.
 * Summed over the remaining minutes this equals `remainingLambdas`, so simulated matches follow
 * exactly the distribution the odds are priced from.
 */
export function minuteRates(lambdaHome, lambdaAway, minute) {
  const share = minute <= 45 ? HT_SHARE : 1 - HT_SHARE;
  return { home: (share * lambdaHome) / 45, away: (share * lambdaAway) / 45 };
}
