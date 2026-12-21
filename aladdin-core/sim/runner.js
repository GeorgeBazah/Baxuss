// Parallel simulator: splits a run across worker threads and merges the exact sums.
// Used by the CLI (sim/run.js) and by the admin panel (demo/server.js).
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { compile } from '../core/index.js';
import { profileConfig, mergeStats, mergeSessions, newStats, summarize } from '../core/sim.js';

export const LIMITS = { minSpins: 10000, maxSpins: 200_000_000, maxSessions: 100000, maxSessionLength: 10000 };
export const defaultWorkers = () => Math.max(1, availableParallelism() - 1);

// opts: { raw, profile ('base' | id), spins, bet, seed, secure, workers, sessions: { count, length, bankroll } | null }
// Returns { promise, stop, progress() }. promise resolves to the summarize() report (or rejects).
export function startRun(opts, onProgress) {
  const { raw, profile = raw.activeProfile || 'base', spins, bet, seed = 1, secure = false, sessions = null } = opts;
  if (!Number.isInteger(spins) || spins < LIMITS.minSpins || spins > LIMITS.maxSpins) throw new RangeError('spins out of range');
  const c = compile(profileConfig(raw, profile));                    // validates the profile before any thread starts
  if (!c.bets.includes(bet)) throw new RangeError('bet not allowed: ' + bet);
  if (sessions && !(Number.isInteger(sessions.count) && sessions.count > 0 && sessions.count <= LIMITS.maxSessions
    && Number.isInteger(sessions.length) && sessions.length > 0 && sessions.length <= LIMITS.maxSessionLength
    && Number.isInteger(sessions.bankroll) && sessions.bankroll > 0)) throw new RangeError('bad sessions');
  const n = Math.max(1, Math.min(opts.workers || defaultWorkers(), 64, Math.floor(spins / 10000)));
  const prof = (raw.rtpProfiles || []).find((x) => x.id === profile);
  const done = new Array(n).fill(0), workers = [];
  let stopped = false, rejectRun = null;
  const t0 = Date.now();
  const promise = new Promise((resolve, reject) => {
    rejectRun = reject;
    let stats = newStats(), ses = null, left = n;
    for (let i = 0; i < n; i++) {
      const share = Math.floor(spins / n) + (i < spins % n ? 1 : 0);
      const sShare = sessions ? { ...sessions, count: Math.floor(sessions.count / n) + (i < sessions.count % n ? 1 : 0) } : null;
      const w = new Worker(new URL('./worker.js', import.meta.url), {
        workerData: { raw, profile, spins: share, bet, seed: (seed * 1000003 + i * 7919) >>> 0, secure, sessions: sShare },
      });
      workers.push(w);
      w.on('message', (m) => {
        if (m.type === 'progress') { done[i] = m.done; onProgress && onProgress(done.reduce((a, b) => a + b, 0), spins); return; }
        done[i] = share; stats = mergeStats(stats, m.stats); ses = mergeSessions(ses, m.sessions);
        onProgress && onProgress(done.reduce((a, b) => a + b, 0), spins);
        if (--left === 0) resolve(summarize(stats, ses, {
          profile, game: raw.name, bet, rng: secure ? 'secure' : 'seeded', workers: n, seconds: (Date.now() - t0) / 1000,
          target: prof ? prof.rtp : null, legal: raw.platform?.legalRtp, acceptance: raw.acceptance,
        }));
      });
      w.on('error', (e) => { stopAll(); reject(e); });
      w.on('exit', (code) => { if (code !== 0 && !stopped) reject(new Error('worker exited with code ' + code)); });
    }
  });
  function stopAll() { stopped = true; for (const w of workers) w.terminate(); }
  return { promise, stop() { if (!stopped) { stopAll(); rejectRun(Object.assign(new Error('STOPPED'), { code: 'STOPPED' })); } }, progress: () => ({ done: done.reduce((a, b) => a + b, 0), total: spins }) };
}
