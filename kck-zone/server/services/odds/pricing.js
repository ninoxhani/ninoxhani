// From fair probability to offered odds (integer hundredths).
//   odds = 1 / (p × (1 + margin)), rounded DOWN to 0.01, clamped to 1.01 … 500.00.
// A selection is only offered when the house keeps an edge: p × odds < 1.
// That fails only when the 1.01 floor kicks in for near-certain outcomes, and for impossible/certain ones.

export const MIN_ODDS = 101;
export const MAX_ODDS = 50000;
const EPS = 1e-9;

/**
 * @param {number} p fair probability (0..1)
 * @param {number} margin e.g. 0.05
 * @returns {{ odds: number, available: boolean }}
 */
export function priceSelection(p, margin) {
  if (!(p > 1e-12) || p >= 1 - 1e-12) {
    return { odds: p >= 1 - 1e-12 ? MIN_ODDS : MAX_ODDS, available: false };
  }
  const raw = 100 / (p * (1 + margin));
  // +EPS so that e.g. 184.99999999997 (float noise for an exact 185) is not dropped to 184.
  let odds = Math.floor(raw + EPS);
  odds = Math.min(MAX_ODDS, Math.max(MIN_ODDS, odds));
  const available = (p * odds) / 100 < 1 - 1e-12;
  return { odds, available };
}

/** Effective odds of a selection row: the admin override wins over the engine's price. */
export const effectiveOdds = (row) => row.manual_odds ?? row.odds;

/** Is a selection safe to offer at `odds` given its fair probability (house edge kept)? */
export const keepsHouseEdge = (p, odds) => p > 1e-12 && p < 1 - 1e-12 && (p * odds) / 100 < 1 - 1e-12;

/** Format integer hundredths for display / logs: 185 -> "1.85". */
export const formatOdds = (o) => (o / 100).toFixed(2);
