import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, playRound, seededRng } from '../core/index.js';

test('quick RTP sanity (loose bounds; real acceptance = 100M-spin run)', () => {
  const c = compile(JSON.parse(readFileSync(new URL('../games/aladdin/config.json', import.meta.url), 'utf8')));
  const rng = seededRng(2024), N = 300000;
  let win = 0;
  for (let i = 0; i < N; i++) win += playRound(c, 100, rng, { detail: false }).totalWin;
  const rtp = win / (N * 100);
  assert.ok(rtp > 0.78 && rtp < 1.04, 'rtp=' + rtp);
});
