// Platform server (trial): real engine + casino ledger (core/casino.js) + admin API + virtual players.
// Binds to localhost only. Pages: /  game,  /admin  control panel,  /bots  virtual players.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createCasino, secureRng } from '../core/index.js';
import { startRun, defaultWorkers, LIMITS as SIM_LIMITS } from '../sim/runner.js';
import { renderReport } from '../sim/report.js';

const raw = JSON.parse(readFileSync(new URL('../games/aladdin/config.json', import.meta.url), 'utf8'));
if (process.env.JP_ONEIN) raw.jackpot.oneIn = Number(process.env.JP_ONEIN);          // testing only
const PORT = Number(process.env.PORT || 3000);
const casino = createCasino({ config: raw, rng: secureRng() });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = (n) => readFileSync(new URL('./' + n, import.meta.url));

/* ---------- http helpers ---------- */
const send = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
};
const readBody = (req) => new Promise((ok, no) => {
  let d = '';
  req.on('data', (x) => { d += x; if (d.length > 1e5) { no(new Error('too large')); req.destroy(); } });
  req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { no(e); } });
});
const STATUS = { GAME_PAUSED: 503, UNKNOWN_PLAYER: 404, BOX_DEFICIT: 409, SIM_RUNNING: 409 };
// Request guard. The server has no login, so it must only answer this machine's own pages:
// - Host must be localhost / 127.0.0.1 (blocks DNS-rebinding sites that resolve to 127.0.0.1);
// - POST must be application/json (a cross-site page cannot send that without a CORS preflight, which is never granted)
//   and, if the browser sends an Origin, it must be this server (blocks cross-site form/fetch requests).
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
function allowed(req) {
  const host = String(req.headers.host || '').replace(/:\d+$/, '');
  if (!LOCAL_HOSTS.has(host)) return false;
  if (req.method !== 'POST') return true;
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try { const o = new URL(origin); return LOCAL_HOSTS.has(o.hostname.includes(':') ? `[${o.hostname}]` : o.hostname) && Number(o.port || 80) === PORT; } catch { return false; }
}
const fail = (res, e) => send(res, STATUS[e.code] || 400, { error: e.code || 'BAD_REQUEST', ...Object.fromEntries(['balance', 'key', 'available'].filter((k) => e[k] !== undefined).map((k) => [k, e[k]])) });

/* ---------- human player (idempotent spins) ---------- */
const done = new Map();
let rounds = 0;

/* ---------- virtual players (natural mode) ---------- */
const bots = { running: false, speed: 1, offline: true, seq: 0 };
const gap = (p) => (900 + Math.random() * 2600) * p.pace;
function chooseBet(p) {                       // the largest enabled bet up to the player's favourite that the balance covers
  let best = 0;
  for (const b of casino.config().bets) if (b <= p.fav && b <= p.balance && b > best) best = b;
  if (!best) for (const b of casino.config().bets) if (b <= p.balance && (!best || b < best)) best = b;
  return best;
}
setInterval(() => {
  if (!bots.running || stress.status === 'running') return;
  const now = Date.now();
  for (const p of casino.players()) {
    if (!p.bot || p.broke || now < p.offlineUntil) continue;
    if (p.next < now - 2000) p.next = now;
    for (let k = 0; k < 50 && p.next <= now && !p.broke; k++) {
      const bet = chooseBet(p);
      if (!bet) { p.broke = true; break; }
      try { casino.spin(p.id, bet); } catch { break; }
      p.next += gap(p) / bots.speed;
      if (bots.offline && Math.random() < 0.02) { p.offlineUntil = now + (15000 + Math.random() * 45000) / bots.speed; break; }
    }
  }
}, 100);
setInterval(() => casino.sample(), 1000);

