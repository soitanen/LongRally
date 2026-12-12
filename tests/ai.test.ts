import assert from 'node:assert/strict';
import { benchAll } from '../src/aiBench';
import { DEFAULT_AI_PARAMS } from '../src/ai';

/**
 * Universal AI regression: all three cars must finish all five benchmark
 * stages (two hand-made, three generated). Every second with two wheels
 * outside the road+shoulder corridor costs 10 s, so the score below is the
 * objective used when choosing the controller model.
 */
const result = benchAll(DEFAULT_AI_PARAMS);

for (const run of result.runs) {
  assert.ok(run.finished, `${run.track} / ${run.car}: AI did not reach the finish`);
  assert.ok(Number.isFinite(run.time) && run.time < 900, `${run.track} / ${run.car}: implausible time ${run.time}`);
}
assert.ok(result.runs.length >= 9, 'expected at least three benchmark stages');
assert.equal(result.finished, result.runs.length);
assert.ok(result.totalPenalty < 400, `too much off-road driving: ${result.totalPenalty.toFixed(1)} s penalty`);
assert.ok(result.totalScore < 6000, `AI too slow: ${result.totalScore.toFixed(1)} s adjusted total`);

console.log(
  `ai tests passed: ${result.finished}/15 finished, ` +
    `${result.totalTime.toFixed(0)} s driving + ${result.totalPenalty.toFixed(0)} s penalty = ` +
    `${result.totalScore.toFixed(0)} s total`,
);
