// One simulator worker thread: plays its share of the rounds and returns raw sums (see core/sim.js).
import { parentPort, workerData } from 'node:worker_threads';
import { compile, seededRng, secureRng } from '../core/index.js';
import { profileConfig, runChunk, runSessions } from '../core/sim.js';

const { raw, profile, spins, bet, seed, secure, sessions } = workerData;
const c = compile(profileConfig(raw, profile));
const rng = secure ? secureRng() : seededRng(seed);
const stats = runChunk(c, { spins, bet, rng, onProgress: (done) => parentPort.postMessage({ type: 'progress', done }), every: 100000 });
const ses = sessions && sessions.count ? runSessions(c, { ...sessions, bet, rng: secure ? rng : seededRng(seed + 0x5bd1e995) }) : null;
parentPort.postMessage({ type: 'done', stats, sessions: ses });
