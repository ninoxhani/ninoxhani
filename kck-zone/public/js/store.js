// Shared client state + a tiny event bus.
const listeners = new Map();

export const state = {
  user: null,
  serverOffset: 0, // serverNow − Date.now()
  connected: false,
};

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event)?.delete(fn);
}

export function emit(event, data) {
  for (const fn of listeners.get(event) ?? []) {
    try {
      fn(data);
    } catch (err) {
      console.error(`[store] ${event} handler failed`, err);
    }
  }
}

export const serverNow = () => Date.now() + state.serverOffset;

export function setUser(user) {
  state.user = user;
  emit('user', user);
}

export function setBalance(balance) {
  if (!state.user) return;
  const prev = state.user.balance;
  state.user = { ...state.user, balance };
  emit('balance', { balance, prev });
}
