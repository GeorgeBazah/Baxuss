import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, playRound, createJackpot, seededRng } from '../core/index.js';

const raw = JSON.parse(readFileSync(new URL('../games/aladdin/config.json', import.meta.url), 'utf8'));
const c = compile(raw);
const J = c.jackpot;

test('feed adds 1.5% of the bet in centi and never creates fractions', () => {
  const jp = createJackpot(J);
  const before = jp.snapshot().pool;
  assert.equal(jp.feed(100), 150);                 // 1.50 units
  assert.equal(jp.snapshot().pool, before + 150);
  for (const b of c.bets) if (b >= J.minBet) assert.ok(Number.isInteger(jp.feed(b)));
});

test('bets below the minimum neither feed nor qualify', () => {
  const jp = createJackpot(J), before = jp.snapshot().pool;
  assert.equal(jp.feed(10), 0);
  assert.equal(jp.snapshot().pool, before);
  const rng = seededRng(4);
  for (let i = 0; i < 20000; i++) assert.equal(playRound(c, 10, rng).jackpotHit, false);
});

test('pool is capped and the excess is tracked as overflow', () => {
  const small = createJackpot({ ...J, cap: 60000, seed: 50000 });
  for (let i = 0; i < 100000; i++) small.feed(100);
  const s = small.snapshot();
  assert.equal(s.pool, 60000 * 100);
  assert.ok(s.overflow > 0);
});

test('paying resets to the seed, keeps the sub-unit remainder, pays whole units', () => {
  const jp = createJackpot(J);
  jp.feed(100); jp.feed(100); jp.feed(100);        // +4.50 units
  const amount = jp.pay();
  assert.equal(amount, J.seed + 4);                 // seed + 4 whole units, 0.50 stays
  const s = jp.snapshot();
  assert.equal(s.pool, J.seed * 100 + 50);
  assert.equal(s.hits, 1);
});

test('reseed can be smaller than the configured seed (funded by the box)', () => {
  const jp = createJackpot(J); jp.feed(100);
  const amount = jp.pay(1000);
  assert.equal(amount, J.seed + 1);
  assert.equal(jp.snapshot().pool, 1000 * 100 + 50);
  assert.equal(jp.snapshot().seedFunded, J.seed + 1000);
});

test('conservation: seeds + contributions = pool + paid + overflow (centi), over random activity', () => {
  const jp = createJackpot({ ...J, cap: 120000 });
  const rng = seededRng(77);
  for (let i = 0; i < 50000; i++) {
    jp.feed(c.bets[rng.int(c.bets.length)]);
    if (rng.int(500) === 0) jp.pay();
  }
  const s = jp.snapshot();
  assert.equal(s.seedFunded * 100 + s.contributed, s.pool + s.paid * 100 + s.overflow);
});

test('hit probability scales with the bet (5x bet => 5x hits)', () => {
  const hot = compile({ ...raw, jackpot: { ...raw.jackpot, oneIn: 100 } });   // 1% at bet 100
  const N = 200000, count = (bet) => { const r = seededRng(bet); let h = 0; for (let i = 0; i < N; i++) if (playRound(hot, bet, r, { detail: false }).jackpotHit) h++; return h; };
  const h100 = count(100), h500 = count(500);
  assert.ok(Math.abs(h100 / N - 0.01) < 0.002, 'p100=' + h100 / N);
  assert.ok(Math.abs(h500 / h100 - 5) < 0.6, 'ratio=' + h500 / h100);
});

test('disabled jackpot never hits and compile validates the settings', () => {
  const off = compile({ ...raw, jackpot: { enabled: false } });
  const r = seededRng(5);
  for (let i = 0; i < 20000; i++) assert.equal(playRound(off, 500, r, { detail: false }).jackpotHit, false);
  assert.throws(() => compile({ ...raw, jackpot: { ...raw.jackpot, cap: 10 } }));
  assert.throws(() => compile({ ...raw, jackpot: { ...raw.jackpot, contributionBp: 0 } }));
  assert.throws(() => compile({ ...raw, jackpot: { ...raw.jackpot, oneIn: 1e9 } }));
});
