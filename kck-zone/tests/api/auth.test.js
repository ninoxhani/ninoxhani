import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { setup, newAgent, registerClient } from '../helpers.js';

describe('auth API', () => {
  let env;
  before(() => {
    env = setup();
  });
  after(() => env.close());

  test('health + security headers (strict CSP, no x-powered-by)', async () => {
    const res = await request(env.app).get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    const csp = res.headers['content-security-policy'];
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(res.headers['x-powered-by'], undefined);
  });

  test('register: 201, 500 ALL signup bonus, logged in, httpOnly SameSite=Strict cookie', async () => {
    const agent = await newAgent(env.app);
    const res = await agent.send('post', '/api/auth/register', { username: 'Nino_01', password: 'password123', lang: 'en' });
    assert.equal(res.status, 201);
    assert.deepEqual(
      { username: res.body.user.username, balance: res.body.user.balance, role: res.body.user.role, lang: res.body.user.lang },
      { username: 'Nino_01', balance: 500, role: 'client', lang: 'en' },
    );
    const cookie = res.headers['set-cookie'].join(';');
    assert.match(cookie, /kck\.sid=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);

    const me = await agent.get('/api/auth/me');
    assert.equal(me.body.user.username, 'Nino_01');

    const ledger = await agent.get('/api/me/ledger');
    assert.equal(ledger.status, 200);
    assert.equal(ledger.body.items.length, 1);
    assert.equal(ledger.body.items[0].type, 'signup_bonus');
    assert.equal(ledger.body.items[0].amount, 500);
  });

  test('username is unique case-insensitively', async () => {
    const agent = await newAgent(env.app);
    const res = await agent.send('post', '/api/auth/register', { username: 'nino_01', password: 'password123' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'USERNAME_TAKEN');
  });

  test('register validation: bad username, short password, unknown field', async () => {
    const agent = await newAgent(env.app);
    for (const body of [
      { username: 'ab', password: 'password123' },
      { username: 'bad name!', password: 'password123' },
      { username: 'okname', password: 'short' },
      { username: 'okname', password: 'x'.repeat(73) },
      { username: 'okname', password: 'password123', role: 'admin' },
    ]) {
      const res = await agent.send('post', '/api/auth/register', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    }
  });

  test('client cannot make itself admin through register', async () => {
    const agent = await newAgent(env.app);
    const res = await agent.send('post', '/api/auth/register', { username: 'sneaky', password: 'password123', role: 'admin' });
    assert.equal(res.status, 400);
    assert.equal(env.ctx.db.prepare("SELECT COUNT(*) FROM users WHERE username = 'sneaky'").pluck().get(), 0);
  });

  test('state-changing requests without a valid CSRF token are refused', async () => {
    const agent = await newAgent(env.app);
    const noToken = await agent.post('/api/auth/register').send({ username: 'csrfuser', password: 'password123' });
    assert.equal(noToken.status, 403);
    assert.equal(noToken.body.error.code, 'CSRF_INVALID');
    const wrong = await agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', 'x'.repeat(43))
      .send({ username: 'csrfuser', password: 'password123' });
    assert.equal(wrong.status, 403);
    // A token from another session does not work either.
    const other = await newAgent(env.app);
    const stolen = await agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', other.csrf)
      .send({ username: 'csrfuser', password: 'password123' });
    assert.equal(stolen.status, 403);
  });

  test('malformed JSON -> 400 INVALID_JSON', async () => {
    const agent = await newAgent(env.app);
    const res = await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', agent.csrf)
      .set('Content-Type', 'application/json')
      .send('{"username":');
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'INVALID_JSON');
  });

  test('login: same generic error for wrong password and unknown user; session id changes on login', async () => {
    await registerClient(env.app, 'loginuser');
    const agent = await newAgent(env.app);
    const wrong = await agent.send('post', '/api/auth/login', { username: 'loginuser', password: 'wrongpass1' });
    const unknown = await agent.send('post', '/api/auth/login', { username: 'nobody_here', password: 'wrongpass1' });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.body, unknown.body);
    assert.equal(wrong.body.error.code, 'INVALID_CREDENTIALS');

    const before = (await agent.get('/api/auth/csrf')).headers['set-cookie'];
    const ok = await agent.send('post', '/api/auth/login', { username: 'LOGINUSER', password: 'password123' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.username, 'loginuser');
    const after = ok.headers['set-cookie'][0].split(';')[0];
    assert.ok(after.startsWith('kck.sid='));
    if (before) assert.notEqual(before[0].split(';')[0], after, 'session id regenerated');
  });

  test('lockout after 5 failures for 15 minutes, even with the right password', async () => {
    await registerClient(env.app, 'locky');
    const agent = await newAgent(env.app);
    for (let i = 0; i < 5; i++) {
      const r = await agent.send('post', '/api/auth/login', { username: 'locky', password: 'bad-password' });
      assert.equal(r.status, 401);
    }
    const locked = await agent.send('post', '/api/auth/login', { username: 'locky', password: 'password123' });
    assert.equal(locked.status, 401);
    assert.equal(locked.body.error.code, 'INVALID_CREDENTIALS', 'lock state is not revealed');

    env.clock.advance(14 * 60_000);
    const stillLocked = await agent.send('post', '/api/auth/login', { username: 'locky', password: 'password123' });
    assert.equal(stillLocked.status, 401);

    env.clock.advance(61_000);
    const ok = await agent.send('post', '/api/auth/login', { username: 'locky', password: 'password123' });
    assert.equal(ok.status, 200);
    const row = env.ctx.db.prepare("SELECT failed_logins, locked_until FROM users WHERE username = 'locky'").get();
    assert.deepEqual(row, { failed_logins: 0, locked_until: null });
  });

  test('logout ends the session', async () => {
    const agent = await registerClient(env.app, 'leaver');
    const out = await agent.send('post', '/api/auth/logout');
    assert.equal(out.status, 200);
    assert.equal((await agent.get('/api/auth/me')).body.user, null);
    assert.equal((await agent.get('/api/me/ledger')).status, 401);
  });

  test('change password: wrong current refused; success kills other sessions, keeps this one', async () => {
    const a = await registerClient(env.app, 'changer');
    const b = await newAgent(env.app);
    assert.equal((await b.send('post', '/api/auth/login', { username: 'changer', password: 'password123' })).status, 200);

    const wrong = await a.send('post', '/api/auth/password', { currentPassword: 'nope-nope', newPassword: 'newpassword1' });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error.code, 'WRONG_PASSWORD');

    const ok = await a.send('post', '/api/auth/password', { currentPassword: 'password123', newPassword: 'newpassword1' });
    assert.equal(ok.status, 200);
    assert.equal((await a.get('/api/auth/me')).body.user?.username, 'changer');
    assert.equal((await b.get('/api/auth/me')).body.user, null, 'other session invalidated');

    const c = await newAgent(env.app);
    assert.equal((await c.send('post', '/api/auth/login', { username: 'changer', password: 'password123' })).status, 401);
    assert.equal((await c.send('post', '/api/auth/login', { username: 'changer', password: 'newpassword1' })).status, 200);
  });

  test('profile language + ledger pagination', async () => {
    const agent = await registerClient(env.app, 'pager');
    const p = await agent.send('patch', '/api/me/profile', { lang: 'en' });
    assert.equal(p.body.user.lang, 'en');
    assert.equal((await agent.send('patch', '/api/me/profile', { lang: 'de' })).status, 400);

    const { tx, ledger } = env.ctx;
    for (let i = 1; i <= 4; i++) {
      tx(() => ledger.apply({ userId: agent.user.id, amount: i, type: 'admin_credit', refType: 'admin', refId: 1 }));
    }
    const page1 = await agent.get('/api/me/ledger?limit=2');
    assert.deepEqual(page1.body.items.map((r) => r.amount), [4, 3]);
    const page2 = await agent.get(`/api/me/ledger?limit=2&before=${page1.body.nextBefore}`);
    assert.deepEqual(page2.body.items.map((r) => r.amount), [2, 1]);
    const page3 = await agent.get(`/api/me/ledger?limit=2&before=${page2.body.nextBefore}`);
    assert.deepEqual(page3.body.items.map((r) => r.type), ['signup_bonus']);
    assert.equal(page3.body.nextBefore, null);
    assert.equal((await agent.get('/api/me/ledger?limit=500')).status, 400);
  });

  test('unknown API route -> JSON 404; non-API GET -> client shell with DEMO banner', async () => {
    const res = await request(env.app).get('/api/nope');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
    const page = await request(env.app).get('/sports/live');
    assert.equal(page.status, 200);
    assert.match(page.text, /DEMO — vetëm para virtuale/);
    const admin = await request(env.app).get('/admin/users');
    assert.match(admin.text, /KÇK Zone — Admin/);
  });
});

describe('auth rate limit', () => {
  let env;
  before(() => {
    env = setup({ config: { RATE_LIMIT_DISABLED: false }, rateLimits: { auth: { windowMs: 60_000, limit: 3 } } });
  });
  after(() => env.close());

  test('4th login attempt within the window -> 429 RATE_LIMITED', async () => {
    const agent = await newAgent(env.app);
    const codes = [];
    for (let i = 0; i < 4; i++) {
      codes.push((await agent.send('post', '/api/auth/login', { username: 'x_user', password: 'whatever1' })).status);
    }
    assert.deepEqual(codes, [401, 401, 401, 429]);
  });
});
