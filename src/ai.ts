/**
 * Universal traffic driver for LongRally.
 *
 * The controller only uses the track centreline and the car state, so it works
 * with any car spec and any track (generated, hand-drawn, DEM-based). The same
 * functions are used by the synthetic benchmark in `src/aiBench.ts`.
 */
import { clamp, wrapAngle } from './math';
import { sampleAtS, surfaceParams, terrainHeightAt, type Track } from './track';
import { getActiveCarSpec, resetCar, speedOf, type CarInput, type CarState, type CarSpec } from './physics';

export interface AiParams {
  /** Pure-pursuit look-ahead in metres: lookMin + speed * lookSpeed. */
  lookMin: number;
  lookSpeed: number;
  /** Steering gains: pursuit error, road heading and yaw-rate damping. */
  steerGain: number;
  roadGain: number;
  yawDamp: number;
  /** Extra pull back to the centreline when two wheels leave the corridor. */
  centreGain: number;
  /** Braking horizon in metres: horizonBase + speed * horizonSpeed. */
  horizonBase: number;
  horizonSpeed: number;
  /** Tyre grip fractions used for corner speed and braking. */
  gripUse: number;
  brakeRatio: number;
  /** Fraction of gravity allowed at a crest before the car goes airborne. */
  crestUse: number;
  /** Absolute speed limits, m/s. */
  minSpeed: number;
  maxSpeed: number;
  /** Pedal gains. */
  throttleGain: number;
  brakeGain: number;
  /** Hard brake when the heading error is large, rad. */
  panicAngle: number;
  /** Shoulder width outside the road edge that is still legal, metres. */
  shoulder: number;
}

export const AI_PRESETS: Record<string, AiParams> = {
  balanced: {
    lookMin: 13, lookSpeed: 0.85, steerGain: 2.1, roadGain: 0.45, yawDamp: 0.12,
    centreGain: 1.1, horizonBase: 80, horizonSpeed: 3.0, gripUse: 0.7, brakeRatio: 0.45, crestUse: 0.45,
    minSpeed: 9, maxSpeed: 40, throttleGain: 0.25, brakeGain: 0.28,
    panicAngle: 0.8, shoulder: 2,
  },
  aggressive: {
    lookMin: 11, lookSpeed: 0.72, steerGain: 2.5, roadGain: 0.5, yawDamp: 0.1,
    centreGain: 1.2, horizonBase: 42, horizonSpeed: 2.0, gripUse: 0.9, brakeRatio: 0.85, crestUse: 0.45,
    minSpeed: 12, maxSpeed: 46, throttleGain: 0.35, brakeGain: 0.28,
    panicAngle: 1.0, shoulder: 2,
  },
  cautious: {
    lookMin: 17, lookSpeed: 1.05, steerGain: 1.8, roadGain: 0.6, yawDamp: 0.16,
    centreGain: 1.0, horizonBase: 70, horizonSpeed: 2.8, gripUse: 0.58, brakeRatio: 0.6, crestUse: 0.7,
    minSpeed: 8, maxSpeed: 35, throttleGain: 0.2, brakeGain: 0.18,
    panicAngle: 0.6, shoulder: 2.5,
  },
};

/**
 * Winner of the synthetic benchmark (five stages x three cars): the lowest
 * total of stage time plus 10 s per second with two wheels off the corridor.
 */
export const AI_PRESETS_RACE: AiParams = {
  ...AI_PRESETS.aggressive,
  gripUse: 0.8,
  brakeRatio: 0.45,
  horizonBase: 60,
};
AI_PRESETS.race = AI_PRESETS_RACE;

export const DEFAULT_AI_PARAMS: AiParams = AI_PRESETS_RACE;

/** Candidates compared by the synthetic benchmark (`scripts/tune-ai.ts`). */
export const AI_CANDIDATES: Array<[string, AiParams]> = [
  ...Object.entries(AI_PRESETS),
  ['balanced-clean', { ...AI_PRESETS.balanced, gripUse: 0.6, brakeRatio: 0.4 }],
  ['balanced-fast', { ...AI_PRESETS.balanced, gripUse: 0.82, maxSpeed: 44 }],
  ['balanced-longlook', { ...AI_PRESETS.balanced, lookMin: 16, horizonBase: 95 }],
  ['clean-75', { ...AI_PRESETS.aggressive, gripUse: 0.75, brakeRatio: 0.4, crestUse: 0.4, horizonBase: 60 }],
  ['clean-85', { ...AI_PRESETS.aggressive, gripUse: 0.85, brakeRatio: 0.45, crestUse: 0.4, horizonBase: 60 }],
  ['clean-brake', { ...AI_PRESETS.aggressive, gripUse: 0.8, brakeRatio: 0.55, crestUse: 0.45, horizonBase: 70 }],
  ['clean-slow', { ...AI_PRESETS.aggressive, gripUse: 0.72, brakeRatio: 0.4, crestUse: 0.4, maxSpeed: 40 }],
  ['clean-longlook', { ...AI_PRESETS.aggressive, gripUse: 0.8, brakeRatio: 0.45, lookMin: 15, horizonBase: 75 }],
  ['clean-crest', { ...AI_PRESETS.aggressive, gripUse: 0.8, brakeRatio: 0.45, crestUse: 0.35, horizonBase: 60 }],
  ['clean-42', { ...AI_PRESETS.aggressive, gripUse: 0.8, brakeRatio: 0.42, crestUse: 0.4, horizonBase: 60 }],
  ['clean-78', { ...AI_PRESETS.aggressive, gripUse: 0.78, brakeRatio: 0.45, crestUse: 0.4, horizonBase: 60 }],
  ['clean-fast44', { ...AI_PRESETS.aggressive, gripUse: 0.8, brakeRatio: 0.45, crestUse: 0.4, maxSpeed: 44, horizonBase: 60 }],
  ['clean-brake50', { ...AI_PRESETS.aggressive, gripUse: 0.8, brakeRatio: 0.5, crestUse: 0.4, horizonBase: 50 }],
  ['clean-look10', { ...AI_PRESETS.aggressive, gripUse: 0.8, brakeRatio: 0.45, crestUse: 0.4, lookMin: 10, horizonBase: 60 }],
];

