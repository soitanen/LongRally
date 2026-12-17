/**
 * Synthetic AI benchmark: five stages x three cars.
 *
 * A run finishes when the car reaches the stage end. Every second with at
 * least two wheels outside the road+shoulder corridor adds a 10 s penalty,
 * so the reported `score` is the value the AI tuning tries to minimise.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  generateCustomTrack,
  generateTrack,
  queryTrack,
  sampleAtS,
  surfaceAt,
  surfaceParams,
  terrainHeightAt,
  type Track,
} from './track';
import { parseTrackFile } from './custom';
import {
  CAR_DEFS,
  createCar,
  resetCar,
  setActiveCar,
  setAssistsEnabled,
  setGroundQuery,
  simulateCar,
  speedOf,
  type CarDef,
} from './physics';
import { aiApplyReset, aiControl, aiWheelsOff, newAiMemory, type AiParams } from './ai';

export interface BenchRun {
  track: string;
  car: string;
  time: number;
  offTime: number;
  penalty: number;
  score: number;
  finished: boolean;
  topSpeed: number;
}

export interface BenchResult {
  runs: BenchRun[];
  totalTime: number;
  totalPenalty: number;
  totalScore: number;
  finished: number;
}

const CUSTOM_FILES = [
  { id: 'lumivaara', file: 'public/tracks/lumivaara.longrally-track.json' },
  { id: 'ot-tserkvi', file: 'public/tracks/ot-tserkvi.longrally-track.json' },
];
const RANDOM_SEEDS = [1, 42, 2026];

export function loadBenchTracks(): Track[] {
  const tracks: Track[] = [];
  for (const entry of CUSTOM_FILES) {
    try {
      const parsed = parseTrackFile(readFileSync(resolve(process.cwd(), entry.file), 'utf8'));
      tracks.push(generateCustomTrack(
        {
          points: parsed.points,
          scale: parsed.scale,
          halfWidth: parsed.halfWidth,
          terrainPaint: parsed.terrainPaint,
          terrainDem: parsed.terrainDem ?? undefined,
          props: parsed.props,
          areas: parsed.areas,
        },
        { name: parsed.name, seed: parsed.seed, customId: parsed.id ?? entry.id },
      ));
    } catch {
      // Bundled hand-made tracks are optional in a fresh checkout.
      console.warn(`[aiBench] track ${entry.file} not available, skipping`);
    }
  }
  for (const seed of RANDOM_SEEDS) tracks.push(generateTrack(seed));
  return tracks;
}

function installGround(track: Track): void {
  const d = 1;
  setGroundQuery((x, y) => ({
    height: terrainHeightAt(track.terrain, x, y),
    gx: (terrainHeightAt(track.terrain, x + d, y) - terrainHeightAt(track.terrain, x - d, y)) / (2 * d),
    gy: (terrainHeightAt(track.terrain, x, y + d) - terrainHeightAt(track.terrain, x, y - d)) / (2 * d),
  }));
}

function slopeForward(track: Track, x: number, y: number, heading: number): number {
  const d = 1.2;
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  return (terrainHeightAt(track.terrain, x + c * d, y + s * d)
    - terrainHeightAt(track.terrain, x - c * d, y - s * d)) / (2 * d);
}

export function benchOne(track: Track, def: CarDef, params: AiParams, dt = 1 / 60): BenchRun {
  setActiveCar(def.id);
  const spec = def.spec;
  installGround(track);
  const spawn = sampleAtS(track, Math.max(2, track.startS - 6));
  const car = createCar(spawn.x, spawn.y, Math.atan2(spawn.dirY, spawn.dirX));
  resetCar(car, spawn.x, spawn.y, Math.atan2(spawn.dirY, spawn.dirX));

  const memory = newAiMemory();
  let hint = 0;
  let time = 0;
  let offTime = 0;
  let topSpeed = 0;
  let finished = false;
  const maxSteps = Math.ceil(900 / dt);

  for (let step = 0; step < maxSteps; step++) {
    const q = queryTrack(track, car.x, car.y, hint);
    hint = q.index;
    if (q.s >= track.finishS) {
      finished = true;
      break;
    }
    if (aiWheelsOff(track, car, q.s, params.shoulder, spec) >= 2) offTime += dt;
    topSpeed = Math.max(topSpeed, speedOf(car));
    const controls = aiControl(track, car, q.s, params, memory, dt);
    if (memory.needsReset) {
      aiApplyReset(track, car, q.s, memory);
      continue;
    }
    const info = surfaceAt(track, q);
    const wheelSurfaceQuery = (x: number, y: number) =>
      surfaceParams(surfaceAt(track, queryTrack(track, x, y, q.index, 24)).surface);
    simulateCar(car, controls, surfaceParams(info.surface), dt, {
      gradeForward: slopeForward(track, car.x, car.y, car.heading),
    }, wheelSurfaceQuery);
    time += dt;
  }

  const penalty = offTime * 10;
  return {
    track: (track as Track & { customId?: string }).customId ?? `seed-${track.seed}`,
    car: def.id,
    time,
    offTime,
    penalty,
    score: time + penalty,
    finished,
    topSpeed,
  };
}

export function benchAll(params: AiParams, dt = 1 / 60): BenchResult {
  // Production has assists off; the AI must be reliable without them.
  setAssistsEnabled(false);
  const tracks = loadBenchTracks();
  const runs: BenchRun[] = [];
  for (const track of tracks) {
    for (const def of CAR_DEFS) runs.push(benchOne(track, def, params, dt));
  }
  const totalTime = runs.reduce((a, r) => a + r.time, 0);
  const totalPenalty = runs.reduce((a, r) => a + r.penalty, 0);
  return {
    runs,
    totalTime,
    totalPenalty,
    totalScore: totalTime + totalPenalty,
    finished: runs.filter((r) => r.finished).length,
  };
}
