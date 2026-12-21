// Integer money/odds arithmetic. Money in lekë, odds in hundredths (1.85 -> 185).

/** Single payout: floor(stake × odds / 100). */
export function singlePayout(stake, odds) {
  return Math.floor((stake * odds) / 100);
}

/**
 * Multiple total odds: multiply all odds, then round DOWN to 2 decimals.
 * In hundredths: floor(Π o_i / 100^(n−1)). BigInt, because 10 legs at 500.00 overflow a double.
 * @param {number[]} oddsList hundredths
 * @returns {bigint}
 */
export function multipleOdds(oddsList) {
  if (oddsList.length === 0) return 100n;
  let num = 1n;
  for (const o of oddsList) num *= BigInt(o);
  return num / 100n ** BigInt(oddsList.length - 1);
}

/** floor(stake × totalOdds / 100) with BigInt odds. */
export function payoutFor(stake, totalOdds) {
  return (BigInt(stake) * BigInt(totalOdds)) / 100n;
}

/** Display helpers (server logs, admin exports). */
export const fmtOdds = (o) => (Number(o) / 100).toFixed(2);
