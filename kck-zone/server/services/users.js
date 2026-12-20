// Users: registration, login with lockout, password changes, admin user management.
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { AppError, badRequest, forbidden, notFound, unauthorized } from '../lib/errors.js';

export const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(20)
  .regex(/^[A-Za-z0-9_.]+$/, 'Only letters, digits, _ and .');

// bcrypt only uses the first 72 bytes, so longer passwords are rejected instead of silently truncated.
export const passwordSchema = z
  .string()
  .min(8)
  .refine((p) => Buffer.byteLength(p, 'utf8') <= 72, 'Password too long (max 72 bytes)');

export const langSchema = z.enum(['sq', 'en']);

const PUBLIC_COLS = `id, username, role, status, balance, lang, created_at AS createdAt, last_login_at AS lastLoginAt`;

const invalidCredentials = () => unauthorized('INVALID_CREDENTIALS', 'Invalid username or password');

export function createUserService({ db, tx, clock, config, settings, ledger, audit, bus, sessionStore }) {
  const q = {
    byId: db.prepare(`SELECT ${PUBLIC_COLS}, session_version AS sessionVersion FROM users WHERE id = ?`),
    authRow: db.prepare('SELECT * FROM users WHERE username = ?'),
    insert: db.prepare(
      `INSERT INTO users (username, password_hash, role, lang, created_at)
       VALUES (@username, @hash, @role, @lang, @now) RETURNING id`,
    ),
    loginOk: db.prepare(
      'UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?',
    ),
    loginFail: db.prepare(
      `UPDATE users SET
         failed_logins = CASE WHEN failed_logins + 1 >= @max THEN 0 ELSE failed_logins + 1 END,
         locked_until  = CASE WHEN failed_logins + 1 >= @max THEN @until ELSE locked_until END
       WHERE id = @id`,
    ),
    setPassword: db.prepare(
      `UPDATE users SET password_hash = ?, session_version = session_version + 1,
              failed_logins = 0, locked_until = NULL WHERE id = ?`,
    ),
    setStatus: db.prepare('UPDATE users SET status = ?, session_version = session_version + 1 WHERE id = ?'),
    setLang: db.prepare('UPDATE users SET lang = ? WHERE id = ?'),
    hash: db.prepare('SELECT password_hash FROM users WHERE id = ?'),
  };

  // Compared against when the username does not exist, so response time does not reveal that.
  const dummyHash = bcrypt.hashSync('kck-zone-dummy-password', config.bcryptCost);

  const getById = (id) => q.byId.get(id) ?? null;

  const publicUser = (u) =>
    u && { id: u.id, username: u.username, role: u.role, status: u.status, balance: u.balance, lang: u.lang };

  /**
   * Create a user. Clients get the starting balance as a `signup_bonus` ledger row (same transaction).
   * @param {{ username: string, password: string, lang?: 'sq'|'en', role?: 'client'|'admin' }} input
   */
  async function register({ username, password, lang = 'sq', role = 'client' }) {
    username = usernameSchema.parse(username);
    passwordSchema.parse(password);
    const hash = await bcrypt.hash(password, config.bcryptCost);
    return tx(() => {
      let id;
      try {
        id = q.insert.get({ username, hash, role, lang, now: clock.now() }).id;
      } catch (err) {
        if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new AppError('USERNAME_TAKEN', 409, 'Username taken');
        throw err;
      }
      const bonus = role === 'client' ? settings.get('starting_balance') : 0;
      if (bonus > 0) {
        ledger.apply({ userId: id, amount: bonus, type: 'signup_bonus', refType: 'signup', refId: id, reason: 'Signup bonus' });
      }
      return getById(id);
    });
  }

  /**
   * Check credentials with lockout. Every failure returns the same generic error.
   * @returns {Promise<object>} the public user row
   */
  async function authenticate(username, password) {
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 50 || password.length > 200) {
      throw invalidCredentials();
    }
    const row = q.authRow.get(username.trim());
    const ok = await bcrypt.compare(password, row ? row.password_hash : dummyHash);
    if (!row) throw invalidCredentials();

    const now = clock.now();
    // Re-read after the await: another request may have changed the counters meanwhile.
    // The transaction returns an outcome instead of throwing: a throw would roll back the
    // failed-login counter and the lockout would never trigger.
    const outcome = tx(() => {
      const fresh = q.authRow.get(row.username);
      if (fresh.locked_until && fresh.locked_until > now) return { error: invalidCredentials() };
      if (!ok) {
        const { max_failed, minutes } = settings.get('lockout');
        q.loginFail.run({ id: fresh.id, max: max_failed, until: now + minutes * 60_000 });
        return { error: invalidCredentials() };
      }
      if (fresh.status !== 'active') return { error: forbidden('ACCOUNT_BLOCKED', 'Account blocked') };
      q.loginOk.run(now, fresh.id);
      return { user: getById(fresh.id) };
    });
    if (outcome.error) throw outcome.error;
    return outcome.user;
  }

  async function changePassword(userId, currentPassword, newPassword) {
    passwordSchema.parse(newPassword);
    const row = q.hash.get(userId);
    if (!row) throw notFound('USER_NOT_FOUND');
    if (!(await bcrypt.compare(currentPassword, row.password_hash))) {
      throw badRequest('WRONG_PASSWORD', 'Current password is wrong');
    }
    const hash = await bcrypt.hash(newPassword, config.bcryptCost);
    tx(() => q.setPassword.run(hash, userId));
    return getById(userId);
  }

  function setLang(userId, lang) {
    q.setLang.run(langSchema.parse(lang), userId);
    return getById(userId);
  }

  // ───────────── admin ─────────────

  function requireTarget(id) {
    const u = getById(id);
    if (!u) throw notFound('USER_NOT_FOUND', 'User not found');
    return u;
  }

  /** Revoke every session of a user (DB rows + live sockets). Call inside tx(). */
  function revokeSessions(userId, reason) {
    tx.afterCommit(() => {
      sessionStore?.destroyUserSessions(userId);
      bus.emit('session:revoked', { userId, reason });
    });
  }

  function setStatus(adminId, userId, status, reason, ip) {
    return tx(() => {
      const target = requireTarget(userId);
      if (target.id === adminId) throw badRequest('CANNOT_TARGET_SELF', 'You cannot block yourself');
      if (target.status === status) return target;
      q.setStatus.run(status, userId);
      audit.log({
        adminId,
        action: status === 'blocked' ? 'user.block' : 'user.unblock',
        targetType: 'user',
        targetId: userId,
        payload: { reason },
        ip,
      });
      if (status === 'blocked') revokeSessions(userId, 'blocked');
      return getById(userId);
    });
  }

  async function adminResetPassword(adminId, userId, newPassword, ip) {
    passwordSchema.parse(newPassword);
    requireTarget(userId);
    const hash = await bcrypt.hash(newPassword, config.bcryptCost);
    return tx(() => {
      q.setPassword.run(hash, userId);
      audit.log({ adminId, action: 'user.reset_password', targetType: 'user', targetId: userId, ip });
      revokeSessions(userId, 'password_reset');
      return getById(userId);
    });
  }

  /**
   * Admin credit/debit. Ledger row (admin_credit/admin_debit, created_by) + audit row, one transaction.
   * A debit that would take the balance below 0 is refused by the ledger (422 INSUFFICIENT_BALANCE).
   */
  function adjustBalance(adminId, userId, { direction, amount, reason }, ip) {
    return tx(() => {
      requireTarget(userId);
      const signed = direction === 'credit' ? amount : -amount;
      const { ledgerId, balance } = ledger.apply({
        userId,
        amount: signed,
        type: direction === 'credit' ? 'admin_credit' : 'admin_debit',
        refType: 'admin',
        refId: adminId,
        reason,
        createdBy: adminId,
      });
      audit.log({
        adminId,
        action: direction === 'credit' ? 'balance.credit' : 'balance.debit',
        targetType: 'user',
        targetId: userId,
        payload: { amount, reason, ledgerId, balanceAfter: balance },
        ip,
      });
      tx.afterCommit(() =>
        bus.emit('admin:activity', { kind: 'balance', adminId, userId, amount: signed, balance }),
      );
      return { ledgerId, balance };
    });
  }

  function search({ q: term, status, role, page = 1, pageSize = 50 }) {
    const where = [];
    const params = {};
    if (term) {
      where.push("username LIKE @term ESCAPE '\\'");
      params.term = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    }
    if (status) (where.push('status = @status'), (params.status = status));
    if (role) (where.push('role = @role'), (params.role = role));
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) FROM users ${whereSql}`).pluck().get(params);
    const items = db
      .prepare(`SELECT ${PUBLIC_COLS} FROM users ${whereSql} ORDER BY id DESC LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize });
    return { items, total, page, pageSize };
  }

  function detail(userId) {
    const user = requireTarget(userId);
    const { sessionVersion, ...rest } = user;
    const ledgerSum = db.prepare('SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE user_id = ?').pluck().get(userId);
    const ledgerCount = db.prepare('SELECT COUNT(*) FROM ledger WHERE user_id = ?').pluck().get(userId);
    return { ...rest, ledgerSum, ledgerCount, ledgerConsistent: ledgerSum === user.balance };
  }

  return {
    getById,
    publicUser,
    register,
    authenticate,
    changePassword,
    setLang,
    setStatus,
    adminResetPassword,
    adjustBalance,
    search,
    detail,
  };
}
