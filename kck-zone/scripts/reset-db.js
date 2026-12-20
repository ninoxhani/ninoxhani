// Delete the database file (and its WAL/SHM files). Requires --yes. Refuses in production unless --force.
// Afterwards run `npm run seed`.
import fs from 'node:fs';
import { loadConfig } from '../server/config.js';

const args = new Set(process.argv.slice(2));
const config = loadConfig();

if (config.dbPath === ':memory:') {
  console.log('In-memory database: nothing to delete.');
  process.exit(0);
}
if (!args.has('--yes')) {
  console.error(`This deletes ALL data in ${config.dbPath}.\nRun again with:  npm run reset-db -- --yes`);
  process.exit(1);
}
if (config.isProd && !args.has('--force')) {
  console.error('NODE_ENV=production: add --force as well if you really mean it.');
  process.exit(1);
}

let removed = 0;
for (const suffix of ['', '-wal', '-shm']) {
  const file = config.dbPath + suffix;
  if (fs.existsSync(file)) {
    fs.rmSync(file);
    removed++;
  }
}
console.log(removed ? `Deleted ${config.dbPath}. Now run: npm run seed` : 'No database file found.');