/* ---------- final stress test: every virtual player plays all its spins, through the real HTTP path ---------- */
const stress = { status: 'idle', target: 0, done: 0, errors: 0, samples: [], t0: 0, t1: 0, stop: false, report: null, spinsPerPlayer: 0, players: 0 };
const pct = (a, q) => a.length ? a[Math.min(a.length - 1, Math.floor(a.length * q))] : 0;
async function runStress({ spins, concurrency }) {
  const list = casino.players().filter((p) => p.bot && !p.broke);
  Object.assign(stress, { status: 'running', target: list.length * spins, done: 0, errors: 0, samples: [], t0: Date.now(), t1: 0, stop: false, report: null, spinsPerPlayer: spins, players: list.length });
  bots.running = false;
  const before = casino.summary(), lat = [], S = { n: 0, sum: 0, sq: 0, jpHits: 0 }, left = new Map(list.map((p) => [p.id, spins]));
  const queue = list.map((p) => p.id); let inflight = 0;
  async function worker() {
    while (!stress.stop) {
      const id = queue.shift();
      if (!id) { if (!inflight) return; await sleep(1); continue; }
      inflight++;
      try {
        const p = casino.player(id), bet = chooseBet(p);
        if (!bet) continue;
        const t = performance.now();
        const r = await fetch(`http://127.0.0.1:${PORT}/api/test/spin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ playerId: id, bet }) });
        const j = await r.json();
        if (lat.length < 2_000_000) lat.push(performance.now() - t);
        if (!r.ok) { stress.errors++; if (stress.samples.length < 5) stress.samples.push(j.error); continue; }
        stress.done++;
        const x = (j.totalWin + j.jackpotWin) / bet; S.n++; S.sum += x; S.sq += x * x; if (j.jackpotWin) S.jpHits++;
        const l = left.get(id) - 1; left.set(id, l);
        if (l > 0 && j.balance >= casino.minBet) queue.push(id);
      } catch (e) { stress.errors++; if (stress.samples.length < 5) stress.samples.push(String(e.message)); }
      finally { inflight--; }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  stress.t1 = Date.now();
  const after = casino.summary(), secs = Math.max(0.001, (stress.t1 - stress.t0) / 1000);
  lat.sort((a, b) => a - b);
  const mean = S.n ? S.sum / S.n : 0, se = S.n ? Math.sqrt(Math.max(0, S.sq / S.n - mean * mean) / S.n) : 0;
  const target = after.profile.activeRtp, z = target != null && se ? Math.abs(mean - target) / se : 0;
  const checks = [
    { name: 'لا أخطاء في الطلبات', ok: stress.errors === 0, detail: stress.errors ? `${stress.errors} خطأ: ${stress.samples.join(', ')}` : '0' },
    { name: 'مطابقة الدفاتر (الأرصدة + الصندوق + الجاكبوت = المُصدَر)', ok: after.reconciled, detail: after.reconciled ? 'سليمة' : 'خلل' },
    { name: 'مجموع حسابات اللاعبين = إجماليات النظام', ok: after.consistent, detail: after.consistent ? 'متطابق' : 'اختلاف' },
    { name: 'اللوحة سجلت كل اللفات', ok: after.totals.all.spins - before.totals.all.spins === stress.done, detail: `${after.totals.all.spins - before.totals.all.spins} من ${stress.done}` },
    { name: 'الصندوق لم ينزل تحت الصفر', ok: after.box.cash >= 0, detail: String(after.box.cash) },
    { name: 'زمن الرد: المئين 99 أقل من 250 م.ث', ok: pct(lat, 0.99) < 250, detail: pct(lat, 0.99).toFixed(1) + ' م.ث' },
    { name: 'العائد المرصود متوافق مع نسبة الربح المضبوطة (حتى 4 انحرافات)', ok: S.n < 20000 ? true : z <= 4, detail: S.n < 20000 ? 'عينة صغيرة (<20 ألف لفة)' : `انحراف ${z.toFixed(1)}σ` },
  ];
  stress.report = {
    verdict: checks.every((c) => c.ok) ? 'PASS' : 'FAIL', checks, spins: stress.done, players: list.length, seconds: secs, throughput: stress.done / secs,
    latency: { p50: pct(lat, 0.5), p95: pct(lat, 0.95), p99: pct(lat, 0.99), max: lat.length ? lat[lat.length - 1] : 0 },
    rtp: mean, rtpCi: 1.96 * se, targetRtp: target, jackpotHits: S.jpHits,
    box: { before: before.box.total, after: after.box.total }, brokeAfter: after.players.broke.count, limitedPayouts: after.limited.count - before.limited.count,
  };
  stress.status = stress.stop ? 'stopped' : 'done';
}

/* ---------- simulator (admin panel): runs in worker threads so the game keeps answering ---------- */
const sim = { status: 'idle', queue: [], current: null, done: 0, total: 0, reports: [], error: null, t0: 0, t1: 0, params: null, run: null, finishedAt: null };
async function runSim(params) {
  const raw2 = { ...raw, activeProfile: casino.summary().profile.active };     // simulate what the server plays now
  Object.assign(sim, { status: 'running', queue: [...params.profiles], current: null, done: 0, total: params.spins * params.profiles.length, reports: [], error: null, t0: Date.now(), t1: 0, params });
  try {
    for (const id of params.profiles) {
      sim.current = id;
      const base = sim.reports.length * params.spins;
      sim.run = startRun({ raw: raw2, profile: id, spins: params.spins, bet: params.bet, seed: params.seed, secure: params.secure, workers: defaultWorkers(), sessions: params.sessions },
        (d) => { sim.done = base + d; });
      sim.reports.push(await sim.run.promise);
      sim.done = base + params.spins;
    }
    sim.status = 'done';
  } catch (e) { sim.status = e.code === 'STOPPED' ? 'stopped' : 'error'; sim.error = e.code === 'STOPPED' ? null : String(e.message); }
  sim.run = null; sim.current = null; sim.t1 = Date.now(); sim.finishedAt = new Date();
}
function parseSim(b) {
  const profiles = (casino.summary().profile.list || []).map((x) => x.id);
  const want = b.profile === 'all' ? profiles : [b.profile === 'active' || !b.profile ? casino.summary().profile.active : b.profile];
  if (!want.every((id) => profiles.includes(id))) return null;
  if (!Number.isInteger(b.spins) || b.spins < 100000 || b.spins > 50_000_000) return null;
  if (!casino.allBets().includes(b.bet)) return null;
  let sessions = null;
  if (b.sessions) {
    const { count, length, bankroll } = b.sessions;
    if (![count, length, bankroll].every(Number.isInteger) || count < 100 || count > SIM_LIMITS.maxSessions || length < 10 || length > 2000 || bankroll < 5 || bankroll > 10000) return null;
    sessions = { count, length, bankroll };
  }
  const seed = b.secure ? 1 : Number.isInteger(b.seed) && b.seed >= 0 ? b.seed : 1;
  return { profiles: want, spins: b.spins, bet: b.bet, sessions, secure: !!b.secure, seed };
}

/* ---------- routes ---------- */
http.createServer(async (req, res) => {
  try {
    if (!allowed(req)) return send(res, 403, { error: 'FORBIDDEN' });
    const path = new URL(req.url, 'http://localhost').pathname, M = req.method;
    const html = (f) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(page(f)); };
    if (M === 'GET' && path === '/') return html('index.html');
    if (M === 'GET' && path === '/admin') return html('admin.html');
    if (M === 'GET' && path === '/bots') return html('bots.html');

    /* player API */
    if (M === 'GET' && path === '/api/init') { casino.heartbeat('you'); return send(res, 200, { ...casino.config(), name: raw.name, balance: casino.player('you').balance, symbols: raw.symbols, pay: casino.config().pay, rtpTarget: casino.config().activeRtp, paused: casino.isPaused() }); }
    if (M === 'GET' && path === '/api/jackpot') { casino.heartbeat('you'); return send(res, 200, { amount: casino.config().jackpot.amount, paused: casino.isPaused() }); }
    if (M === 'POST' && path === '/api/spin') {
      const { bet, requestId } = await readBody(req);
      if (typeof requestId !== 'string' || requestId.length < 8 || requestId.length > 64) return send(res, 400, { error: 'BAD_REQUEST_ID' });
      if (done.has(requestId)) return send(res, 200, { ...done.get(requestId), replayed: true });
      let r; try { r = casino.spin('you', bet); } catch (e) { return fail(res, e); }
      const out = { roundId: ++rounds, ...r, replayed: false };
      done.set(requestId, out); if (done.size > 500) done.delete(done.keys().next().value);
      return send(res, 200, out);
    }
    if (M === 'POST' && path === '/api/ack') { await readBody(req); return send(res, 200, { ok: true }); }
    if (M === 'POST' && path === '/api/reset') {                       // refill the human wallet to its entry amount
      const me = casino.player('you'), start = casino.settings().playerStart;
      if (me.balance < start) casino.topUp('you', start - me.balance);
      return send(res, 200, { balance: me.balance });
    }

    /* admin API */
    if (M === 'GET' && path === '/api/admin/summary') return send(res, 200, casino.summary());
    if (M === 'POST' && path === '/api/admin/profile') {
      const b = await readBody(req);
      try { return send(res, 200, casino.setProfile(b.id, { reason: b.reason, confirm: b.confirm })); } catch (e) { return fail(res, e); }
    }
    if (M === 'POST' && path === '/api/admin/pause') {
      const b = await readBody(req);
      try { casino.setPaused(b.paused === true, String(b.reason || '').slice(0, 200)); } catch (e) { return fail(res, e); }
      return send(res, 200, { paused: casino.isPaused() });
    }
    if (M === 'GET' && path === '/api/admin/settings') return send(res, 200, { settings: casino.settings(), allBets: casino.allBets(), legalRtp: casino.platform.legalRtp, currency: casino.platform.currency, game: { ...casino.config(), name: raw.name } });
    if (M === 'POST' && path === '/api/admin/settings') {
      const b = await readBody(req);
      try { return send(res, 200, { settings: casino.updateSettings(b.patch, { reason: typeof b.reason === 'string' ? b.reason.slice(0, 200) : b.reason }) }); } catch (e) { return fail(res, e); }
    }
    if (M === 'POST' && path === '/api/admin/fund') {
      const b = await readBody(req);
      try { return send(res, 200, casino.fundBox(b.amount, { direction: b.direction, reason: typeof b.reason === 'string' ? b.reason.slice(0, 200) : b.reason })); } catch (e) { return fail(res, e); }
    }
    if (M === 'GET' && path === '/api/admin/sim') {
      const secs = ((sim.t1 || Date.now()) - sim.t0) / 1000;
      return send(res, 200, { status: sim.status, current: sim.current, done: sim.done, total: sim.total, seconds: sim.t0 ? secs : 0, error: sim.error, params: sim.params,
        reports: sim.reports, workers: defaultWorkers(), limits: { minSpins: 100000, maxSpins: 50_000_000 } });
    }
    if (M === 'POST' && path === '/api/admin/sim/start') {
      if (sim.status === 'running') return send(res, 409, { error: 'SIM_RUNNING' });
      const params = parseSim(await readBody(req));
      if (!params) return send(res, 400, { error: 'BAD_PARAMS' });
      runSim(params);
      return send(res, 200, { started: true });
    }
    if (M === 'POST' && path === '/api/admin/sim/stop') { await readBody(req); if (sim.run) sim.run.stop(); return send(res, 200, { ok: true }); }
    if (M === 'GET' && path === '/admin/sim/report') {
      const body = sim.reports.length ? renderReport(sim.reports, { when: sim.finishedAt || new Date() })
        : '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><body style="background:#14102b;color:#e8e6f5;font:14px system-ui;padding:20px">لا يوجد تقرير بعد. شغّل المحاكي.</body></html>';
      const dl = new URL(req.url, 'http://localhost').searchParams.has('download');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...(dl ? { 'content-disposition': 'attachment; filename="sim-report.html"' } : {}) });
      return res.end(body);
    }
    if (M === 'POST' && path === '/api/admin/reset') { bots.running = false; stress.status = 'idle'; stress.report = null; done.clear(); casino.reset(); return send(res, 200, { ok: true }); }

    /* virtual players API */
    if (M === 'GET' && path === '/api/bots/state') {
      const list = casino.players().filter((p) => p.bot), s = casino.summary(), t = Date.now(), win = casino.settings().connectedWindowSec * 1000;
      return send(res, 200, {
        count: list.length, connected: list.filter((p) => t - p.lastSeen < win).length, broke: list.filter((p) => p.broke).length, money: list.reduce((a, p) => a + p.balance, 0),
        running: bots.running, speed: bots.speed, offline: bots.offline, totals: s.totals.bots, boxTotal: s.box.total, boxCash: s.box.cash, reconciled: s.reconciled, paused: s.paused,
        stress: { status: stress.status, target: stress.target, done: stress.done, errors: stress.errors, seconds: ((stress.t1 || t) - stress.t0) / 1000, players: stress.players, spinsPerPlayer: stress.spinsPerPlayer, report: stress.report },
      });
    }
    if (M === 'POST' && path === '/api/bots/create') {
      const b = await readBody(req), n = b.count, lo = b.minBalance, hi = b.maxBalance;
      const have = casino.players().filter((p) => p.bot).length;
      if (![n, lo, hi].every(Number.isInteger) || n < 1 || n > 500 || have + n > 1000 || lo < 10 || hi < lo || hi > 10_000_000) return send(res, 400, { error: 'BAD_PARAMS' });
      for (let i = 0; i < n; i++) { const id = 'B' + String(++bots.seq).padStart(4, '0'); casino.addPlayer({ id, name: 'لاعب افتراضي ' + id.slice(1), bot: true, balance: lo + Math.floor(Math.random() * (hi - lo + 1)) }); }
      return send(res, 200, { created: n });
    }
    if (M === 'POST' && path === '/api/bots/clear') { if (stress.status === 'running') return send(res, 409, { error: 'STRESS_RUNNING' }); bots.running = false; casino.clearBots(); return send(res, 200, { ok: true }); }
    if (M === 'POST' && path === '/api/bots/run') {
      const b = await readBody(req);
      if (typeof b.running === 'boolean') { bots.running = b.running; if (b.running) for (const p of casino.players()) if (p.bot) p.next = Date.now() + Math.random() * 2000; }
      if (Number.isFinite(b.speed) && b.speed >= 1 && b.speed <= 100) bots.speed = b.speed;
      if (typeof b.offline === 'boolean') bots.offline = b.offline;
      return send(res, 200, bots);
    }
    if (M === 'POST' && path === '/api/bots/refill') {
      const b = await readBody(req); if (!Number.isInteger(b.amount) || b.amount < 10 || b.amount > 10_000_000) return send(res, 400, { error: 'BAD_PARAMS' });
      let n = 0; for (const p of casino.players()) if (p.bot && p.broke) { casino.topUp(p.id, b.amount); n++; }
      return send(res, 200, { refilled: n });
    }
    if (M === 'POST' && path === '/api/bots/stress/start') {
      const b = await readBody(req);
      if (stress.status === 'running') return send(res, 409, { error: 'STRESS_RUNNING' });
      if (!Number.isInteger(b.spins) || b.spins < 1 || b.spins > 100000 || !Number.isInteger(b.concurrency) || b.concurrency < 1 || b.concurrency > 128) return send(res, 400, { error: 'BAD_PARAMS' });
      if (!casino.players().some((p) => p.bot && !p.broke)) return send(res, 400, { error: 'NO_BOTS' });
      runStress(b).catch((e) => { stress.status = 'done'; stress.report = { verdict: 'FAIL', checks: [{ name: 'تنفيذ الاختبار', ok: false, detail: String(e.message) }] }; });
      return send(res, 200, { started: true });
    }
    if (M === 'POST' && path === '/api/bots/stress/stop') { stress.stop = true; return send(res, 200, { ok: true }); }
    if (M === 'POST' && path === '/api/test/spin') {                    // used by the stress test only; virtual players only
      const { playerId, bet } = await readBody(req), p = casino.player(playerId);
      if (!p || !p.bot) return send(res, 400, { error: 'UNKNOWN_PLAYER' });
      let r; try { r = casino.spin(playerId, bet); } catch (e) { return fail(res, e); }
      return send(res, 200, { totalWin: r.totalWin, jackpotWin: r.jackpotWin, balance: r.balance });
    }
    send(res, 404, { error: 'NOT_FOUND' });
  } catch { send(res, 400, { error: 'BAD_REQUEST' }); }
}).listen(PORT, '127.0.0.1', () => console.log(`Game: http://localhost:${PORT}   Panel: /admin   Virtual players: /bots`));
