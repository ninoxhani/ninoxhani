// Worker for the concurrency test: its own SQLite connection hammering the same user.
import { parentPort, workerData } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import { openDb, createTx } from '../../server/db/connection.js';
import { createLedgerService } from '../../server/services/ledger.js';

const { dbPath, userId, attempts, amount } = workerData;
const db = openDb(dbPath);
const tx = createTx(db);
const ledger = createLedgerService({ db, tx, clock: { now: () => Date.now() }, bus: new EventEmitter() });

let ok = 0;
let refused = 0;
const errors = [];
for (let i = 0; i < attempts; i++) {
  try {
    tx(() => ledger.apply({ userId, amount: -amount, type: 'admin_debit', refType: 'admin', refId: 1 }));
    ok++;
  } catch (err) {
    if (err.code === 'INSUFFICIENT_BALANCE') refused++;
    else errors.push(String(err.code ?? err.message));
  }
}
db.close();
parentPort.postMessage({ ok, refused, errors });
