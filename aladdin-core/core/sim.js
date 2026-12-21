// Simulator math: pure functions on the SAME engine the server plays. No I/O, no threads (see sim/runner.js).
// A run is split in chunks (one per worker); each chunk returns raw sums that mergeStats() adds up exactly,
// then summarize() turns them into the report object used by the CLI, the HTML report and the admin panel.
import { playRound } from './engine.js';
import { createJackpot } from './jackpot.js';

// Win-size buckets, as a multiple of the total bet. Bucket 0 = no win.
export const BUCKETS = [1, 2, 5, 10, 25, 100, 500];
export const BUCKET_LABELS = ['لا ربح', 'أقل من 1×', '1× – 2×', '2× – 5×', '5× – 10×', '10× – 25×', '25× – 100×', '100× – 500×', '500× فأكثر'];
const bucketOf = (x) => { if (x <= 0) return 0; let i = 1; for (const t of BUCKETS) if (x >= t) i++; return i; };

// The playable config of one RTP profile ('base' or null = the pay table written at the top of the config).
export function profileConfig(raw, id) {
  if (!id || id === 'base') return raw;
  const p = (raw.rtpProfiles || []).find((x) => x.id === id);
  if (!p) throw new Error('unknown profile: ' + id);
  return { ...raw, pay: p.pay, scatterPay: p.scatterPay };
}

export function newStats() {
  return {
    n: 0, sum: 0, sumSq: 0, line: 0, scat: 0, bonus: 0, jp: 0, wins: 0, lineHits: 0, trig: 0, bonusSpins: 0, bonusMax: 0,
    max: 0, capped: 0, jpHits: 0, streak: 0, buckets: new Array(BUCKETS.length + 2).fill(0), bucketSum: new Array(BUCKETS.length + 2).fill(0), sym: {},
  };
}

// Play `spins` rounds at `bet`. All sums are in multiples of the bet (ratios), so they add up across chunks.
export function runChunk(c, { spins, bet, rng, onProgress, every = 250000 }) {
  const s = newStats(), jp = createJackpot(c.jackpot), acc = {};
  let run = 0;
  for (let i = 0; i < spins; i++) {
    const r = playRound(c, bet, rng, { detail: false, acc });
    jp.feed(bet);
    const jw = r.jackpotHit ? jp.pay() : 0;
    const x = (r.totalWin + jw) / bet;
    s.n++; s.sum += x; s.sumSq += x * x;
    s.line += r.baseLineWin / bet; s.scat += r.scatterWin / bet; s.jp += jw / bet;
    if (r.baseLineWin > 0) s.lineHits++;
    if (r.bonus) { s.trig++; s.bonusSpins += r.bonus.played; s.bonus += r.bonus.totalWin / bet; if (r.bonus.totalWin / bet > s.bonusMax) s.bonusMax = r.bonus.totalWin / bet; }
    if (jw) s.jpHits++;
    if (r.capped) s.capped++;
    if (x > s.max) s.max = x;
    if (x > 0) { s.wins++; run = 0; } else if (++run > s.streak) s.streak = run;
    const b = bucketOf(x); s.buckets[b]++; s.bucketSum[b] += x;
    if (onProgress && (i + 1) % every === 0) onProgress(i + 1);
  }
  for (const k in acc) s.sym[k] = acc[k] / bet;
  return s;
}

export function mergeStats(a, b) {
  const m = newStats();
  for (const k of ['n', 'sum', 'sumSq', 'line', 'scat', 'bonus', 'jp', 'wins', 'lineHits', 'trig', 'bonusSpins', 'capped', 'jpHits']) m[k] = a[k] + b[k];
  for (const k of ['bonusMax', 'max', 'streak']) m[k] = Math.max(a[k], b[k]);
  m.buckets = a.buckets.map((x, i) => x + b.buckets[i]);
  m.bucketSum = a.bucketSum.map((x, i) => x + b.bucketSum[i]);
  for (const src of [a.sym, b.sym]) for (const k in src) m.sym[k] = (m.sym[k] || 0) + src[k];
  return m;
}

