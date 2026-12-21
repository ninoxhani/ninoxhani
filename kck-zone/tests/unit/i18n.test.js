// Every translation key used by the client exists in both languages, and both files have the same keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../../server/config.js';

const sq = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/i18n/sq.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/i18n/en.json'), 'utf8'));

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') || e.name.endsWith('.html') ? [path.join(dir, e.name)] : [],
  );
}

test('sq.json and en.json have exactly the same keys', () => {
  assert.deepEqual(Object.keys(sq).sort(), Object.keys(en).sort());
});

test('every literal key used in the client exists', () => {
  const used = new Set();
  for (const file of walk(path.join(ROOT_DIR, 'public'))) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\bt\('([a-zA-Z0-9_.]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/data-i18n(?:-aria)?="([a-zA-Z0-9_.]+)"/g)) used.add(m[1]);
  }
  assert.ok(used.size > 100, `found ${used.size} keys`);
  const missing = [...used].filter((k) => !(k in sq));
  assert.deepEqual(missing, []);
});

test('dynamic key families are complete (markets, selections, ledger types, bet statuses, errors)', () => {
  const need = [
    ...['1X2', 'DC', 'DNB', 'OU', 'BTTS', 'CS', 'AH', 'HT1X2', 'HTFT', 'TT_HOME', 'TT_AWAY'].map((m) => `market.${m}`),
    ...['signup_bonus', 'admin_credit', 'admin_debit', 'bet_stake', 'bet_win', 'bet_refund', 'bet_resettle', 'game_stake', 'game_win', 'game_refund'].map((x) => `tx.type.${x}`),
    ...['open', 'won', 'lost', 'void'].map((x) => `bets.status.${x}`),
    ...['pending', 'won', 'lost', 'void'].map((x) => `bets.leg.${x}`),
    ...['over', 'under', 'yes', 'no'].map((x) => `sel.${x}`),
    ...['INSUFFICIENT_BALANCE', 'ODDS_CHANGED', 'MARKET_CLOSED', 'STAKE_TOO_LOW', 'MAX_PAYOUT_EXCEEDED', 'INVALID_CREDENTIALS'].map((x) => `err.${x}`),
  ];
  assert.deepEqual(need.filter((k) => !(k in sq)), []);
});
