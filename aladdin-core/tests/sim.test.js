import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, playRound, seededRng } from '../core/index.js';
import { profileConfig, runChunk, mergeStats, runSessions, summarize, newStats } from '../core/sim.js';
import { startRun } from '../sim/runner.js';
import { renderReport } from '../sim/report.js';

const raw = JSON.parse(readFileSync(new URL('../games/aladdin/config.json', import.meta.url), 'utf8'));
const active = raw.rtpProfiles.find((p) => p.id === raw.activeProfile);
const c = compile(profileConfig(raw, raw.activeProfile));

test('quick RTP sanity (loose bounds; real acceptance = 100M-spin run)', () => {
  const rng = seededRng(2024), N = 300000;
  let win = 0;
  for (let i = 0; i < N; i++) win += playRound(c, 100, rng, { detail: false }).totalWin;
  const rtp = win / (N * 100);
  assert.ok(rtp > 0.78 && rtp < 1.04, 'rtp=' + rtp);
});

test('profileConfig picks the profile pay table and rejects unknown ids', () => {
  assert.deepEqual(profileConfig(raw, 'r936').pay, raw.rtpProfiles.find((p) => p.id === 'r936').pay);
  assert.equal(profileConfig(raw, 'base'), raw);
  assert.throws(() => profileConfig(raw, 'nope'), /unknown profile/);
});

test('a chunk is internally consistent: buckets cover every round, parts add up to the RTP', () => {
  const s = runChunk(c, { spins: 200000, bet: 100, rng: seededRng(3) });
  assert.equal(s.n, 200000);
  assert.equal(s.buckets.reduce((a, b) => a + b, 0), s.n);
  assert.equal(s.buckets[0], s.n - s.wins);
  assert.ok(Math.abs(s.bucketSum.reduce((a, b) => a + b, 0) - s.sum) < 1e-6);
  const parts = s.line + s.scat + s.bonus + s.jp;
  assert.ok(Math.abs(parts - s.sum) / s.n < 0.005, `parts ${parts} vs sum ${s.sum}`);   // differs only by capped rounds
  const lineSym = Object.values(s.sym).reduce((a, b) => a + b, 0);
  assert.ok(lineSym >= s.line, 'symbol totals include base-game line wins');
});

test('the same seed reproduces the same chunk; merge adds exactly', () => {
  const a = runChunk(c, { spins: 50000, bet: 100, rng: seededRng(9) }), b = runChunk(c, { spins: 50000, bet: 100, rng: seededRng(9) });
  assert.deepEqual(a, b);
  const m = mergeStats(a, runChunk(c, { spins: 30000, bet: 100, rng: seededRng(10) }));
  assert.equal(m.n, 80000);
  assert.equal(mergeStats(newStats(), a).sum, a.sum);
});

test('sessions: counts are coherent and reproducible', () => {
  const s = runSessions(c, { count: 500, length: 100, bankroll: 50, bet: 100, rng: seededRng(4) });
  assert.equal(s.ends.length, 500);
  assert.ok(s.busted >= 0 && s.busted <= 500);
  assert.ok(s.played <= 500 * 100);
  assert.deepEqual(runSessions(c, { count: 500, length: 100, bankroll: 50, bet: 100, rng: seededRng(4) }), s);
});

test('summarize: verdict follows the distance to the target', () => {
  const s = runChunk(c, { spins: 100000, bet: 100, rng: seededRng(5) });
  const meta = { profile: 'x', bet: 100, rng: 'seeded', workers: 1, seconds: 1 };
  assert.equal(summarize(s, null, { ...meta, target: null }).verdict, 'n/a');
  const r = summarize(s, null, { ...meta, target: s.sum / s.n });
  assert.ok(['PASS', 'LOW'].includes(r.verdict));
  const big = { ...s, n: s.n * 10000, sum: s.sum * 10000, sumSq: s.sumSq * 10000 };   // same mean, tiny error bar
  assert.equal(summarize(big, null, { ...meta, target: s.sum / s.n }).verdict, 'PASS');
  assert.equal(summarize(big, null, { ...meta, target: s.sum / s.n + 0.05 }).verdict, 'FAIL');
});

test('parallel runner: exact spin count, reproducible, matches the profile target', async () => {
  const opts = { raw, profile: raw.activeProfile, spins: 400000, bet: 100, seed: 7, workers: 2, sessions: { count: 400, length: 50, bankroll: 20 } };
  const [r1, r2] = await Promise.all([startRun(opts).promise, startRun(opts).promise]);
  assert.equal(r1.spins, 400000);
  assert.equal(r1.workers, 2);
  assert.equal(r1.rtp, r2.rtp);
  assert.equal(r1.sessions.count, 400);
  assert.ok(Math.abs(r1.rtp - active.rtp) < 5 * r1.se + 0.01, `rtp ${r1.rtp} vs ${active.rtp}`);
});

test('parallel runner: stop rejects with STOPPED, bad input is refused before any thread starts', async () => {
  const run = startRun({ raw, spins: 50_000_000, bet: 100, workers: 2 });
  setTimeout(() => run.stop(), 50);
  await assert.rejects(run.promise, /STOPPED/);
  assert.throws(() => startRun({ raw, spins: 10, bet: 100 }), RangeError);
  assert.throws(() => startRun({ raw, spins: 100000, bet: 7 }), RangeError);
  assert.throws(() => startRun({ raw, profile: 'nope', spins: 100000, bet: 100 }), /unknown profile/);
});

test('report renders every profile and escapes text', () => {
  const s = runChunk(c, { spins: 20000, bet: 100, rng: seededRng(6) });
  const r = summarize(s, null, { profile: '<x>', game: 'g', bet: 100, rng: 'seeded', workers: 1, seconds: 1, target: 0.9 });
  const html = renderReport([r, { ...r, profile: 'y' }]);
  assert.ok(html.includes('&lt;x&gt;') && !html.includes('<x>'));
  assert.ok(html.includes('مقارنة ملفات الربح'));
  assert.ok(!/<script/i.test(html));
});