// Player sessions: each session starts with `bankroll` (in bets) and plays up to `length` rounds or until it can't bet.
export function runSessions(c, { count, length, bankroll, bet, rng }) {
  const ends = [], jp = createJackpot(c.jackpot);
  let busted = 0, played = 0;
  for (let i = 0; i < count; i++) {
    let bal = bankroll * bet, k = 0;
    for (; k < length && bal >= bet; k++) {
      bal -= bet;
      const r = playRound(c, bet, rng, { detail: false });
      jp.feed(bet);
      bal += r.totalWin + (r.jackpotHit ? jp.pay() : 0);
    }
    if (bal < bet) busted++;
    played += k; ends.push(bal / bet);
  }
  return { count, length, bankroll, busted, played, ends };
}

export function mergeSessions(a, b) {
  if (!a) return b; if (!b) return a;
  return { count: a.count + b.count, length: a.length, bankroll: a.bankroll, busted: a.busted + b.busted, played: a.played + b.played, ends: a.ends.concat(b.ends) };
}

const q = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;

// meta: { profile, target, acceptance, legal, bet, rng, workers, seconds, game }
export function summarize(s, sessions, meta) {
  const n = s.n, rtp = n ? s.sum / n : 0;
  const sd = n ? Math.sqrt(Math.max(0, s.sumSq / n - rtp * rtp)) : 0, se = n ? sd / Math.sqrt(n) : 0;
  const target = meta.target ?? null;
  let verdict = 'n/a', z = null;
  if (target != null && n) {
    z = se ? Math.abs(rtp - target) / se : 0;
    verdict = se > 0.005 ? 'LOW' : z <= 3 ? 'PASS' : z <= 4 ? 'WARN' : 'FAIL';
  }
  const volatility = sd < 4 ? 'منخفض' : sd < 10 ? 'متوسط' : sd < 20 ? 'عالٍ' : 'عالٍ جدًا';
  const out = {
    profile: meta.profile, game: meta.game, bet: meta.bet, rng: meta.rng, workers: meta.workers, seconds: meta.seconds,
    spins: n, rtp, sd, se, ci95: 1.96 * se, target, z, verdict, volatility,
    houseEdge: 1 - rtp, legal: meta.legal || null, legalOk: meta.legal && target != null ? target >= meta.legal.min && target <= meta.legal.max : null,
    acceptance: meta.acceptance || null,
    parts: { line: s.line / n, scatter: s.scat / n, bonus: s.bonus / n, jackpot: s.jp / n },
    hitRate: s.wins / n, lineHitRate: s.lineHits / n,
    bonus: { rate: s.trig / n, oneIn: s.trig ? n / s.trig : null, avgSpins: s.trig ? s.bonusSpins / s.trig : null, avgWin: s.trig ? s.bonus / s.trig : null, maxWin: s.bonusMax },
    jackpot: { hits: s.jpHits, oneIn: s.jpHits ? n / s.jpHits : null, share: s.jp / n },
    maxWin: s.max, capped: s.capped, longestLosingStreak: s.streak,
    distribution: s.buckets.map((cnt, i) => ({ label: BUCKET_LABELS[i], share: cnt / n, rtp: s.bucketSum[i] / n, count: cnt })),
    symbols: Object.entries(s.sym).map(([id, v]) => ({ id, rtp: v / n })).sort((a, b) => b.rtp - a.rtp),
    // spins needed for a ±0.1% and ±0.5% confidence interval (95%) at this volatility
    precision: { for01: Math.ceil((1.96 * sd / 0.001) ** 2), for05: Math.ceil((1.96 * sd / 0.005) ** 2) },
    sessions: null,
  };
  if (sessions && sessions.count) {
    const e = [...sessions.ends].sort((a, b) => a - b);
    out.sessions = {
      count: sessions.count, length: sessions.length, bankroll: sessions.bankroll,
      bustRate: sessions.busted / sessions.count, profitRate: e.filter((x) => x > sessions.bankroll).length / sessions.count,
      avgSpins: sessions.played / sessions.count,
      end: { p10: q(e, 0.1), p25: q(e, 0.25), median: q(e, 0.5), p75: q(e, 0.75), p90: q(e, 0.9) },
    };
  }
  return out;
}
