// Monte Carlo simulator. Runs the SAME core engine used by the server.
// Usage: node sim/run.js [--spins 1000000] [--bet 100] [--seed 1] [--secure] [--profile r910] [--config games/aladdin/config.json] [--out sim/report.html]
// By default it measures the active RTP profile, i.e. the exact pay table the server plays.
import { readFileSync, writeFileSync } from 'node:fs';
import { compile, playRound, seededRng, secureRng, createJackpot } from '../core/index.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => {
  if (x.startsWith('--')) a.push([x.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
  return a;
}, []));
const spins = Number(args.spins ?? 1_000_000);
const bet = Number(args.bet ?? 100);
const cfgPath = args.config ?? new URL('../games/aladdin/config.json', import.meta.url).pathname;
const out = args.out ?? new URL('./report.html', import.meta.url).pathname;
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
const profileId = args.profile ?? cfg.activeProfile ?? null;
const prof = profileId ? (cfg.rtpProfiles || []).find((x) => x.id === profileId) : null;
if (profileId && !prof) throw new Error('unknown profile: ' + profileId);
const c = compile(prof ? { ...cfg, pay: prof.pay, scatterPay: prof.scatterPay } : cfg);
const rng = args.secure ? secureRng() : seededRng(Number(args.seed ?? 1));

const jp = createJackpot(c.jackpot);
const s = { jpWin: 0, sum: 0, sumSq: 0, line: 0, scat: 0, bonus: 0, hits: 0, trig: 0, bspins: 0, max: 0, capped: 0, tiers: {} };
const t0 = Date.now();
for (let i = 0; i < spins; i++) {
  const r = playRound(c, bet, rng, { detail: false });
  jp.feed(bet);
  let jw = 0;
  if (r.jackpotHit) jw = jp.pay();
  s.jpWin += jw / bet;
  const ratio = (r.totalWin + jw) / bet;
  s.sum += ratio; s.sumSq += ratio * ratio;
  s.line += r.baseLineWin / bet; s.scat += r.scatterWin / bet;
  if (r.bonus) s.bonus += r.bonus.totalWin / bet;
  if (r.baseLineWin > 0) s.hits++;
  if (r.bonus) { s.trig++; s.bspins += r.bonus.played; }
  if (ratio > s.max) s.max = ratio;
  if (r.capped) s.capped++;
  const tk = jw ? 'jackpot-box' : r.tier;
  s.tiers[tk] = (s.tiers[tk] || 0) + 1;
  if (spins >= 1e7 && i % (spins / 10) === 0 && i) console.error(`${(i / spins * 100).toFixed(0)}%`);
}
const n = spins, rtp = s.sum / n;
const sd = Math.sqrt(Math.max(0, s.sumSq / n - rtp * rtp));
const se = sd / Math.sqrt(n);
const acc = c.acceptance;
const pass = acc ? rtp >= acc.minRtp && rtp <= acc.maxRtp : null;
const fmtN = (x) => Math.round(x).toLocaleString('en-US');
const pct = (x) => (x * 100).toFixed(2) + '%';
const R = {
  profile: profileId ?? 'base', targetRtp: prof ? pct(prof.rtp) : 'n/a', rounds: n, rng: rng.kind, seconds: ((Date.now() - t0) / 1000).toFixed(1),
  rtp: pct(rtp), ci95: `${pct(rtp - 1.96 * se)} .. ${pct(rtp + 1.96 * se)}`,
  baseLines: pct(s.line / n), baseScatter: pct(s.scat / n), bonus: pct(s.bonus / n),
  hitFrequency: pct(s.hits / n), bonusTrigger: `${pct(s.trig / n)} (1 in ${s.trig ? Math.round(n / s.trig) : '-'})`,
  avgBonusSpins: s.trig ? (s.bspins / s.trig).toFixed(2) : '-', volatilitySD: sd.toFixed(2),
  jackpotPaid: pct(s.jpWin / n), jackpotHits: jp.snapshot().hits, avgJackpot: jp.snapshot().hits ? fmtN(jp.snapshot().paid / jp.snapshot().hits) : '-',
  contributions: pct(jp.snapshot().contributed / 100 / (n * bet)), seedCost: pct(jp.snapshot().seedFunded * 1 / (n * bet)), overflow: pct(jp.snapshot().overflow / 100 / (n * bet)),
  playersReturnExJackpot: pct((s.sum - s.jpWin) / n), maxWinX: s.max, cappedRounds: s.capped, accept: pass === null ? 'n/a' : pass ? 'PASS' : 'FAIL',
};
console.table(R);
console.log('tiers:', s.tiers);

// Very light report: static HTML + CSS only, no scripts, no images.
const rows = Object.entries(R).map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
const comp = [['خطوط اللعب الأساسي', s.line / n], ['مصابيح اللعب الأساسي', s.scat / n], ['الجولات المجانية', s.bonus / n]];
const bar = (label, v, max) => `<div class=r><span>${label}</span><div class=b><i style="width:${Math.min(100, v / max * 100).toFixed(1)}%"></i></div><b>${pct(v)}</b></div>`;
const tierTotal = Object.values(s.tiers).reduce((a, b) => a + b, 0);
const tiers = Object.entries(s.tiers).map(([k, v]) => bar(k, v / tierTotal, 1)).join('');
writeFileSync(out, `<!doctype html><html lang=ar dir=rtl><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>تقرير المحاكاة</title><style>body{font:15px/1.6 system-ui,Tahoma,sans-serif;max-width:640px;margin:16px auto;padding:0 12px;background:#14102b;color:#eee}
h1{font-size:20px;color:#f5c542}table{width:100%;border-collapse:collapse;direction:ltr}td{border-bottom:1px solid #fff2;padding:4px 6px}
.r{display:flex;align-items:center;gap:8px;margin:4px 0}.r span{width:150px}.b{flex:1;background:#fff2;height:10px;border-radius:5px}.b i{display:block;height:100%;background:#f5c542;border-radius:5px}
.p{display:inline-block;padding:2px 10px;border-radius:10px;background:${pass ? '#1f8a4c' : '#c0262d'}}</style>
<h1>علاء الدين — تقرير المحاكاة <span class=p>${R.accept}</span></h1><table>${rows}</table>
<h1>مصدر العائد</h1>${comp.map(([l, v]) => bar(l, v, rtp)).join('')}<h1>توزيع مستويات الفوز</h1>${tiers}`);
console.log('report:', out);
