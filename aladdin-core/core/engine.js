// Aladdin slot math engine. Pure functions: no I/O, no database, no network.
// Grid layout: grid[col][row], 5 columns x 3 rows. All money values are integers.

const COLS = 5, ROWS = 3;

export function compile(cfg) {
  const fail = (m) => { throw new Error('config: ' + m); };
  const syms = cfg.symbols;
  if (!Array.isArray(syms) || !syms.length) fail('symbols required');
  const ids = syms.map((s) => s.id);
  if (new Set(ids).size !== ids.length) fail('duplicate symbol id');
  const wild = syms.filter((s) => s.role === 'wild');
  const scat = syms.filter((s) => s.role === 'scatter');
  if (wild.length !== 1 || scat.length !== 1) fail('exactly one wild and one scatter required');
  const cum = [];
  let total = 0;
  for (const s of syms) {
    if (!Number.isInteger(s.weight) || s.weight <= 0) fail('bad weight for ' + s.id);
    total += s.weight; cum.push(total);
  }
  const lines = cfg.lines;
  if (!Array.isArray(lines) || !lines.length) fail('lines required');
  for (const L of lines) {
    if (!Array.isArray(L) || L.length !== COLS || L.some((r) => !Number.isInteger(r) || r < 0 || r >= ROWS)) fail('bad line');
  }
  if (!Array.isArray(cfg.bets) || !cfg.bets.length) fail('bets required');
  for (const b of cfg.bets) if (!Number.isInteger(b) || b <= 0 || b % lines.length) fail('bet must be a positive multiple of line count: ' + b);
  for (const s of syms) {
    if (s.role === 'scatter') continue;
    const p = cfg.pay?.[s.id];
    if (!Array.isArray(p) || p.length !== 3 || p.some((x) => !Number.isInteger(x) || x <= 0)) fail('bad pay for ' + s.id);
  }
  const sp = cfg.scatterPay;
  if (!Array.isArray(sp) || sp.length !== 3 || sp.some((x) => !Number.isInteger(x) || x <= 0)) fail('bad scatterPay');
  const fs = cfg.freeSpins;
  for (const k of ['award', 'multiplier', 'retrigger', 'maxSpins']) if (!Number.isInteger(fs?.[k]) || fs[k] <= 0) fail('bad freeSpins.' + k);
  if (fs.maxSpins < fs.award) fail('freeSpins.maxSpins < award');
  if (!Number.isInteger(cfg.maxWinMultiplier) || cfg.maxWinMultiplier <= 0) fail('bad maxWinMultiplier');
  const tiers = [...(cfg.tiers || [])].sort((a, b) => a.min - b.min);
  const jp = cfg.jackpot || { enabled: false };
  if (jp.enabled) {
    for (const k of ['contributionBp', 'seed', 'cap', 'minBet', 'oneIn', 'refBet']) if (!Number.isInteger(jp[k]) || jp[k] <= 0) fail('bad jackpot.' + k);
    if (jp.cap < jp.seed) fail('jackpot.cap < seed');
    if (jp.oneIn * jp.refBet > 0x100000000) fail('jackpot odds too small for the RNG range');
    for (const b of cfg.bets) if (b >= jp.minBet && (b * jp.contributionBp) % 100) fail('jackpot feed must be a whole number of centi for bet ' + b);
  }
  return Object.freeze({
    id: cfg.id, ids, cum, totalWeight: total, lines, bets: cfg.bets, pay: cfg.pay, scatterPay: sp,
    freeSpins: fs, maxWinMultiplier: cfg.maxWinMultiplier, tiers,
    wild: wild[0].id, scatter: scat[0].id, acceptance: cfg.acceptance || null, jackpot: Object.freeze({ ...jp }),
  });
}

function pick(c, rng) {
  const r = rng.int(c.totalWeight);
  for (let i = 0; i < c.cum.length; i++) if (r < c.cum[i]) return c.ids[i];
}

export function drawGrid(c, rng) {
  const g = [];
  for (let col = 0; col < COLS; col++) g.push([pick(c, rng), pick(c, rng), pick(c, rng)]);
  return g;
}

