import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCasino, seededRng } from '../core/index.js';

const raw = JSON.parse(readFileSync(new URL('../games/aladdin/config.json', import.meta.url), 'utf8'));
const make = (over = {}, clock) => createCasino({ config: { ...raw, ...over }, rng: seededRng(11), now: clock || Date.now });
const hot = { jackpot: { ...raw.jackpot, oneIn: 200 } };    // jackpot hits often, to exercise the money paths

test('the box starts at 50,000 split between available cash and the jackpot seed', () => {
  const s = make().summary();
  assert.equal(s.box.total, 50000);
  assert.equal(s.box.pool, raw.jackpot.seed);
  assert.equal(s.box.cash, 50000 - raw.jackpot.seed);
  assert.equal(s.reconciled, true);
});

test('bets flow into the box, wins flow out, books always reconcile (many players, frequent jackpots)', () => {
  const k = make({ ...hot, platform: { ...raw.platform, boxStart: 5_000_000 } });   // frequent jackpots need a box that can fund the reseeds
  for (let i = 0; i < 30; i++) k.addPlayer({ id: 'B' + i, name: 'b' + i, bot: true, balance: 2000 });
  const rng = seededRng(5);
  for (let i = 0; i < 40000; i++) {
    const p = k.players()[rng.int(31)];
    const bet = k.config().bets[rng.int(6)];
    if (p.balance >= bet) k.spin(p.id, bet);
    if (i % 5000 === 0) assert.equal(k.reconcile(), true);
  }
  const s = k.summary();
  assert.equal(s.reconciled, true);
  assert.equal(s.consistent, true);
  assert.ok(s.jackpot.hits > 0);
  assert.ok(s.box.cash >= 0);
  assert.equal(s.flows.net, s.flows.bets - s.flows.paidTotal);
});

test('a tiny box: wins are still paid in full, the deficit is recorded and the game pauses itself', () => {
  const k = make({ ...hot, platform: { ...raw.platform, boxStart: 5200 }, jackpot: { ...hot.jackpot, seed: 5000 } });
  k.addPlayer({ id: 'p', name: 'p', bot: true, balance: 100000 });
  for (let i = 0; i < 30000 && !k.isPaused(); i++) { const p = k.player('p'); if (p.balance >= 500) k.spin('p', 500); }
  const s = k.summary();
  assert.equal(s.reconciled, true);
  assert.ok(s.limited.count > 0, 'expected a win larger than the box');
  assert.equal(s.paused, true);
  assert.equal(s.audit[0].type, 'auto-pause');
  assert.throws(() => k.spin('p', 500), /GAME_PAUSED/);
});

test('profile change: legal range, reason and confirmation are enforced, and it is audited', () => {
  const k = make();
  const act = k.summary().profile.active;
  const other = raw.rtpProfiles.find((p) => p.id !== act && p.rtp >= 0.85 && p.rtp <= 0.95).id;
  assert.throws(() => k.setProfile(other, { reason: '', confirm: true }), /REASON_REQUIRED/);
  assert.throws(() => k.setProfile(other, { reason: 'test change' }), /CONFIRM_REQUIRED/);
  assert.throws(() => k.setProfile('nope', { reason: 'test change', confirm: true }), /PROFILE_UNKNOWN/);
  assert.throws(() => k.setProfile(act, { reason: 'test change', confirm: true }), /ALREADY_ACTIVE/);
  k.setProfile(other, { reason: 'lower the margin', confirm: true });
  const s = k.summary();
  assert.equal(s.profile.active, other);
  assert.equal(s.audit[0].type, 'rtp-profile');
  assert.equal(s.audit[0].to, other);
  // a profile outside the legal range is rejected
  const strict = make({ platform: { ...raw.platform, legalRtp: { min: 0.9, max: 0.91 } } });
  const bad = raw.rtpProfiles.find((p) => p.rtp < 0.9).id;
  assert.throws(() => strict.setProfile(bad, { reason: 'test change', confirm: true }), /OUT_OF_LEGAL_RANGE/);
});

test('connected vs disconnected accounts follow the heartbeat window', () => {
  let t = 1000000;
  const k = make({}, () => t);
  k.addPlayer({ id: 'b1', name: 'b1', bot: true, balance: 500 });
  let s = k.summary();
  assert.equal(s.players.connected, 2);
  t += 31000;
  k.heartbeat('you');
  s = k.summary();
  assert.equal(s.players.connected, 1);
  assert.equal(s.players.disconnected, 1);
  assert.equal(s.players.moneyDisconnected, 500);
  assert.equal(s.players.moneyConnected, raw.platform.playerStart);
});

test('broke players are counted with their total bets', () => {
  const k = make();
  k.addPlayer({ id: 'r', name: 'r', bot: true, balance: 60 });
  while (k.player('r').balance >= 10) { const p = k.player('r'); k.spin('r', Math.min(10, p.balance >= 10 ? 10 : 10)); }
  const s = k.summary();
  const mine = s.players.broke.list.find((x) => x.name === 'r');
  assert.ok(mine && mine.bets >= 60);
  assert.ok(s.players.broke.bets >= mine.bets);
});

test('clearing bots keeps the books reconciled and the totals consistent', () => {
  const k = make(hot);
  for (let i = 0; i < 10; i++) k.addPlayer({ id: 'B' + i, name: 'b' + i, bot: true, balance: 1000 });
  for (let i = 0; i < 3000; i++) { const p = k.players()[1 + (i % 10)]; if (p.balance >= 20) k.spin(p.id, 20); }
  k.clearBots();
  const s = k.summary();
  assert.equal(s.players.total, 1);
  assert.equal(s.reconciled, true);
  assert.equal(s.consistent, true);
});

test('emergency stop blocks spins and invalid requests are rejected', () => {
  const k = make();
  assert.throws(() => k.spin('you', 15), /BET_NOT_ALLOWED/);
  assert.throws(() => k.spin('ghost', 100), /UNKNOWN_PLAYER/);
  k.setPaused(true, 'maintenance');
  assert.throws(() => k.spin('you', 100), /GAME_PAUSED/);
  k.setPaused(false);
  assert.doesNotThrow(() => k.spin('you', 100));
  const p = k.player('you'); p.balance = 5;
  assert.throws(() => k.spin('you', 10), /INSUFFICIENT_FUNDS/);
});

test('summary() returns an independent snapshot (later spins do not change an earlier summary)', () => {
  const k = make();
  const before = k.summary();
  for (let i = 0; i < 20; i++) k.spin('you', 10);
  assert.equal(before.totals.all.spins, 0);
  assert.equal(k.summary().totals.all.spins, 20);
});
