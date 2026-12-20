// Random sources. Production uses crypto; tests use a seeded PRNG so simulations are reproducible.
import crypto from 'node:crypto';

/** Uniform float in [0, 1) from 53 random bits (crypto). */
export function secureRandom() {
  const b = crypto.randomBytes(7);
  // 53 bits: 5 bits from b[0] + 48 bits from b[1..6]
  const hi = b[0] & 0x1f;
  const lo = b.readUIntBE(1, 6);
  return (hi * 2 ** 48 + lo) / 2 ** 53;
}

/** Deterministic PRNG (mulberry32) for tests. Returns a function () => [0, 1). */
export function seededRandom(seed = 1) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sample a Poisson(lambda) count by inversion (fine for the small rates used per match minute). */
export function samplePoisson(lambda, rand = secureRandom) {
  if (!(lambda > 0)) return 0;
  const u = rand();
  let k = 0;
  let p = Math.exp(-lambda);
  let cdf = p;
  while (u > cdf && k < 50) {
    k++;
    p = (p * lambda) / k;
    cdf += p;
  }
  return k;
}

/** Uniform integer in [min, max] (inclusive). */
export function randomInt(min, max, rand = secureRandom) {
  return min + Math.floor(rand() * (max - min + 1));
}