// mult = win multiplier (1 in base game, freeSpins.multiplier in bonus). detail=false skips building objects (fast sims).
// acc (optional): object that accumulates line-win amounts per symbol id, for simulator statistics.
export function evaluateGrid(c, grid, bet, mult = 1, detail = true, acc = null) {
  const lb = bet / c.lines.length;
  const W = c.wild, S = c.scatter;
  let lineWin = 0;
  const lineWins = detail ? [] : null;
  for (let li = 0; li < c.lines.length; li++) {
    const L = c.lines[li];
    // Leading wilds pay as the best of: the wild run on its own, or the first other symbol with wilds substituting.
    let w = 0;
    while (w < COLS && grid[w][L[w]] === W) w++;
    let best = null;
    if (w >= 3) best = { symbol: W, n: w, pay: c.pay[W][w - 3] };
    const base = w < COLS ? grid[w][L[w]] : null;
    if (base !== null && base !== S) {
      let n = w + 1;
      while (n < COLS) { const x = grid[n][L[n]]; if (x === base || x === W) n++; else break; }
      if (n >= 3 && (!best || c.pay[base][n - 3] > best.pay)) best = { symbol: base, n, pay: c.pay[base][n - 3] };
    }
    if (best) {
      const { symbol, n } = best, amount = best.pay * lb * mult;
      lineWin += amount;
      if (acc) acc[symbol] = (acc[symbol] || 0) + amount;
      if (detail) lineWins.push({ line: li, symbol, count: n, amount, cells: L.slice(0, n).map((r, col) => [col, r]) });
    }
  }
  let scatterCount = 0;
  const scatterCells = detail ? [] : null;
  for (let col = 0; col < COLS; col++) for (let r = 0; r < ROWS; r++) {
    if (grid[col][r] === S) { scatterCount++; if (detail) scatterCells.push([col, r]); }
  }
  const scatterWin = scatterCount >= 3 ? c.scatterPay[Math.min(scatterCount, 5) - 3] * bet * mult : 0;
  return { lineWin, scatterWin, win: lineWin + scatterWin, scatterCount, lineWins, scatterCells };
}

export function tierOf(c, totalWin, bet) {
  if (totalWin <= 0) return 'none';
  const ratio = totalWin / bet;
  let id = 'small';
  for (const t of c.tiers) if (ratio >= t.min) id = t.id;
  return id;
}

// One complete round: base spin + (if triggered) ALL free spins generated at once, with the win cap applied.
export function playRound(c, bet, rng, { detail = true, acc = null } = {}) {
  if (!c.bets.includes(bet)) throw new RangeError('bet not allowed: ' + bet);
  const cap = c.maxWinMultiplier * bet;
  const fs = c.freeSpins;
  // Jackpot trigger: one draw per eligible round, probability proportional to the bet. The server pays the pool.
  const jp = c.jackpot;
  const jackpotHit = jp.enabled && bet >= jp.minBet ? rng.int(jp.oneIn * jp.refBet) < bet : false;
  const grid = drawGrid(c, rng);
  const ev = evaluateGrid(c, grid, bet, 1, detail, acc);
  let total = ev.win, capped = false, bonus = null;

  if (total >= cap) { total = cap; capped = true; }
  else if (ev.scatterCount >= 3) {
    let remaining = fs.award, awarded = fs.award, bonusWin = 0, played = 0;
    const spins = detail ? [] : null;
    while (remaining > 0 && played < fs.maxSpins) {
      remaining--; played++;
      const g = drawGrid(c, rng);
      const e = evaluateGrid(c, g, bet, fs.multiplier, detail, acc);
      let retrigger = 0;
      if (e.scatterCount >= 3) {
        retrigger = Math.min(fs.retrigger, fs.maxSpins - awarded);
        remaining += retrigger; awarded += retrigger;
      }
      let w = e.win;
      if (total + w >= cap) { w = cap - total; capped = true; }
      total += w; bonusWin += w;
      if (detail) spins.push({ grid: g, lineWins: e.lineWins, scatterCount: e.scatterCount, scatterWin: e.scatterWin, win: w, retrigger });
      if (capped) break;
    }
    bonus = { awarded, played, multiplier: fs.multiplier, totalWin: bonusWin, spins };
  }
  return {
    bet, grid, lineWins: ev.lineWins, scatterCount: ev.scatterCount, scatterWin: ev.scatterWin,
    baseLineWin: ev.lineWin, baseWin: ev.win, bonus, totalWin: total, capped, tier: tierOf(c, total, bet), jackpotHit,
  };
}
