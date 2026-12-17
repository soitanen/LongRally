/** Trace one AI run: npx tsx scripts/ai-trace.ts <trackId> <carId> [candidate] */
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { generateCustomTrack, generateTrack, queryTrack, sampleAtS, surfaceAt, surfaceParams, terrainHeightAt } from '../src/track';
import { parseTrackFile } from '../src/custom';
import { createCar, resetCar, setActiveCar, setAssistsEnabled, CAR_DEFS, setGroundQuery, simulateCar, speedOf } from '../src/physics';
import { aiApplyReset, aiControl, aiWheelsOff, newAiMemory, type AiParams, AI_CANDIDATES, AI_PRESETS } from '../src/ai';

const trackId = process.argv[2] ?? 'cqjjvxt';
const carId = process.argv[3] ?? 'vaz-21053';
const name = process.argv[4] ?? 'balanced';
const found = AI_CANDIDATES.find(([n]) => n === name);
const params: AiParams = found ? found[1] : (AI_PRESETS as Record<string, AiParams>)[name] ?? AI_PRESETS.balanced;

let track;
if (trackId.startsWith('seed-')) {
  track = generateTrack(Number(trackId.slice(5)));
} else {
  const file = trackId === 'cqjjvxt' || trackId === 'lumivaara' ? 'lumivaara' : 'ot-tserkvi';
  const p = parseTrackFile(readFileSync(resolve(process.cwd(), `public/tracks/${file}.longrally-track.json`), 'utf8'));
  track = generateCustomTrack(
    { points: p.points, scale: p.scale, halfWidth: p.halfWidth, terrainPaint: p.terrainPaint, terrainDem: p.terrainDem ?? undefined, props: p.props, areas: p.areas },
    { name: p.name, seed: p.seed, customId: p.id ?? file },
  );
}
setAssistsEnabled(false);
setActiveCar(carId);
const def = CAR_DEFS.find((c) => c.id === carId)!;
const spec = def.spec;
const d = 1;
setGroundQuery((x, y) => ({ height: terrainHeightAt(track.terrain, x, y), gx: (terrainHeightAt(track.terrain, x + d, y) - terrainHeightAt(track.terrain, x - d, y)) / (2 * d), gy: (terrainHeightAt(track.terrain, x, y + d) - terrainHeightAt(track.terrain, x, y - d)) / (2 * d) }));
const spawn = sampleAtS(track, Math.max(2, track.startS - 6));
const car = createCar(spawn.x, spawn.y, Math.atan2(spawn.dirY, spawn.dirX));
resetCar(car, spawn.x, spawn.y, Math.atan2(spawn.dirY, spawn.dirX));
const mem = newAiMemory();
mem.debug = { targetSpeed: 0, offWheels: 0, horizon: 0 };
let hint = 0; let t = 0; let offTime = 0; let lastLog = -10;
const dt = 1 / 60;
const interval = Number(process.argv[5] ?? 20);
console.log(`track ${track.name} length ${track.length.toFixed(0)} car ${carId} preset ${name}`);
for (let step = 0; step < 900 / dt; step++) {
  const q = queryTrack(track, car.x, car.y, hint);
  hint = q.index;
  if (q.s >= track.finishS) { console.log(`FINISH t=${t.toFixed(1)} off=${offTime.toFixed(1)}`); break; }
  const off = aiWheelsOff(track, car, q.s, params.shoulder, spec);
  if (off >= 2) offTime += dt;
  const sm = sampleAtS(track, q.s);
  const offset = (car.x - sm.x) * -sm.dirY + (car.y - sm.y) * sm.dirX;
  if (t - lastLog >= interval && (off >= 2 || t - lastLog >= interval * 3)) {
    lastLog = t;
    console.log(`t=${t.toFixed(0).padStart(3)} s=${q.s.toFixed(0).padStart(5)} v=${(speedOf(car) * 3.6).toFixed(0).padStart(3)}km/h tgt=${(mem.debug!.targetSpeed * 3.6).toFixed(0).padStart(3)} off=${off} d=${offset.toFixed(1).padStart(6)} z=${car.z.toFixed(1).padStart(6)} gear=${car.gear}`);
  }
  const ctrl = aiControl(track, car, q.s, params, mem, dt);
  if (mem.needsReset) {
    aiApplyReset(track, car, q.s, mem);
    console.log(`t=${t.toFixed(0)} RESET to s=${q.s.toFixed(0)}`);
    continue;
  }
  const info = surfaceAt(track, q);
  const c = Math.cos(car.heading); const sn = Math.sin(car.heading);
  const grade = (terrainHeightAt(track.terrain, car.x + c * 1.2, car.y + sn * 1.2) - terrainHeightAt(track.terrain, car.x - c * 1.2, car.y - sn * 1.2)) / 2.4;
  simulateCar(car, ctrl, surfaceParams(info.surface), dt, { gradeForward: grade });
  t += dt;
}
console.log(`END t=${t.toFixed(1)} off=${offTime.toFixed(1)} s=${queryTrack(track, car.x, car.y, hint).s.toFixed(0)}`);