/** Per-car mutable state used for stall recovery. */
export interface AiMemory {
  slowTime: number;
  reverseTime: number;
  /** Prevents an off-road car from getting stuck in a reverse/throttle loop. */
  reverseCooldown: number;
  /** Set when a car has been stranded off-road and needs a stage reset. */
  needsReset: boolean;
  lastResetS?: number;
  resetStreak: number;
  /** Last decision, useful for the synthetic benchmark trace. */
  debug?: { targetSpeed: number; offWheels: number; horizon: number };
}

export function newAiMemory(): AiMemory {
  return { slowTime: 0, reverseTime: 0, reverseCooldown: 0, needsReset: false, resetStreak: 0 };
}

/**
 * Put a stranded car back on the centreline. Repeated resets at the same
 * place creep a few metres forward so an impassable DEM patch cannot trap the
 * car forever; every second off-road has already been charged as a penalty.
 */
export function aiApplyReset(t: Track, car: CarState, s: number, memory: AiMemory): void {
  memory.resetStreak = memory.lastResetS !== undefined && Math.abs(memory.lastResetS - s) < 12
    ? Math.min(memory.resetStreak + 1, 30)
    : 1;
  // Always move forward from the last reset, never back, so a bad patch cannot
  // trap the car in an endless reset loop.
  const atS = Math.min(t.finishS - 1, Math.max(s, memory.lastResetS ?? s) + 6);
  const sm = sampleAtS(t, atS);
  resetCar(car, sm.x, sm.y, Math.atan2(sm.dirY, sm.dirX));
  memory.lastResetS = atS;
  memory.needsReset = false;
  memory.slowTime = 0;
  memory.reverseTime = 0;
  memory.reverseCooldown = 4;
}

function halfTrackWidth(spec: CarSpec): number {
  const model = (spec as CarSpec & { model?: { wheels?: { yOffset?: number }; dimensions?: { width?: number } } }).model;
  if (model?.wheels?.yOffset) return Math.max(0.6, model.wheels.yOffset);
  if (model?.dimensions?.width) return Math.max(0.6, model.dimensions.width * 0.43);
  return 0.74;
}

/** Number of wheels outside the road+shoulder corridor at the car's position. */
export function aiWheelsOff(
  t: Track,
  car: CarState,
  s: number,
  shoulder = 2,
  spec: CarSpec = getActiveCarSpec(),
): number {
  const c = Math.cos(car.heading);
  const sn = Math.sin(car.heading);
  const halfTrack = halfTrackWidth(spec);
  let off = 0;
  for (const lx of [spec.frontAxle, -spec.rearAxle]) {
    for (const ly of [-halfTrack, halfTrack]) {
      const wx = car.x + lx * c - ly * sn;
      const wy = car.y + lx * sn + ly * c;
      // Wheel-level sample: the front wheels sit further along the road.
      const sm = sampleAtS(t, s + lx);
      const nx = -sm.dirY;
      const ny = sm.dirX;
      const lateral = (wx - sm.x) * nx + (wy - sm.y) * ny;
      if (Math.abs(lateral) > sm.halfWidth + shoulder) off++;
    }
  }
  return off;
}

