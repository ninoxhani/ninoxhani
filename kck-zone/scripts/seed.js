// Seed: apply migrations, insert missing default settings, create the first admin from .env.
// Safe to run more than once: existing settings and users are never overwritten.
import { loadConfig } from '../server/config.js';
import { createContext } from '../server/context.js';

const config = loadConfig();
const ctx = createContext({ config });

try {
  console.log(`Database: ${config.dbPath}`);
  console.log('Migrations, default settings and fictional teams: OK');
  console.log(`Teams: ${ctx.db.prepare('SELECT COUNT(*) FROM teams').pluck().get()} in 4 fictional leagues`);

  const { adminUsername, adminPassword } = config;
  if (!adminUsername || !adminPassword) {
    console.warn('ADMIN_USERNAME / ADMIN_PASSWORD not set in .env — no admin created.');
  } else {
    const existing = ctx.db.prepare('SELECT id, role FROM users WHERE username = ?').get(adminUsername);
    if (existing) {
      console.log(
        existing.role === 'admin'
          ? `Admin "${adminUsername}" already exists — unchanged.`
          : `WARNING: "${adminUsername}" exists but is not an admin — nothing changed.`,
      );
    } else {
      if (adminPassword.length < 10) throw new Error('ADMIN_PASSWORD must be at least 10 characters.');
      const admin = await ctx.users.register({ username: adminUsername, password: adminPassword, role: 'admin' });
      console.log(`Admin created: "${admin.username}" (id ${admin.id}).`);
    }
  }
} catch (err) {
  console.error('Seed failed:', err.message);
  process.exitCode = 1;
} finally {
  ctx.close();
}
