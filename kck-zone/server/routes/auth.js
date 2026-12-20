import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireUser, startUserSession, regenerateSession, saveSession } from '../middleware/auth.js';
import { ensureCsrfToken } from '../middleware/csrf.js';
import { langSchema } from '../services/users.js';

// Format rules for username/password are enforced in the users service (one place);
// here we only bound sizes so huge bodies never reach bcrypt.
const credentials = z.strictObject({
  username: z.string().max(50),
  password: z.string().max(200),
});

export function authRoutes(ctx, limiters) {
  const r = Router();

  r.get('/csrf', async (req, res) => {
    const token = ensureCsrfToken(req);
    await saveSession(req);
    res.json({ token });
  });

  r.get('/me', (req, res) => {
    res.json({ user: req.user ? ctx.users.publicUser(req.user) : null });
  });

  r.post(
    '/register',
    limiters.auth,
    validate({ body: credentials.extend({ lang: langSchema.optional() }) }),
    async (req, res) => {
      const user = await ctx.users.register(req.valid.body);
      await startUserSession(req, user);
      const csrfToken = ensureCsrfToken(req);
      await saveSession(req);
      res.status(201).json({ user: ctx.users.publicUser(user), csrfToken });
    },
  );

  r.post('/login', limiters.auth, validate({ body: credentials }), async (req, res) => {
    const user = await ctx.users.authenticate(req.valid.body.username, req.valid.body.password);
    await startUserSession(req, user);
    const csrfToken = ensureCsrfToken(req);
    await saveSession(req);
    res.json({ user: ctx.users.publicUser(user), csrfToken });
  });

  r.post('/logout', async (req, res) => {
    await regenerateSession(req);
    const csrfToken = ensureCsrfToken(req);
    await saveSession(req);
    res.json({ ok: true, csrfToken });
  });

  r.post(
    '/password',
    requireUser,
    limiters.auth,
    validate({ body: z.strictObject({ currentPassword: z.string().max(200), newPassword: z.string().max(200) }) }),
    async (req, res) => {
      const user = await ctx.users.changePassword(req.user.id, req.valid.body.currentPassword, req.valid.body.newPassword);
      // session_version was bumped: other sessions die, this one is re-issued.
      await startUserSession(req, user);
      const csrfToken = ensureCsrfToken(req);
      await saveSession(req);
      res.json({ ok: true, csrfToken });
    },
  );

  return r;
}
