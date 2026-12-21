import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCasino, seededRng } from '../core/index.js';

const raw = JSON.parse(readFileSync(new URL('../games/aladdin/config.json', import.meta.url), 'utf8'));
const make = (over = {}) => createCasino({ config: { ...raw, ...over }, rng: seededRng(11), now: Date.now });
const R = { reason: 'اختبار' };

test('settings start from the config and need a reason', () => {
  const k = make();
  assert.deepEqual(k.settings().bets, raw.bets);
  assert.equal(k.settings().playerStart, raw.platform.playerStart);
  assert.throws(() => k.updateSettings({ playerStart: 500 }, {}), /REASON_REQUIRED/);
  assert.throws(() => k.updateSettings({ playerStart: 500 }, { reason: ' a ' }), /REASON_REQUIRED/);
});

test('bad values are rejected and nothing is applied (all-or-nothing)', () => {
  const k = make();
  for (const p of [{ bets: [] }, { bets: [10, 7] }, { bets: [10, 10] }, { playerStart: 5 }, { playerStart: 1.5 }, { lowBoxRatio: 2 }, { connectedWindowSec: 1 }])
    assert.throws(() => k.updateSettings(p, R), /BAD_VALUE/, JSON.stringify(p));
  assert.throws(() => k.updateSettings({ playerStart: 500, legalRtp: { min: 0, max: 1 } }, R), /UNKNOWN_SETTING/);
  assert.equal(k.settings().playerStart, raw.platform.playerStart);
  assert.throws(() => k.updateSettings({ playerStart: raw.platform.playerStart }, R), /NO_CHANGE/);
});

test('disabling bets: they are refused on spin, hidden from the game, and audited', () => {
  const k = make();
  const s = k.updateSettings({ bets: [500, 20, 100] }, R);
  assert.deepEqual(s.bets, [20, 100, 500]);
  assert.deepEqual(k.config().bets, [20, 100, 500]);
  assert.throws(() => k.spin('you', 10), /BET_NOT_ALLOWED/);
  k.spin('you', 20);
  assert.equal(k.minBet, 20);
  const a = k.summary().audit[0];
  assert.equal(a.type, 'settings');
  assert.deepEqual(a.changes[0], { key: 'bets', from: raw.bets, to: [20, 100, 500] });
});

test('thresholds drive the summary (low-box alert, connected window)', () => {
  let t = 1_000_000;
  const k = createCasino({ config: raw, rng: seededRng(1), now: () => t });
  assert.ok(!k.summary().alerts.some((a) => a.text.includes('منخفض')));
  k.updateSettings({ lowBoxRatio: 0.9 }, R);                         // cash 45,000 is not below 90% of 50,000...
  assert.ok(!k.summary().alerts.some((a) => a.text.includes('منخفض')));
  k.fundBox(1000, { direction: 'out', ...R });                       // ...44,000 is below 90% of 49,000
  assert.ok(k.summary().alerts.some((a) => a.text.includes('منخفض')));
  t += 20_000;
  assert.equal(k.summary().players.connected, 1);
  k.updateSettings({ connectedWindowSec: 10 }, R);
  assert.equal(k.summary().players.connected, 0);
});

test('box deposit and withdrawal move capital and keep the books reconciled', () => {
  const k = make();
  const before = k.summary();
  k.fundBox(10000, { direction: 'in', ...R });
  let s = k.summary();
  assert.equal(s.capital, before.capital + 10000);
  assert.equal(s.box.cash, before.box.cash + 10000);
  assert.equal(s.box.change, before.box.change);
  assert.equal(s.reconciled, true);
  k.fundBox(3000, { direction: 'out', ...R });
  s = k.summary();
  assert.equal(s.capital, before.capital + 7000);
  assert.equal(s.reconciled, true);
  assert.throws(() => k.fundBox(10_000_000, { direction: 'out', ...R }), /NOT_ENOUGH_CASH/);
  assert.throws(() => k.fundBox(0, { direction: 'in', ...R }), /BAD_AMOUNT/);
  assert.throws(() => k.fundBox(100, { direction: 'up', ...R }), /BAD_REQUEST/);
  assert.throws(() => k.fundBox(100, { direction: 'in' }), /REASON_REQUIRED/);
  assert.deepEqual(s.audit.slice(0, 2).map((a) => a.type), ['fund-out', 'fund-in']);
});

test('after a deficit the game cannot resume until the box is funded', () => {
  const k = make({ platform: { ...raw.platform, boxStart: 5200 } });
  k.addPlayer({ id: 'p', name: 'p', bot: true, balance: 100_000_000 });
  for (let i = 0; i < 200000 && !k.isPaused(); i++) k.spin('p', 500);
  assert.equal(k.isPaused(), true);
  const cash = k.summary().box.cash;
  assert.ok(cash < 0);
  assert.throws(() => k.setPaused(false), /BOX_DEFICIT/);
  k.fundBox(Math.ceil(-cash) + 1000, { direction: 'in', ...R });
  k.setPaused(false);
  assert.equal(k.isPaused(), false);
  assert.equal(k.reconcile(), true);
});

test('reset keeps settings and restores the starting capital', () => {
  const k = make();
  k.updateSettings({ playerStart: 2000 }, R);
  k.fundBox(5000, { direction: 'in', ...R });
  k.reset();
  assert.equal(k.settings().playerStart, 2000);
  assert.equal(k.player('you').balance, 2000);
  assert.equal(k.summary().capital, raw.platform.boxStart);
  assert.equal(k.reconcile(), true);
});
