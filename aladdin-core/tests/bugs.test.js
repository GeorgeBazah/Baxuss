// Regression tests for bugs found in the audit of 2026-12. Each test failed on the code as received.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, evaluateGrid, createCasino, createJackpot, seededRng } from '../core/index.js';

const raw = JSON.parse(readFileSync(new URL('../games/aladdin/config.json', import.meta.url), 'utf8'));
const c = compile(raw);
const BET = 100, LB = 10;
const G = (r0, r1, r2) => [0, 1, 2, 3, 4].map((col) => [r0[col], r1[col], r2[col]]);
const F0 = ['a', 'k', 'q', 'a', 'k'], F2 = ['C', 'D', 'P', 'C', 'D'];
const mid = (m) => G(F0, m, F2);
const line0 = (grid) => evaluateGrid(c, grid, BET).lineWins.find((w) => w.line === 0);

// BUG 1: leading wilds were always paid as the first non-wild symbol, even when the wild run alone pays more.
test('BUG1: four leading wilds pay the wild table when it beats the substituted symbol', () => {
  const w = line0(mid(['W', 'W', 'W', 'W', 'q']));
  assert.equal(w.symbol, 'W');
  assert.equal(w.count, 4);
  assert.equal(w.amount, 175 * LB);
});

test('BUG1: three leading wilds followed by a scatter still pay the wild table', () => {
  const w = line0(mid(['W', 'W', 'W', 'S', 'a']));
  assert.ok(w, 'expected a line win');
  assert.equal(w.symbol, 'W');
  assert.equal(w.amount, 35 * LB);
});

test('BUG1: the substituted symbol still wins when it pays more than the wild run', () => {
  const w = line0(mid(['W', 'W', 'W', 'A', 'A']));
  assert.equal(w.symbol, 'A');
  assert.equal(w.amount, 875 * LB);
});

// BUG 2: a win larger than the box was silently cut. The player must be paid in full.
test('BUG2: wins are paid in full even when the box cannot cover them; the game pauses itself', () => {
  const k = createCasino({ config: { ...raw, platform: { ...raw.platform, boxStart: 5200 } }, rng: seededRng(11), now: Date.now });
  k.addPlayer({ id: 'p', name: 'p', bot: true, balance: 100_000_000 });
  let short = 0;
  for (let i = 0; i < 200000 && !k.isPaused(); i++) {
    const r = k.spin('p', 500);
    if (r.boxLimited) short++;
  }
  assert.equal(short, 0, 'no payout may be reduced');
  assert.equal(k.isPaused(), true, 'the game must stop when the box goes into deficit');
  assert.equal(k.reconcile(), true);
  assert.ok(k.summary().alerts.some((a) => a.level === 'bad'));
});

// BUG 3: a config with the jackpot disabled produced NaN everywhere in the books.
test('BUG3: casino works with the jackpot disabled', () => {
  const k = createCasino({ config: { ...raw, jackpot: { enabled: false } }, rng: seededRng(3), now: Date.now });
  for (let i = 0; i < 200; i++) k.spin('you', 20);
  const s = k.summary();
  assert.equal(s.box.total, s.box.cash + s.box.pool);
  assert.ok(Number.isFinite(s.box.cash), 'box.cash=' + s.box.cash);
  assert.equal(s.reconciled, true);
  assert.equal(createJackpot({ enabled: false }).amount(), 0);
});

// BUG 4: when the base game hit the win cap, the bonus statistic went negative.
test('BUG4: bonus statistic is never negative', () => {
  const k = createCasino({ config: { ...raw, maxWinMultiplier: 1 }, rng: seededRng(9), now: Date.now });
  k.addPlayer({ id: 'p', name: 'p', bot: true, balance: 10_000_000 });
  for (let i = 0; i < 5000; i++) k.spin('p', 100);
  assert.ok(k.summary().totals.all.bonus >= 0, 'bonus=' + k.summary().totals.all.bonus);
});
