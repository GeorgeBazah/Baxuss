// Casino ledger: players' wallets, the casino box, the jackpot pool, RTP profiles and the admin summary.
// No I/O: the rng and the clock are injected, so everything here is unit-testable.
//
// Money flow (all integers; box and pool are kept in centi = 1/100 unit):
//   bet:   wallet -> box.cash         win: box.cash -> wallet (always in full; if the box goes negative the game pauses itself)
//   feed:  box.cash -> jackpot pool   jackpot hit: pool -> wallet, reseed: box.cash -> pool
// Invariant: sum(wallets) + box.cash + pool == issued + capital           (checked by reconcile())
// capital = boxStart + operator deposits - operator withdrawals (fundBox).
import { compile, playRound } from './engine.js';
import { createJackpot } from './jackpot.js';

const err = (code, extra) => Object.assign(new Error(code), { code, ...extra });
const newTotals = () => ({ spins: 0, bets: 0, wins: 0, jp: 0, jpHits: 0, hits: 0, trig: 0, line: 0, scat: 0, bonus: 0, bonusSpins: 0, maxX: 0, capped: 0, tiers: {} });

export function createCasino({ config, rng, now = Date.now }) {
  const P = { currency: '$', boxStart: 50000, playerStart: 10000, legalRtp: { min: 0.85, max: 0.95 }, connectedWindowSec: 30, lowBoxRatio: 0.2, ...config.platform };
  const profiles = config.rtpProfiles || [];
  const build = (id) => { const p = profiles.find((x) => x.id === id); return compile(p ? { ...config, pay: p.pay, scatterPay: p.scatterPay } : config); };
  let active = config.activeProfile || null, c = build(active);
  // Operator settings (admin panel). None changes the game math: every bet has the same RTP, the rest are platform thresholds.
  // The legal RTP range is deliberately NOT editable here: it belongs to the licence and lives in the config file.
  const SETTINGS = {
    bets: (v) => Array.isArray(v) && v.length > 0 && new Set(v).size === v.length && v.every((b) => c.bets.includes(b)),
    playerStart: (v) => Number.isInteger(v) && v >= 10 && v <= 10_000_000,
    lowBoxRatio: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 0.9,
    connectedWindowSec: (v) => Number.isInteger(v) && v >= 5 && v <= 600,
  };
  const settings = { bets: [...c.bets], playerStart: P.playerStart, lowBoxRatio: P.lowBoxRatio, connectedWindowSec: P.connectedWindowSec };
  const minBet = () => Math.min(...settings.bets);

  const audit = [];
  let players, retired, G, byProfile, lim, box, jp, issued, series, paused, capital;
  function init() {
    players = new Map(); retired = { spins: 0, bet: 0, win: 0 };
    G = { all: newTotals(), bots: newTotals(), human: newTotals() }; byProfile = {};
    lim = { count: 0, shortfall: 0 }; issued = 0; series = []; paused = false; capital = P.boxStart;
    jp = createJackpot(c.jackpot);
    box = { cash: (P.boxStart - jp.snapshot().seedFunded) * 100 };     // the initial jackpot seed is funded from the box
    addPlayer({ id: 'you', name: 'أنت', bot: false, balance: settings.playerStart });
  }
  function addPlayer({ id, name, bot, balance }) {
    if (players.has(id)) throw err('PLAYER_EXISTS');
    const p = { id, name, bot: !!bot, balance, spins: 0, bet: 0, win: 0, maxX: 0, lastSeen: now(), offlineUntil: 0, next: 0,
      fav: [10, 10, 20, 20, 20, 50, 50, 50, 100, 100, 200, 500][Math.random() * 12 | 0], pace: 0.6 + Math.random() * 0.8, broke: false };
    issued += balance; players.set(id, p); return p;
  }
  const poolC = () => jp.snapshot().pool;
  const sumWallets = () => { let s = 0; for (const p of players.values()) s += p.balance; return s; };

  function acc(T, bet, r, pay, jw) {
    T.spins++; T.bets += bet; T.wins += pay + jw; T.jp += jw; if (jw) T.jpHits++;
    if (r.baseLineWin > 0) T.hits++;
    if (r.bonus) { T.trig++; T.bonusSpins += r.bonus.played; }
    T.line += r.baseLineWin; T.scat += r.scatterWin; T.bonus += r.bonus ? r.bonus.totalWin : 0;
    if (pay / bet > T.maxX) T.maxX = pay / bet;
    if (r.capped) T.capped++;
    T.tiers[r.tier] = (T.tiers[r.tier] || 0) + 1;
  }

  function spin(id, bet) {
    const p = players.get(id);
    if (!p) throw err('UNKNOWN_PLAYER');
    if (paused) throw err('GAME_PAUSED');
    if (!settings.bets.includes(bet)) throw err('BET_NOT_ALLOWED');
    if (p.balance < bet) throw err('INSUFFICIENT_FUNDS', { balance: p.balance });
    p.balance -= bet; box.cash += bet * 100; p.lastSeen = now();
    const r = playRound(c, bet, rng, { detail: !p.bot });
    // the bet feeds the jackpot pool (money moves box -> pool; overflow above the cap stays in the box)
    const ovBefore = jp.snapshot().overflow;
    const add = jp.feed(bet), ov = jp.snapshot().overflow - ovBefore;
    box.cash -= add - ov;
    // ordinary win: always paid in full. A win the box cannot cover is recorded and the game pauses itself
    // (the operator must top up or reset); the player is never short-paid.
    const pay = r.totalWin, avail = Math.floor(box.cash / 100);
    if (pay > avail) {
      lim.count++; lim.shortfall += pay - Math.max(0, avail);
      if (!paused) { paused = true; audit.unshift({ t: now(), who: 'system', type: 'auto-pause', reason: 'box deficit' }); }
    }
    p.balance += pay; box.cash -= pay * 100;
    // jackpot: the pool is paid whole; the reseed is funded by the box (as much as it can, never below zero)
    let jw = 0;
    if (r.jackpotHit) { const reseed = Math.max(0, Math.min(c.jackpot.seed, Math.floor(box.cash / 100))); jw = jp.pay(reseed); box.cash -= reseed * 100; p.balance += jw; }
    r.jackpotWin = jw;
    p.spins++; p.bet += bet; p.win += pay + jw; if (pay / bet > p.maxX) p.maxX = pay / bet;
    p.broke = p.balance < minBet();
    acc(G.all, bet, r, pay, jw); acc(p.bot ? G.bots : G.human, bet, r, pay, jw);
    const bp = (byProfile[active] ||= { spins: 0, bets: 0, wins: 0 }); bp.spins++; bp.bets += bet; bp.wins += pay + jw;
    return { ...r, balance: p.balance, jackpotAmount: jp.amount(), profile: active };
  }

  const heartbeat = (id) => { const p = players.get(id); if (p) p.lastSeen = now(); };
  function topUp(id, amount) { const p = players.get(id); if (!p || !Number.isInteger(amount) || amount <= 0) throw err('BAD_REQUEST'); p.balance += amount; issued += amount; p.broke = p.balance < minBet(); }
  function clearBots() {
    for (const p of [...players.values()]) if (p.bot) { issued -= p.balance; retired.spins += p.spins; retired.bet += p.bet; retired.win += p.win; players.delete(p.id); }
  }
  function setProfile(id, { reason, confirm, who = 'admin' } = {}) {
    const p = profiles.find((x) => x.id === id);
    if (!p) throw err('PROFILE_UNKNOWN');
    if (p.rtp < P.legalRtp.min || p.rtp > P.legalRtp.max) throw err('OUT_OF_LEGAL_RANGE');
    if (typeof reason !== 'string' || reason.trim().length < 3) throw err('REASON_REQUIRED');
    if (confirm !== true) throw err('CONFIRM_REQUIRED');
    if (id === active) throw err('ALREADY_ACTIVE');
    const from = active; c = build(id); active = id;
    audit.unshift({ t: now(), who, type: 'rtp-profile', from, to: id, fromRtp: profiles.find((x) => x.id === from)?.rtp, toRtp: p.rtp, reason: reason.trim() });
    return { active };
  }
  function setPaused(v, reason = '') {
    if (!v && box.cash < 0) throw err('BOX_DEFICIT');            // fund the box first (fundBox), then resume
    paused = !!v; audit.unshift({ t: now(), who: 'admin', type: paused ? 'pause' : 'resume', reason });
  }
  const needReason = (reason) => { if (typeof reason !== 'string' || reason.trim().length < 3) throw err('REASON_REQUIRED'); return reason.trim(); };
  // patch: any subset of the settings. All-or-nothing: one bad value rejects the whole patch.
  function updateSettings(patch, { reason, who = 'admin' } = {}) {
    if (!patch || typeof patch !== 'object') throw err('BAD_REQUEST');
    const why = needReason(reason), changes = [];
    for (const [k, v] of Object.entries(patch)) {
      if (!SETTINGS[k]) throw err('UNKNOWN_SETTING', { key: k });
      if (!SETTINGS[k](v)) throw err('BAD_VALUE', { key: k });
      const val = k === 'bets' ? [...v].sort((a, b) => a - b) : v;
      if (JSON.stringify(settings[k]) !== JSON.stringify(val)) changes.push({ key: k, from: settings[k], to: val });
    }
    if (!changes.length) throw err('NO_CHANGE');
    for (const ch of changes) settings[ch.key] = ch.to;
    for (const p of players.values()) p.broke = p.balance < minBet();
    audit.unshift({ t: now(), who, type: 'settings', changes, reason: why });
    return structuredClone(settings);
  }
  // Operator money: deposit into the box ('in') or withdraw available cash ('out'). Moves capital, so the books stay reconciled.
  function fundBox(amount, { direction, reason, who = 'admin' } = {}) {
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1_000_000_000) throw err('BAD_AMOUNT');
    if (direction !== 'in' && direction !== 'out') throw err('BAD_REQUEST');
    const why = needReason(reason);
    if (direction === 'out' && amount * 100 > box.cash) throw err('NOT_ENOUGH_CASH', { available: Math.max(0, Math.floor(box.cash / 100)) });
    const d = direction === 'in' ? amount : -amount;
    box.cash += d * 100; capital += d;
    audit.unshift({ t: now(), who, type: direction === 'in' ? 'fund-in' : 'fund-out', amount, reason: why });
    return { cash: box.cash / 100, capital };
  }
  function sample() { series.push({ t: now(), spins: G.all.spins, bets: G.all.bets, wins: G.all.wins, box: (box.cash + poolC()) / 100 }); if (series.length > 1800) series.shift(); }

  const reconcile = () => sumWallets() * 100 + box.cash + poolC() === (issued + capital) * 100;
  function consistency() {
    let b = 0, w = 0, n = 0;
    for (const p of players.values()) { b += p.bet; w += p.win; n += p.spins; }
    return b + retired.bet === G.all.bets && w + retired.win === G.all.wins && n + retired.spins === G.all.spins;
  }

  function summary() {
    const t = now(), win = settings.connectedWindowSec * 1000;
    let conn = 0, disc = 0, moneyC = 0, moneyD = 0, brokeBets = 0; const broke = [];
    for (const p of players.values()) {
      const online = t - p.lastSeen < win;
      if (online) { conn++; moneyC += p.balance; } else { disc++; moneyD += p.balance; }
      if (p.broke || p.balance < minBet()) { brokeBets += p.bet; broke.push({ name: p.name, bets: p.bet, net: p.win - p.bet, spins: p.spins }); }
    }
    broke.sort((a, b) => b.bets - a.bets);
    const A = G.all, paidAll = A.wins, snap = jp.snapshot();
    const total = (box.cash + snap.pool) / 100, ap = profiles.find((x) => x.id === active);
    const alerts = [];
    if (!reconcile()) alerts.push({ level: 'bad', text: 'الدفاتر غير متطابقة: مجموع الأرصدة + الصندوق + الجاكبوت ≠ المُصدَر' });
    if (box.cash >= 0 && box.cash / 100 < capital * settings.lowBoxRatio) alerts.push({ level: 'warn', text: 'المتاح في الصندوق منخفض (أقل من ' + Math.round(settings.lowBoxRatio * 100) + '% من رأس المال)' });
    if (box.cash < 0) alerts.push({ level: 'bad', text: `عجز في الصندوق: ${-box.cash / 100}. اللعبة أُوقفت تلقائيًا؛ موّل الصندوق من الإعدادات ثم استأنف` });
    if (lim.count) alerts.push({ level: 'warn', text: `${lim.count} أرباح تجاوزت المتاح في الصندوق ودُفعت كاملة (العجز ${lim.shortfall})` });
    if (paused) alerts.push({ level: 'bad', text: 'اللعبة متوقفة (إيقاف طارئ)' });
    return {
      currency: P.currency, paused, issued, boxStart: P.boxStart, capital, settings: structuredClone(settings),
      box: { start: P.boxStart, capital, cash: box.cash / 100, pool: snap.pool / 100, total, change: total - capital },
      flows: { bets: A.bets, paidWins: A.wins - A.jp, paidJackpot: A.jp, paidTotal: paidAll, net: A.bets - paidAll },
      players: { total: players.size, connected: conn, disconnected: disc, moneyConnected: moneyC, moneyDisconnected: moneyD, moneyTotal: moneyC + moneyD,
        broke: { count: broke.length, bets: brokeBets, list: broke.slice(0, 10) } },
      totals: structuredClone(G),
      profile: { active, legal: P.legalRtp, actual: { rtp: A.bets ? paidAll / A.bets : null, bets: A.bets },
        list: profiles.map((x) => ({ id: x.id, rtp: x.rtp, margin: 1 - x.rtp, allowed: x.rtp >= P.legalRtp.min && x.rtp <= P.legalRtp.max })),
        activeRtp: ap ? ap.rtp : null, byProfile: structuredClone(byProfile) },
      jackpot: { amount: jp.amount(), hits: snap.hits, paid: snap.paid, contributed: snap.contributed / 100, overflow: snap.overflow / 100, seedFunded: snap.seedFunded, cfg: c.jackpot },
      limited: { ...lim }, reconciled: reconcile(), consistent: consistency(), alerts, audit: audit.slice(0, 20), series: series.slice(-240),
    };
  }

  init();
  return {
    spin, addPlayer, topUp, clearBots, heartbeat, setProfile, setPaused, updateSettings, fundBox, sample, summary, reconcile, consistency,
    settings: () => structuredClone(settings), allBets: () => [...c.bets],
    reset() { init(); audit.unshift({ t: now(), who: 'admin', type: 'reset' }); },
    players: () => [...players.values()], player: (id) => players.get(id),
    config: () => ({ game: c.id, bets: [...settings.bets], lines: c.lines, pay: c.pay, scatterPay: c.scatterPay, freeSpins: c.freeSpins, maxWinMultiplier: c.maxWinMultiplier,
      tiers: c.tiers, jackpot: { ...c.jackpot, amount: jp.amount() }, activeRtp: (profiles.find((x) => x.id === active) || {}).rtp ?? null, currency: P.currency }),
    platform: P, get minBet() { return minBet(); }, isPaused: () => paused,
    _debug: () => ({ box: { ...box }, issued, jp: jp.snapshot() }),
  };
}
