// Builds RTP profiles: scales every pay entry by k, rounds to integers, and MEASURES the resulting total RTP (incl. jackpot).
// Usage: node sim/calibrate.js --spins 30000000 --ks 0.97,1,1.03 --out /tmp/cal.json
import { readFileSync, writeFileSync } from 'node:fs';
import { compile, playRound, seededRng, createJackpot } from '../core/index.js';

const a = Object.fromEntries(process.argv.slice(2).reduce((r, x, i, arr) => { if (x.startsWith('--')) r.push([x.slice(2), arr[i + 1]]); return r; }, []));
const spins = Number(a.spins ?? 30000000), ks = (a.ks ?? '1').split(',').map(Number);
const cfgPath = new URL('../games/aladdin/config.json', import.meta.url).pathname;
const base = JSON.parse(readFileSync(cfgPath, 'utf8'));
const scale = (arr, k) => arr.map((x) => Math.max(1, Math.round(x * k)));
const out = [];
for (const k of ks) {
  const pay = Object.fromEntries(Object.entries(base.pay).map(([s, v]) => [s, scale(v, k)]));
  const scatterPay = scale(base.scatterPay, k);
  const c = compile({ ...base, pay, scatterPay });
  const rng = seededRng(7), jp = createJackpot(c.jackpot), bet = 100;
  let sum = 0, sq = 0;
  for (let i = 0; i < spins; i++) {
    const r = playRound(c, bet, rng, { detail: false });
    jp.feed(bet);
    const x = (r.totalWin + (r.jackpotHit ? jp.pay() : 0)) / bet;
    sum += x; sq += x * x;
  }
  const rtp = sum / spins, se = Math.sqrt(sq / spins - rtp * rtp) / Math.sqrt(spins);
  console.log(`k=${k} rtp=${(rtp * 100).toFixed(2)}% ±${(1.96 * se * 100).toFixed(2)} pay A=${pay.A} q=${pay.q} scat=${scatterPay}`);
  out.push({ k, rtp, ci: 1.96 * se, pay, scatterPay });
}
if (a.out) writeFileSync(a.out, JSON.stringify(out));
