// Jackpot box: integer accounting in hundredths of a currency unit ("centi") so a 1.5% feed never creates fractions.
// Pure state machine: no I/O. The server persists snapshot() and restores it via createJackpot(cfg, state).

export function createJackpot(cfg, state) {
  const seed = cfg.enabled ? cfg.seed : 0;                  // a disabled jackpot holds nothing (cfg.seed may be absent)
  const S = state ? { ...state } : { pool: seed * 100, seedFunded: seed, contributed: 0, overflow: 0, paid: 0, hits: 0 };
  return {
    cfg,
    // Add the contribution of one bet. Returns centi added to the pool (0 if the bet is not eligible).
    feed(bet) {
      if (!cfg.enabled || bet < cfg.minBet) return 0;
      const add = (bet * cfg.contributionBp) / 100;           // centi; integer because bets are multiples of 10 (checked in compile)
      S.pool += add; S.contributed += add;
      const capC = cfg.cap * 100;
      if (S.pool > capC) { S.overflow += S.pool - capC; S.pool = capC; }
      return add;
    },
    // Pay the whole pool (whole units), keep the sub-unit remainder, reseed with `seedUnits` (the box may fund less than cfg.seed).
    pay(seedUnits = seed) {
      const amount = Math.floor(S.pool / 100);
      S.pool = S.pool - amount * 100 + seedUnits * 100;
      S.paid += amount; S.hits++; S.seedFunded += seedUnits;
      return amount;
    },
    snapshot() { return { ...S }; },
    // Units shown to players.
    amount() { return Math.floor(S.pool / 100); },
  };
}
