// Ledger service — the ONLY code allowed to change users.balance.
// Every balance change = one ledger row + one users.balance update in the same transaction.
import { notFound, unprocessable, conflict } from '../lib/errors.js';

export const LEDGER_TYPES = Object.freeze([
  'signup_bonus',
  'admin_credit',
  'admin_debit',
  'bet_stake',
  'bet_win',
  'bet_refund',
  'bet_resettle',
  'game_stake',
  'game_win',
  'game_refund',
]);
const TYPE_SET = new Set(LEDGER_TYPES);
const REF_TYPES = new Set(['signup', 'admin', 'bet', 'game_round']);

// Sign rules: a stake or debit can never be positive, a win/refund/credit never negative.
const MUST_BE_NEGATIVE = new Set(['admin_debit', 'bet_stake', 'game_stake']);
const MUST_BE_POSITIVE = new Set(['signup_bonus', 'admin_credit', 'bet_win', 'bet_refund', 'game_win', 'game_refund']);

/**
 * @param {{ db: import('better-sqlite3').Database, tx: ReturnType<typeof import('../db/connection.js').createTx>,
 *           clock: { now(): number }, bus: import('node:events').EventEmitter }} deps
 */
export function createLedgerService({ db, tx, clock, bus }) {
  const q = {
    change: db.prepare(
      `UPDATE users SET balance = balance + @amount
        WHERE id = @userId AND balance + @amount >= 0
        RETURNING balance`,
    ),
    user: db.prepare('SELECT balance FROM users WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO ledger (user_id, amount, balance_after, type, reference_type, reference_id, reason, created_by, created_at)
       VALUES (@userId, @amount, @balanceAfter, @type, @refType, @refId, @reason, @createdBy, @createdAt)`,
    ),
  };

  /**
   * Apply one signed balance change. Must be called inside `tx(...)`.
   * @param {{ userId: number, amount: number, type: string, refType?: string|null, refId?: number|null,
   *           reason?: string|null, createdBy?: number|null }} e
   * @returns {{ ledgerId: number, balance: number }}
   */
  function apply(e) {
    if (!tx.active() || !db.inTransaction) throw new Error('ledger.apply must run inside tx()');
    if (!TYPE_SET.has(e.type)) throw new Error(`invalid ledger type: ${e.type}`);
    if (!Number.isSafeInteger(e.amount) || e.amount === 0) throw new Error(`invalid ledger amount: ${e.amount}`);
    if (MUST_BE_NEGATIVE.has(e.type) && e.amount > 0) throw new Error(`${e.type} must be negative`);
    if (MUST_BE_POSITIVE.has(e.type) && e.amount < 0) throw new Error(`${e.type} must be positive`);
    if (e.refType != null && !REF_TYPES.has(e.refType)) throw new Error(`invalid reference type: ${e.refType}`);

    const row = q.change.get({ userId: e.userId, amount: e.amount });
    if (!row) {
      const user = q.user.get(e.userId);
      if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
      throw unprocessable('INSUFFICIENT_BALANCE', 'Insufficient balance', { balance: user.balance });
    }

    let info;
    try {
      info = q.insert.run({
        userId: e.userId,
        amount: e.amount,
        balanceAfter: row.balance,
        type: e.type,
        refType: e.refType ?? null,
        refId: e.refId ?? null,
        reason: e.reason ?? null,
        createdBy: e.createdBy ?? null,
        createdAt: clock.now(),
      });
    } catch (err) {
      // ux_ledger_once: the same stake/win/refund for one bet or round can only exist once.
      if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        throw conflict('LEDGER_DUPLICATE', 'This ledger entry already exists', {
          type: e.type,
          refType: e.refType,
          refId: e.refId,
        });
      }
      throw err;
    }

    const event = {
      userId: e.userId,
      balance: row.balance,
      delta: e.amount,
      type: e.type,
      refType: e.refType ?? null,
      refId: e.refId ?? null,
      ledgerId: Number(info.lastInsertRowid),
    };
    tx.afterCommit(() => bus.emit('balance', event));
    return { ledgerId: event.ledgerId, balance: row.balance };
  }

  /**
   * Keyset-paginated history for one user, newest first.
   * @param {number} userId
   * @param {{ before?: number, limit?: number, type?: string }} [opts]
   */
  function list(userId, { before, limit = 50, type } = {}) {
    const where = ['user_id = @userId'];
    if (before) where.push('id < @before');
    if (type) where.push('type = @type');
    const rows = db
      .prepare(
        `SELECT id, amount, balance_after AS balanceAfter, type, reference_type AS refType,
                reference_id AS refId, reason, created_by AS createdBy, created_at AS createdAt
           FROM ledger WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT @limit`,
      )
      .all({ userId, before, type, limit: limit + 1 });
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    return { items: rows, nextBefore: hasMore ? rows[rows.length - 1].id : null };
  }

  return { apply, list };
}
