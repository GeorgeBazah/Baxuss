import test from 'node:test';
import assert from 'node:assert/strict';
import { seededRng, secureRng } from '../core/index.js';

test('seeded rng is deterministic', () => {
  const a = seededRng(42), b = seededRng(42);
  for (let i = 0; i < 1000; i++) assert.equal(a.int(1000), b.int(1000));
});

test('int rejects invalid bounds', () => {
  const r = secureRng();
  for (const bad of [0, -1, 1.5, NaN]) assert.throws(() => r.int(bad), RangeError);
});

for (const [name, rng] of [['seeded', seededRng(7)], ['secure', secureRng()]]) {
  test(`${name}: int(3) is uniform (no modulo bias)`, () => {
    const N = 300000, cnt = [0, 0, 0];
    for (let i = 0; i < N; i++) cnt[rng.int(3)]++;
    for (const x of cnt) assert.ok(Math.abs(x / N - 1 / 3) < 0.01, `${cnt}`);
  });
  test(`${name}: int(60) chi-square is sane`, () => {
    const N = 600000, k = 60, cnt = new Array(k).fill(0);
    for (let i = 0; i < N; i++) cnt[rng.int(k)]++;
    const e = N / k, chi = cnt.reduce((a, x) => a + (x - e) ** 2 / e, 0);
    assert.ok(chi < 110, `chi2=${chi}`); // df=59, p~0.0001 at ~110
  });
}
