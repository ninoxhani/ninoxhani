// Admin dashboard figures. Money figures come from the ledger, so they always agree with balances.
//   stakes  = −Σ stake rows (bet_stake / game_stake)
//   payouts = Σ win + refund (+ re-settlement) rows
//   GGR     = stakes − payouts   (virtual money: "gross gaming revenue" of the demo house)
const PRODUCTS = ['sports', 'dice', 'roulette', 'mines', 'crash'];

export function createDashboard({ db, clock }) {
  function since(range) {
    const now = clock.now();
    const d = new Date(now);
    d.setHours(0, 0, 0, 0); // server-local midnight
    return range === '7d' ? d.getTime() - 6 * 86_400_000 : d.getTime();
  }

  function summary(range = 'today') {
    const from = since(range);
    const sports = db
      .prepare(
        `SELECT COALESCE(-SUM(CASE WHEN type = 'bet_stake' THEN amount END), 0) AS stakes,
                COALESCE(SUM(CASE WHEN type IN ('bet_win','bet_refund','bet_resettle') THEN amount END), 0) AS payouts,
                COUNT(CASE WHEN type = 'bet_stake' THEN 1 END) AS count
           FROM ledger WHERE created_at >= ? AND type LIKE 'bet_%'`,
      )
      .get(from);
    const games = db
      .prepare(
        `SELECT g.game,
                COALESCE(-SUM(CASE WHEN l.type = 'game_stake' THEN l.amount END), 0) AS stakes,
                COALESCE(SUM(CASE WHEN l.type IN ('game_win','game_refund') THEN l.amount END), 0) AS payouts,
                COUNT(CASE WHEN l.type = 'game_stake' THEN 1 END) AS count
           FROM ledger l JOIN game_rounds g ON g.id = l.reference_id
          WHERE l.reference_type = 'game_round' AND l.created_at >= ?
          GROUP BY g.game`,
      )
      .all(from);
    const byProduct = Object.fromEntries(PRODUCTS.map((p) => [p, { stakes: 0, payouts: 0, count: 0 }]));
    byProduct.sports = sports;
    for (const g of games) byProduct[g.game] = { stakes: g.stakes, payouts: g.payouts, count: g.count };
    for (const p of PRODUCTS) byProduct[p].ggr = byProduct[p].stakes - byProduct[p].payouts;
    const total = PRODUCTS.reduce(
      (acc, p) => ({ stakes: acc.stakes + byProduct[p].stakes, payouts: acc.payouts + byProduct[p].payouts, count: acc.count + byProduct[p].count }),
      { stakes: 0, payouts: 0, count: 0 },
    );
    total.ggr = total.stakes - total.payouts;

    const users = db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(status = 'blocked') AS blocked,
                SUM(created_at >= @from) AS newUsers,
                (SELECT COUNT(DISTINCT user_id) FROM ledger WHERE created_at >= @from) AS active
           FROM users WHERE role = 'client'`,
      )
      .get({ from });
    const open = db
      .prepare("SELECT COUNT(*) AS count, COALESCE(SUM(stake), 0) AS stake, COALESCE(SUM(potential_win), 0) AS exposure FROM bets WHERE status = 'open'")
      .get();
    const admin = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN type = 'admin_credit' THEN amount END), 0) AS credits,
                COALESCE(-SUM(CASE WHEN type = 'admin_debit' THEN amount END), 0) AS debits
           FROM ledger WHERE created_at >= ?`,
      )
      .get(from);
    const matches = db
      .prepare("SELECT SUM(status = 'live') AS live, SUM(status = 'scheduled') AS upcoming FROM matches")
      .get();
    const virtualSupply = db.prepare("SELECT COALESCE(SUM(balance), 0) FROM users WHERE role = 'client'").pluck().get();
    return { range, from, users, openBets: open, byProduct, total, admin, matches, virtualSupply };
  }

  return { summary };
}
