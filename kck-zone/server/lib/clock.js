// Injectable clock: production uses Date.now; tests use a manual clock so timing logic
// (lockouts, match minutes, crash cash-out) can be tested without sleeping.
export const systemClock = { now: () => Date.now() };

export function manualClock(start = Date.UTC(2026, 0, 1)) {
  let t = start;
  return {
    now: () => t,
    set: (ms) => {
      t = ms;
    },
    advance: (ms) => {
      t += ms;
      return t;
    },
  };
}