export function aiControl(
  t: Track,
  car: CarState,
  s: number,
  params: AiParams = DEFAULT_AI_PARAMS,
  memory: AiMemory = newAiMemory(),
  dt = 1 / 60,
): CarInput {
  const speed = speedOf(car);
  const here = sampleAtS(t, s);
  const look = clamp(params.lookMin + speed * params.lookSpeed, params.lookMin, 90);
  const target = sampleAtS(t, s + look);
  const desired = Math.atan2(target.y - car.y, target.x - car.x);
  const err = wrapAngle(desired - car.heading);
  const roadErr = wrapAngle(Math.atan2(here.dirY, here.dirX) - car.heading);

  const offWheels = aiWheelsOff(t, car, s, params.shoulder);
  const centreOffset =
    (car.x - here.x) * -here.dirY + (car.y - here.y) * here.dirX;
  const centrePull = clamp(-centreOffset / Math.max(2, here.halfWidth + params.shoulder), -1, 1);
  const recovery = offWheels >= 2 ? 1 : 0;

  // Off the road, aim at a point just ahead on the centreline instead of the
  // normal high-speed pursuit point; otherwise a sideways car keeps chasing a
  // target far away and never comes back.
  const recoverTarget = recovery ? sampleAtS(t, s + 8) : null;
  const recoverErr = recoverTarget
    ? wrapAngle(Math.atan2(recoverTarget.y - car.y, recoverTarget.x - car.x) - car.heading)
    : 0;
  const steer = recovery
    ? clamp(recoverErr * 2.4 + roadErr * params.roadGain - car.yawRate * params.yawDamp, -1, 1)
    : clamp(err * params.steerGain + roadErr * params.roadGain - car.yawRate * params.yawDamp, -1, 1);

  // Plan speed for the tightest curve inside the braking horizon, including
  // the distance needed to slow down before reaching it.
  const horizon = params.horizonBase + speed * params.horizonSpeed;
  let vLimit = params.maxSpeed;
  for (let d = 0; d <= horizon; d += 6) {
    const sm = sampleAtS(t, s + d);
    const sm2 = sampleAtS(t, s + d + 6);
    const sm3 = sampleAtS(t, s + d + 12);
    const grip = surfaceParams(sm.surface).grip;
    const k = Math.abs(sm.curvature);
    let vCorner = k > 1e-5 ? Math.sqrt((grip * 9.81 * params.gripUse) / k) : params.maxSpeed;
    // A crest is a vertical curve: too much speed makes the car airborne and
    // land off the road, so cap speed by vertical curvature as well.
    const z1 = terrainHeightAt(t.terrain, sm.x, sm.y);
    const z2 = terrainHeightAt(t.terrain, sm2.x, sm2.y);
    const z3 = terrainHeightAt(t.terrain, sm3.x, sm3.y);
    const kv = (z3 - 2 * z2 + z1) / 36;
    if (kv < -1e-4) vCorner = Math.min(vCorner, Math.sqrt((params.crestUse * 9.81) / -kv));
    // Steep climbs/descents on raw DEM stages throw a fast car off the road.
    const grade = Math.abs(z3 - z1) / 12;
    if (grade > 0.12) vCorner = Math.min(vCorner, Math.max(9, 20 - (grade - 0.12) * 45));
    const vAllowed = Math.sqrt(vCorner * vCorner + 2 * grip * 9.81 * params.brakeRatio * d);
    vLimit = Math.min(vLimit, vAllowed);
  }
  // Tight category-9 hairpins (R ≈ 10 m) are slower than the cruise floor:
  // never raise a corner-limited speed up to `minSpeed`.
  let targetSpeed = clamp(vLimit, 4.5, params.maxSpeed);
  if (recovery) targetSpeed = Math.min(targetSpeed, params.minSpeed + 2);
  if (memory.debug) {
    memory.debug.targetSpeed = targetSpeed;
    memory.debug.offWheels = offWheels;
    memory.debug.horizon = horizon;
  }

  // Stall recovery: back up once, then keep pulling toward the road with the
  // throttle down. Repeated reversing on a hillside used to leave the car in
  // reverse gear forever, with no torque left to climb back to the road.
  memory.slowTime = speed < 2.5 ? memory.slowTime + dt : 0;
  memory.reverseCooldown = Math.max(0, memory.reverseCooldown - dt);
  if (memory.slowTime > 4) {
    // Stranded in a ditch or crawling up an impassable DEM slope: put the car
    // back on the stage instead of letting it sit for the rest of the run.
    memory.needsReset = true;
    memory.slowTime = 0;
  }
  if (memory.slowTime > 2.5 && memory.reverseTime <= 0 && memory.reverseCooldown <= 0) {
    memory.reverseTime = 0.8;
    memory.reverseCooldown = 6;
  }
  if (memory.reverseTime > 0) {
    memory.reverseTime -= dt;
    return { throttle: 0, brake: 1, steer: clamp(centrePull * 0.6, -1, 1), handbrake: false };
  }
  if (recovery && speed < 4) {
    // Full throttle is needed on grass/forest with rolling resistance; the
    // normal speed controller would only ask for the recovery crawl speed.
    return { throttle: 1, brake: 0, steer, handbrake: false };
  }

  const speedErr = targetSpeed - speed;
  let throttle = clamp(speedErr * params.throttleGain, 0, 1);
  let brake = clamp(-speedErr * params.brakeGain, 0, 1);
  if (brake > 0.1) throttle = Math.min(throttle, 0.12);
  if (Math.abs(err) > params.panicAngle && speed > 18) {
    brake = Math.max(brake, 0.28);
    throttle = Math.min(throttle, 0.12);
  }
  // No handbrake: it makes an AI car spin on low-grip surfaces.
  return { throttle, brake, steer, handbrake: false };
}
