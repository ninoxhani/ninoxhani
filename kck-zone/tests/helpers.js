import request from 'supertest';
import { loadConfig } from '../server/config.js';
import { createContext } from '../server/context.js';
import { createApp } from '../server/app.js';
import { manualClock } from '../server/lib/clock.js';

export const silentLog = { error: () => {}, warn: () => {}, log: () => {}, info: () => {} };

export function testConfig(overrides = {}) {
  return loadConfig({
    __skipDotenv: true,
    NODE_ENV: 'test',
    DB_PATH: ':memory:',
    BCRYPT_COST: 4,
    RATE_LIMIT_DISABLED: true,
    SESSION_SECRET: 'test-secret-'.padEnd(48, 'x'),
    ...overrides,
  });
}

/** Fresh in-memory app per test file (or per test). */
export function setup({ config: configOverrides, rateLimits, clockStart = Date.now() } = {}) {
  const config = testConfig(configOverrides);
  const clock = manualClock(clockStart);
  const ctx = createContext({ config, clock });
  const { app, sessionMiddleware } = createApp(ctx, { rateLimits, log: silentLog });
  return { ctx, app, sessionMiddleware, clock, close: () => ctx.close() };
}

/**
 * supertest agent that keeps cookies and the current CSRF token.
 * `agent.send(method, url, body)` adds the token and picks up a rotated one from the response.
 */
export async function newAgent(target) {
  const agent = request.agent(target);
  const r = await agent.get('/api/auth/csrf');
  agent.csrf = r.body.token;
  agent.send = async (method, url, body) => {
    const res = await agent[method](url).set('X-CSRF-Token', agent.csrf).send(body);
    if (res.body?.csrfToken) agent.csrf = res.body.csrfToken;
    return res;
  };
  return agent;
}

export async function registerClient(target, username, password = 'password123', extra = {}) {
  const agent = await newAgent(target);
  const res = await agent.send('post', '/api/auth/register', { username, password, ...extra });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  agent.user = res.body.user;
  agent.lastResponse = res;
  return agent;
}

export async function createAdminAgent(ctx, target, username = 'boss', password = 'adminpass123') {
  await ctx.users.register({ username, password, role: 'admin' });
  const agent = await newAgent(target);
  const res = await agent.send('post', '/api/admin/login', { username, password });
  if (res.status !== 200) throw new Error(`admin login failed: ${res.status} ${JSON.stringify(res.body)}`);
  agent.user = res.body.user;
  agent.lastResponse = res;
  return agent;
}
