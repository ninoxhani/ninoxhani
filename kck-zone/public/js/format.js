// Number/time formatting. Money is integer lekë, odds integer hundredths.
const group = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');

export const money = (n) => `${n < 0 ? '−' : ''}${group(Math.abs(Math.trunc(n)))} ALL`;
export const signedMoney = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${group(Math.abs(n))} ALL`;
export const odds = (o) => (Number(o) / 100).toFixed(2);

/** Line in tenths → "2.5"; signed for handicaps → "+1.5" / "−1.5". */
export const line = (l, signed = false) => {
  const v = (l / 10).toFixed(1);
  return signed && l > 0 ? `+${v}` : signed && l < 0 ? `−${v.slice(1)}` : v;
};

export const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
export const dateTime = (ts) =>
  new Date(ts).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

export function countdown(ms) {
  if (ms <= 0) return '0:00';
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}:${String(sec).padStart(2, '0')}`;
}

/** Multiple total odds exactly as the server computes it: product, rounded down to 0.01. */
export function multipleOdds(list) {
  if (!list.length) return 100n;
  let num = 1n;
  for (const o of list) num *= BigInt(o);
  return num / 100n ** BigInt(list.length - 1);
}
export const payout = (stake, totalOdds) => Number((BigInt(Math.trunc(stake || 0)) * BigInt(totalOdds)) / 100n);
