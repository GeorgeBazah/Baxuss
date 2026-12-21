// Simulator CLI. Runs the SAME engine as the server, in parallel on all CPU cores.
//
//   node sim/run.js                               active profile, 10M rounds, bet 100
//   node sim/run.js --profile all --spins 20000000  every RTP profile + comparison table
//   node sim/run.js --profile r924 --bet 500 --sessions 20000 --length 300 --bankroll 100
//
// Options:
//   --spins N        rounds per profile (default 10,000,000; 5M+ for a verdict, 100M for certification)
//   --profile ID     an rtpProfiles id, 'active' (default), 'base' (the pay table at the top of the config) or 'all'
//   --bet N          bet per round (default 100; the jackpot odds depend on it)
//   --seed N         seed for a reproducible run (default 1)          --secure   use the production RNG instead
//   --workers N      threads (default: all CPU cores)
//   --sessions N     also simulate N player sessions (default 10,000; 0 = off)
//   --length N       rounds per session (default 200)        --bankroll N   starting balance in bets (default 100)
//   --config PATH    game config (default games/aladdin/config.json)
//   --out PATH       HTML report (default sim/report.html)   --json PATH    also write the raw results as JSON
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { startRun } from './runner.js';
import { renderReport } from './report.js';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const v = process.argv[i + 1];
  args[a.slice(2)] = v === undefined || v.startsWith('--') ? true : (i++, v);
}
const int = (k, d) => { const v = args[k] === undefined ? d : Number(args[k]); if (!Number.isInteger(v) || v < 0) { console.error(`--${k} must be a whole number`); process.exit(2); } return v; };

const cfgPath = args.config ?? new URL('../games/aladdin/config.json', import.meta.url).pathname;
const raw = JSON.parse(readFileSync(cfgPath, 'utf8'));
const spins = int('spins', 10_000_000), bet = int('bet', 100), seed = int('seed', 1), workers = int('workers', availableParallelism());
const nSes = int('sessions', 10000);
const sessions = nSes ? { count: nSes, length: int('length', 200), bankroll: int('bankroll', 100) } : null;
const want = args.profile ?? 'active';
const ids = want === 'all' ? (raw.rtpProfiles || []).map((p) => p.id) : [want === 'active' ? raw.activeProfile || 'base' : want];
if (!ids.length) { console.error('no rtpProfiles in config'); process.exit(2); }

const pct = (x) => (x * 100).toFixed(2) + '%';
const results = [];
for (const id of ids) {
  let last = 0;
  const run = startRun({ raw, profile: id, spins, bet, seed, secure: !!args.secure, workers, sessions }, (done, total) => {
    const p = Math.floor((done / total) * 20);
    if (p !== last && process.stderr.isTTY) { last = p; process.stderr.write(`\r${id}: ${'█'.repeat(p)}${'░'.repeat(20 - p)} ${Math.round((done / total) * 100)}%`); }
  });
  const r = await run.promise;
  if (process.stderr.isTTY) process.stderr.write('\r' + ' '.repeat(40) + '\r');
  results.push(r);
  console.log(`${id.padEnd(6)} RTP ${pct(r.rtp)} ±${pct(r.ci95)}  target ${r.target == null ? '-' : pct(r.target)}  ${r.z == null ? '' : r.z.toFixed(1) + 'σ'}  ${r.verdict}`
    + `  | hit ${pct(r.hitRate)}  bonus 1/${r.bonus.oneIn ? Math.round(r.bonus.oneIn) : '-'}  sd ${r.sd.toFixed(2)}  max ${Math.round(r.maxWin)}x`
    + `  | ${Math.round(r.spins / r.seconds).toLocaleString('en-US')} spins/s on ${r.workers} threads`);
  if (r.sessions) console.log(`       sessions: ${pct(r.sessions.bustRate)} bust, ${pct(r.sessions.profitRate)} in profit, median end ${r.sessions.end.median.toFixed(1)} bets (start ${r.sessions.bankroll})`);
}

const out = args.out ?? new URL('./report.html', import.meta.url).pathname;
writeFileSync(out, renderReport(results));
console.log('report:', out);
if (args.json) { writeFileSync(args.json, JSON.stringify(results, null, 1)); console.log('json:', args.json); }
// Exit code for CI: 1 if any profile FAILs.
process.exitCode = results.some((r) => r.verdict === 'FAIL') ? 1 : 0;
