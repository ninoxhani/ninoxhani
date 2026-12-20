// Ledger integrity check:
//   1. users.balance == SUM(ledger.amount) for every user
//   2. every ledger row's balance_after equals the running sum of that user's rows (in id order)
// Exit code 0 = OK, 1 = mismatch found.
import { pathToFileURL } from 'node:url';

/**
 * @param {import('better-sqlite3').Database} db
 * @returns {{ ok: boolean, users: number, rows: number, problems: string[] }}
 */
export function checkLedger(db) {
  const problems = [];
  const mismatched = db
    .prepare(
      `SELECT u.id, u.username, u.balance, COALESCE(SUM(l.amount), 0) AS total
         FROM users u LEFT JOIN ledger l ON l.user_id = u.id
        GROUP BY u.id HAVING u.balance <> COALESCE(SUM(l.amount), 0)`,
    )
    .all();
  for (const m of mismatched) {
    problems.push(`user ${m.id} (${m.username}): balance ${m.balance} != ledger sum ${m.total}`);
  }

  const running = new Map();
  let rows = 0;
  for (const r of db.prepare('SELECT id, user_id, amount, balance_after FROM ledger ORDER BY user_id, id').iterate()) {
    rows++;
    const sum = (running.get(r.user_id) ?? 0) + r.amount;
    running.set(r.user_id, sum);
    if (sum !== r.balance_after) {
      problems.push(`ledger row ${r.id} (user ${r.user_id}): balance_after ${r.balance_after} != running sum ${sum}`);
    }
    if (sum < 0) problems.push(`ledger row ${r.id} (user ${r.user_id}): running sum below zero (${sum})`);
  }
  const users = db.prepare('SELECT COUNT(*) FROM users').pluck().get();
  return { ok: problems.length === 0, users, rows, problems };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { loadConfig } = await import('../server/config.js');
  const { openDb } = await import('../server/db/connection.js');
  const config = loadConfig();
  const db = openDb(config.dbPath);
  const result = checkLedger(db);
  db.close();
  if (result.ok) {
    console.log(`Ledger OK — ${result.users} users, ${result.rows} ledger rows.`);
  } else {
    console.error(`Ledger check FAILED (${result.problems.length} problem(s)):`);
    for (const p of result.problems.slice(0, 100)) console.error('  - ' + p);
    process.exitCode = 1;
  }
}
