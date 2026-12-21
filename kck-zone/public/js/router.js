// History-API router. A view is `async (container, ctx) => cleanup?`.
import { on as onStore } from './store.js';

const routes = [];
let cleanup = null;
let container = null;
let token = 0;

export function route(pattern, view, extra = {}) {
  routes.push({ pattern, view, extra });
}

export function navigate(path, { replace = false } = {}) {
  if (path === location.pathname + location.search) return render();
  history[replace ? 'replaceState' : 'pushState']({}, '', path);
  render();
}

async function render() {
  const my = ++token;
  if (typeof cleanup === 'function') {
    try {
      cleanup();
    } catch (err) {
      console.error(err);
    }
  }
  cleanup = null;
  const path = location.pathname;
  const query = new URLSearchParams(location.search);
  let found = null;
  let params = [];
  for (const r of routes) {
    const m = path.match(r.pattern);
    if (m) {
      found = r;
      params = m.slice(1);
      break;
    }
  }
  document.body.classList.remove('slip-open');
  document.body.dataset.section = found?.extra.section ?? found?.extra.nav ?? '';
  for (const a of document.querySelectorAll('[data-nav]')) {
    const active = a.dataset.nav === (found?.extra.nav ?? '');
    a.classList.toggle('is-active', active);
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  container.innerHTML = '';
  window.scrollTo(0, 0);
  const view = found ? found.view : routes.notFound;
  const result = await view(container, { params, query, ...(found?.extra ?? {}) });
  if (my !== token) {
    if (typeof result === 'function') result();
    return;
  }
  cleanup = result;
  const h1 = container.querySelector('h1');
  if (h1) {
    h1.setAttribute('tabindex', '-1');
    h1.focus({ preventScroll: true });
  }
}

export function start(el, notFound) {
  container = el;
  routes.notFound = notFound;
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
    e.preventDefault();
    navigate(a.getAttribute('href'));
  });
  window.addEventListener('popstate', render);
  onStore('navigate', (path) => navigate(path));
  render();
}

export const rerender = () => render();
