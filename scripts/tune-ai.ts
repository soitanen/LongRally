/** Synthetic AI model selection. Run: npx tsx scripts/tune-ai.ts */
import { benchAll } from '../src/aiBench';
import { AI_CANDIDATES, type AiParams } from '../src/ai';

const out: Array<{ name: string; score: number; time: number; penalty: number; finished: number }> = [];
for (const [name, params] of AI_CANDIDATES) {
  const r = benchAll(params);
  out.push({ name, score: r.totalScore, time: r.totalTime, penalty: r.totalPenalty, finished: r.finished });
  console.log(
    `${name.padEnd(16)} score ${r.totalScore.toFixed(1).padStart(8)}  time ${r.totalTime.toFixed(1).padStart(8)}` +
    `  penalty ${r.totalPenalty.toFixed(1).padStart(7)}  finished ${r.finished}/15`,
  );
}
out.sort((a, b) => a.score - b.score);
console.log(`\nBEST: ${out[0].name} (${out[0].score.toFixed(1)})`);
