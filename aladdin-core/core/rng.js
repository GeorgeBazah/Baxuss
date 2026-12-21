import { randomFillSync } from 'node:crypto';

// Unbiased integer in [0, n) from a uint32 source (rejection sampling, no modulo bias).
function makeInt(next32) {
  return (n) => {
    if (!Number.isInteger(n) || n <= 0 || n > 0x100000000) throw new RangeError('rng.int: bad n');
    const lim = 0x100000000 - (0x100000000 % n);
    let x;
    do { x = next32(); } while (x >= lim);
    return x % n;
  };
}

// Production RNG: OS cryptographic randomness, buffered for speed.
export function secureRng() {
  const buf = new Uint32Array(16384);
  let i = buf.length;
  const next32 = () => {
    if (i === buf.length) { randomFillSync(buf); i = 0; }
    return buf[i++];
  };
  return { int: makeInt(next32), kind: 'secure' };
}

// Test / fast-simulation RNG: seeded sfc32. NEVER use for real rounds.
export function seededRng(seed = 1) {
  let a = (seed ^ 0x9e3779b9) >>> 0, b = 0x243f6a88, c = 0xb7e15162, d = Math.imul(seed, 2654435761) >>> 0;
  const next32 = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return t >>> 0;
  };
  for (let k = 0; k < 20; k++) next32();
  return { int: makeInt(next32), kind: 'seeded' };
}
