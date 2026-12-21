import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { compile, evaluateGrid, playRound, drawGrid, seededRng } from '../core/index.js';

const raw = JSON.parse(readFileSync(new URL('../games/aladdin/config.json', import.meta.url), 'utf8'));
const c = compile(raw);
const BET = 100, LB = 10;

// Build grid[col][row] from 3 rows of 5 symbols.
const G = (r0, r1, r2) => [0, 1, 2, 3, 4].map((col) => [r0[col], r1[col], r2[col]]);
const F0 = ['a', 'k', 'q', 'a', 'k'], F2 = ['C', 'D', 'P', 'C', 'D']; // filler rows that never win, even next to wilds
const mid = (m) => G(F0, m, F2);

test('three of a kind pays 3x table at line bet', () => {
  const e = evaluateGrid(c, mid(['A', 'A', 'A', 'k', 'q']), BET);
  assert.equal(e.lineWin, 35 * LB);
  assert.equal(e.lineWins.length, 1);
});

test('wild substitutes and counts in the run', () => {
  assert.equal(evaluateGrid(c, mid(['W', 'A', 'A', 'k', 'q']), BET).lineWin, 35 * LB);
  assert.equal(evaluateGrid(c, mid(['A', 'W', 'A', 'A', 'k']), BET).lineWin, 175 * LB);
});

test('five wilds pay the wild table', () => {
  assert.equal(evaluateGrid(c, mid(['W', 'W', 'W', 'W', 'W']), BET).lineWin, 875 * LB);
});

test('a line starting with scatter pays nothing', () => {
  const e = evaluateGrid(c, mid(['S', 'A', 'A', 'A', 'A']), BET);
  assert.equal(e.lineWin, 0);
  assert.equal(e.scatterCount, 1);
});

test('wild(s) followed by scatter pay nothing (documented rule)', () => {
  assert.equal(evaluateGrid(c, mid(['W', 'W', 'S', 'A', 'A']), BET).lineWin, 0);
});

test('two wins on one spin are summed', () => {
  const e = evaluateGrid(c, G(['J', 'J', 'J', 'k', 'q'], ['A', 'A', 'A', 'q', 'k'], ['q', 'a', 'k', 'q', 'a']), BET);
  assert.equal(e.lineWin, (10 + 35) * LB);
  assert.equal(e.lineWins.length, 2);
});

test('scatter pays on total bet anywhere on the grid', () => {
  const e = evaluateGrid(c, G(['S', 'k', 'q', 'a', 'k'], ['a', 'S', 'k', 'q', 'a'], ['q', 'a', 'S', 'k', 'q']), BET);
  assert.equal(e.scatterCount, 3);
  assert.equal(e.scatterWin, c.scatterPay[0] * BET);
  assert.equal(e.lineWin, 0);
});

test('five scatters pay the top scatter prize', () => {
  const e = evaluateGrid(c, G(['S', 'k', 'q', 'a', 'S'], ['a', 'S', 'k', 'q', 'a'], ['q', 'a', 'S', 'S', 'q']), BET);
  assert.equal(e.scatterCount, 5);
  assert.equal(e.scatterWin, c.scatterPay[2] * BET);
});

test('bonus spins pay double and totals add up', () => {
  const rng = seededRng(5);
  let found = 0;
  for (let i = 0; i < 20000 && found < 3; i++) {
    const r = playRound(c, BET, rng);
    if (!r.bonus || r.capped) continue;
    found++;
    assert.ok(r.bonus.spins.length >= 10);
    for (const sp of r.bonus.spins) assert.equal(sp.win, evaluateGrid(c, sp.grid, BET, 2).win);
    assert.equal(r.totalWin, r.baseWin + r.bonus.spins.reduce((a, x) => a + x.win, 0));
    assert.equal(r.bonus.totalWin, r.totalWin - r.baseWin);
  }
  assert.equal(found, 3);
});

test('win cap is enforced and total equals cap when capped', () => {
  const small = compile({ ...raw, maxWinMultiplier: 20 });
  const rng = seededRng(9);
  let capped = 0;
  for (let i = 0; i < 40000; i++) {
    const r = playRound(small, BET, rng);
    assert.ok(r.totalWin <= 20 * BET);
    if (r.capped) { capped++; assert.equal(r.totalWin, 20 * BET); }
  }
  assert.ok(capped > 0);
});

test('free spins never exceed maxSpins', () => {
  const tight = compile({ ...raw, freeSpins: { award: 10, multiplier: 2, retrigger: 10, maxSpins: 12 } });
  const rng = seededRng(11);
  for (let i = 0; i < 30000; i++) {
    const r = playRound(tight, BET, rng);
    if (r.bonus) assert.ok(r.bonus.played <= 12 && r.bonus.awarded <= 12);
  }
});

test('all amounts are integers for every bet', () => {
  const rng = seededRng(3);
  for (const bet of c.bets) for (let i = 0; i < 3000; i++) {
    const r = playRound(c, bet, rng);
    assert.ok(Number.isInteger(r.totalWin) && r.totalWin >= 0);
  }
});

test('invalid bet is rejected', () => {
  assert.throws(() => playRound(c, 15, seededRng(1)), RangeError);
});

test('compile rejects broken configs', () => {
  assert.throws(() => compile({ ...raw, pay: { ...raw.pay, A: [1, 2] } }));
  assert.throws(() => compile({ ...raw, bets: [15] }));
  assert.throws(() => compile({ ...raw, symbols: raw.symbols.map((s) => ({ ...s, role: s.role === 'wild' ? 'symbol' : s.role })) }));
});

test('symbol frequencies match the weights', () => {
  const rng = seededRng(21), cnt = {};
  const N = 40000;
  for (let i = 0; i < N; i++) for (const col of drawGrid(c, rng)) for (const s of col) cnt[s] = (cnt[s] || 0) + 1;
  const total = N * 15;
  for (const s of raw.symbols) assert.ok(Math.abs(cnt[s.id] / total - s.weight / c.totalWeight) < 0.003, s.id);
});

test('golden: seed 1 reproduces the same 2000 rounds', () => {
  const rng = seededRng(1), h = createHash('sha1');
  for (let i = 0; i < 2000; i++) { const r = playRound(c, BET, rng); h.update(r.totalWin + ':' + r.grid.flat().join('') + ':' + r.jackpotHit + ';'); }
  assert.equal(h.digest('hex'), '7837bde28456687b12816ad27476511a949f289d');
});
