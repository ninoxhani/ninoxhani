// fetch wrapper: JSON, CSRF token, typed errors.
let csrf = null;

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function ensureCsrf() {
  if (!csrf) {
    const r = await fetch('/api/auth/csrf', { credentials: 'same-origin' });
    csrf = (await r.json()).token;
  }
  return csrf;
}

export async function api(method, url, body, { retry = true } = {}) {
  const headers = { Accept: 'application/json' };
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-CSRF-Token'] = await ensureCsrf();
  }
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Network error');
  }
  const data = await res.json().catch(() => ({}));
  if (data && typeof data.csrfToken === 'string') csrf = data.csrfToken;
  if (!res.ok) {
    const e = data.error || {};
    if (e.code === 'CSRF_INVALID' && retry) {
      csrf = null;
      return api(method, url, body, { retry: false });
    }
    throw new ApiError(res.status, e.code || `HTTP_${res.status}`, e.message, e.details);
  }
  return data;
}

export const get = (url) => api('GET', url);
export const post = (url, body) => api('POST', url, body ?? {});
export const put = (url, body) => api('PUT', url, body ?? {});
export const patch = (url, body) => api('PATCH', url, body ?? {});
export const del = (url) => api('DELETE', url);

/** Idempotency key. crypto.randomUUID needs a secure context; getRandomValues works everywhere. */
export function newKey() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
