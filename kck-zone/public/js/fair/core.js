// Provably-fair core, shared by the browser verifier (/fair) and the tests. Pure, async (Web Crypto).
// Runs unchanged in browsers and in Node ≥ 20 (globalThis.crypto.subtle).
//
//   server seed      : 64 hex chars (32 random bytes), committed as SHA-256(serverSeed as UTF-8 text)
//   bytes for cursor : HMAC-SHA256(key = serverSeed text, message = `${clientSeed}:${nonce}:${cursor}`)
//   floats           : 4 bytes each, f = b0/256 + b1/256² + b2/256³ + b3/256⁴  (8 floats per cursor)
//   crash            : u = first 52 bits of HMAC-SHA256(key = roundHash, message = salt) / 2^52
//                      crash = max(1.00, floor((10000 − edgeBp) / (100 · (1 − u))) / 100), capped at 10000.00
const enc = new TextEncoder();
const subtle = globalThis.crypto.subtle;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text) {
  return hex(await subtle.digest('SHA-256', enc.encode(text)));
}

async function hmac(keyText, message) {
  const key = await subtle.importKey('raw', enc.encode(keyText), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', key, enc.encode(message)));
}

export const bytesToFloat = (b, i) => b[i] / 256 + b[i + 1] / 256 ** 2 + b[i + 2] / 256 ** 3 + b[i + 3] / 256 ** 4;

export async function floats(serverSeed, clientSeed, nonce, count) {
  const out = [];
  for (let cursor = 0; out.length < count; cursor++) {
    const b = await hmac(serverSeed, `${clientSeed}:${nonce}:${cursor}`);
    for (let i = 0; i < 32 && out.length < count; i += 4) out.push(bytesToFloat(b, i));
  }
  return out;
}

// ── Game outcomes (identical formulas on the server) ──
export const diceRoll = (f) => Math.floor(f * 10000); // 0..9999 = 0.00..99.99
export const rouletteNumber = (f) => Math.floor(f * 37); // 0..36

/** Mine positions: Fisher–Yates over 0..24 driven by 24 floats; the first `mines` cells are mines. */
export function minePositions(fl, mines) {
  const cells = Array.from({ length: 25 }, (_, i) => i);
  for (let i = 24, k = 0; i >= 1; i--, k++) {
    const j = Math.floor(fl[k] * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  return cells.slice(0, mines).sort((a, b) => a - b);
}

export async function crashPoint(roundHash, salt, edgeBp) {
  const b = await hmac(roundHash, salt);
  // 52 bits: 4 bits of b[0] (low nibble) is not used; take the first 13 hex digits.
  const u = parseInt(hex(b).slice(0, 13), 16) / 2 ** 52;
  return crashFromU(u, edgeBp);
}

export const MAX_CRASH = 1_000_000; // 10000.00x in hundredths
export function crashFromU(u, edgeBp) {
  const c = Math.floor((10000 - edgeBp) / (100 * (1 - u)));
  return Math.min(MAX_CRASH, Math.max(100, c));
}

/** Crash multiplier curve: m(t) = e^(0.00006·t), t in ms. Returned in hundredths, rounded down. */
export const CRASH_GROWTH = 0.00006;
export const crashMultiplierAt = (ms) => Math.floor(100 * Math.exp(CRASH_GROWTH * Math.max(0, ms)) + 1e-9);
export const crashTimeFor = (hundredths) => Math.log(hundredths / 100) / CRASH_GROWTH;
