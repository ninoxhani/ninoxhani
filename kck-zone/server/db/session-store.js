// express-session Store backed by the app's better-sqlite3 database (table `sessions`).
import session from 'express-session';

export class SqliteSessionStore extends session.Store {
  /**
   * @param {import('better-sqlite3').Database} db
   * @param {{ ttlMs: number, now?: () => number, cleanupIntervalMs?: number }} opts
   */
  constructor(db, { ttlMs, now = Date.now, cleanupIntervalMs = 15 * 60_000 }) {
    super();
    this.now = now;
    this.ttlMs = ttlMs;
    this.q = {
      get: db.prepare('SELECT sess, expires FROM sessions WHERE sid = ?'),
      set: db.prepare(
        `INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)
         ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires`,
      ),
      destroy: db.prepare('DELETE FROM sessions WHERE sid = ?'),
      touch: db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?'),
      cleanup: db.prepare('DELETE FROM sessions WHERE expires <= ?'),
      destroyUser: db.prepare("DELETE FROM sessions WHERE json_extract(sess, '$.userId') = ?"),
    };
    this.timer = setInterval(() => this.cleanup(), cleanupIntervalMs);
    this.timer.unref();
  }

  expiresFor(sess) {
    const e = sess?.cookie?.expires;
    return e ? new Date(e).getTime() : this.now() + this.ttlMs;
  }

  get(sid, cb) {
    try {
      const row = this.q.get.get(sid);
      if (!row || row.expires <= this.now()) return cb(null, null);
      cb(null, JSON.parse(row.sess));
    } catch (err) {
      cb(err);
    }
  }

  set(sid, sess, cb = () => {}) {
    try {
      this.q.set.run(sid, JSON.stringify(sess), this.expiresFor(sess));
      cb(null);
    } catch (err) {
      cb(err);
    }
  }

  touch(sid, sess, cb = () => {}) {
    try {
      this.q.touch.run(this.expiresFor(sess), sid);
      cb(null);
    } catch (err) {
      cb(err);
    }
  }

  destroy(sid, cb = () => {}) {
    try {
      this.q.destroy.run(sid);
      cb(null);
    } catch (err) {
      cb(err);
    }
  }

  /** Remove every stored session of one user (block, password change). */
  destroyUserSessions(userId) {
    return this.q.destroyUser.run(userId).changes;
  }

  cleanup() {
    return this.q.cleanup.run(this.now()).changes;
  }

  close() {
    clearInterval(this.timer);
  }
}
