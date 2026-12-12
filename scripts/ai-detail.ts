/** Detailed synthetic AI report. Run: npx tsx scripts/ai-detail.ts [candidate] */
import { benchAll } from '../src/aiBench';
import { AI_CANDIDATES, AI_PRESETS, type AiParams } from '../src/ai';

const name = process.argv[2] ?? 'balanced';
const found = AI_CANDIDATES.find(([n]) => n === name);
const params: AiParams = found ? found[1] : (AI_PRESETS as Record<string, AiParams>)[name] ?? AI_PRESETS.balanced;
const r = benchAll(params);
for (const run of r.runs) {
  console.log(
    `${run.track.padEnd(14)} ${run.car.padEnd(20)} ${run.finished ? 'OK ' : 'DNF'} ` +
    `time ${run.time.toFixed(1).padStart(6)}  off ${run.offTime.toFixed(1).padStart(6)}  ` +
    `pen ${run.penalty.toFixed(0).padStart(5)}  top ${(run.topSpeed * 3.6).toFixed(0).padStart(3)} km/h`,
  );
}
console.log(`TOTAL score ${r.totalScore.toFixed(1)} time ${r.totalTime.toFixed(1)} penalty ${r.totalPenalty.toFixed(1)} finished ${r.finished}/15`);
