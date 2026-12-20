import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * Open the SQLite database with the pragmas the app relies on.
 * @param {string} dbPath absolute path or ':memory:'
 */
export function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  if (dbPath !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  return db;
}

/**
 * Transaction runner with after-commit hooks.
 * `run(fn)` executes fn inside BEGIN IMMEDIATE ... COMMIT; a nested `run` joins the outer transaction.
 * `run.afterCommit(cb)` queues cb to run only if the outermost transaction commits
 * (socket events must never announce a balance that was rolled back).
 * @param {import('better-sqlite3').Database} db
 */
export function createTx(db) {
  /** @type {Array<() => void> | null} */
  let queue = null;
  function run(fn) {
    if (queue) return fn();
    queue = [];
    let result;
    try {
      result = db.transaction(fn).immediate();
    } catch (err) {
      queue = null;
      throw err;
    }
    const callbacks = queue;
    queue = null;
    for (const cb of callbacks) {
      try {
        cb();
      } catch (err) {
        console.error('[tx] afterCommit callback failed:', err);
      }
    }
    return result;
  }
  run.afterCommit = (cb) => {
    if (!queue) throw new Error('afterCommit called outside a transaction');
    queue.push(cb);
  };
  run.active = () => queue !== null;
  return run;
}
