import { clamp, damp } from './math';

export interface CarInput {
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** -1 (left) .. 1 (right) */
  steer: number;
  handbrake: boolean;
}

export interface CarState {
  x: number;
  y: number;
  heading: number;
  vx: number;
  vy: number;
  yawRate: number;
  steer: number;
  /** Slip angle of the whole car, radians. Positive while sliding right. */
  slip: number;
  /** 0..1, how hard the tyres are sliding. */
  slide: number;
  /** Longitudinal acceleration in g, positive while accelerating forward. */
  gLong: number;
  /** Lateral acceleration in g, positive while accelerating to the right. */
  gLat: number;
  /** Engine rpm (real, from drivetrain). */
  rpm: number;
  /** Current gear: -1 reverse, 0 neutral, 1..N forward. */
  gear: number;
}

export interface SurfaceGrip {
  grip: number;
  rolling: number;
  drag: number;
  roughness: number;
}

export interface CarSpec {
  name: string;
  mass: number;
  wheelbase: number;
  frontAxle: number;
  rearAxle: number;
  maxSteer: number;
  /** Gear ratios, forward gears only (1st..N). */
  gears: number[];
  finalDrive: number;
  reverseRatio: number;
  tireRadius: number;
  idleRpm: number;
  redlineRpm: number;
  /** Torque curve points [rpm, Nm], sorted by rpm. */
  torqueCurve: [number, number][];
  /** Engine braking torque at closed throttle [rpm, Nm]. */
  engineBraking: [number, number][];
  /** Drivetrain efficiency. */
  efficiency: number;
  /** Max braking force at wheels, N. */
  brakeForce: number;
  cornerStiffnessFront: number;
  cornerStiffnessRear: number;
  handbrakeGrip: number;
  handbrakeStiffness: number;
}

export interface CarDef {
  id: string;
  label: string;
  spec: CarSpec;
}

/**
 * ВАЗ-21053 (Lada 1500). 1.45L carb (2105), 4-speed gearbox.
 */
export const VAZ_21053: CarSpec = {
  name: 'ВАЗ-21053',
  mass: 1060,
  wheelbase: 2.424,
  frontAxle: 1.13,
  rearAxle: 1.294,
  maxSteer: 0.62,
  gears: [3.753, 2.303, 1.493, 1.0],
  finalDrive: 4.1,
  reverseRatio: 3.867,
  tireRadius: 0.308, // ~175/70R13
  idleRpm: 850,
  redlineRpm: 6000,
  // 2105: 71 hp @ 5600 rpm, 103.5 Nm @ 3400 rpm
  torqueCurve: [
    [800, 62],
    [1200, 78],
    [2000, 92],
    [2800, 99],
    [3400, 104],
    [4200, 100],
    [5000, 93],
    [5600, 89],
    [6000, 80],
    [6400, 65],
  ],
  engineBraking: [
    [800, 10],
    [2000, 18],
    [3500, 26],
    [5000, 34],
    [6000, 40],
  ],
  efficiency: 0.9,
  brakeForce: 13500,
  cornerStiffnessFront: 14.5,
  cornerStiffnessRear: 13.8,
  handbrakeGrip: 0.42,
  handbrakeStiffness: 0.55,
};

/**
 * Lada Kalina Rally (forged 1.6L NA), 160 hp, FWD, close-ratio 5-speed.
 */
export const LADA_KALINA_RALLY: CarSpec = {
  name: 'Lada Kalina Rally',
  mass: 1080,
  wheelbase: 2.47,
  frontAxle: 1.15,
  rearAxle: 1.32,
  maxSteer: 0.64,
  gears: [3.17, 2.10, 1.48, 1.13, 0.89],
  finalDrive: 4.3,
  reverseRatio: 3.53,
  tireRadius: 0.305, // 195/50R15 rally
  idleRpm: 900,
  redlineRpm: 7800,
  // 160 hp @ 7200 rpm, ~165 Nm @ 5600 rpm (high-rev NA 1600)
  torqueCurve: [
    [900, 85],
    [1500, 110],
    [2500, 128],
    [3500, 140],
    [4500, 152],
    [5600, 165],
    [6500, 162],
    [7200, 156],
    [7600, 146],
    [8000, 125],
  ],
  engineBraking: [
    [900, 12],
    [2500, 22],
    [4000, 30],
    [6000, 40],
    [7800, 50],
  ],
  efficiency: 0.9,
  brakeForce: 15500,
  cornerStiffnessFront: 16.2,
  cornerStiffnessRear: 14.8,
  handbrakeGrip: 0.44,
  handbrakeStiffness: 0.58,
};

/**
 * Mitsubishi Lancer Evolution X, 2.0 turbo, ~295 hp, AWD, 5-speed.
 */
export const MITSUBISHI_EVO_X: CarSpec = {
  name: 'Mitsubishi Lancer Evo X',
  mass: 1540,
  wheelbase: 2.65,
  frontAxle: 1.30,
  rearAxle: 1.35,
  maxSteer: 0.60,
  gears: [2.785, 1.950, 1.444, 1.096, 0.761],
  finalDrive: 4.687,
  reverseRatio: 2.993,
  tireRadius: 0.326, // 245/40R18
  idleRpm: 800,
  redlineRpm: 7200,
  // 4B11T: 295 hp @ 6500 rpm, 366 Nm @ 3500 rpm (broad turbo plateau)
  torqueCurve: [
    [800, 120],
    [1500, 220],
    [2200, 300],
    [3000, 350],
    [3500, 366],
    [4500, 360],
    [5500, 345],
    [6500, 320],
    [7000, 295],
    [7400, 260],
  ],
  engineBraking: [
    [800, 14],
    [2000, 24],
    [3500, 34],
    [5500, 46],
    [7200, 56],
  ],
  efficiency: 0.9,
  brakeForce: 19000,
  // AWD: higher overall grip and more neutral balance.
  cornerStiffnessFront: 17.5,
  cornerStiffnessRear: 17.0,
  handbrakeGrip: 0.50,
  handbrakeStiffness: 0.62,
};

const BUILTIN_CAR_DEFS: CarDef[] = [
  { id: 'vaz-21053', label: 'ВАЗ-21053', spec: VAZ_21053 },
  { id: 'lada-kalina-rally', label: 'Lada Kalina Rally 1600', spec: LADA_KALINA_RALLY },
  { id: 'mitsubishi-evo-x', label: 'Mitsubishi Lancer Evo X', spec: MITSUBISHI_EVO_X },
];

export let CAR_DEFS: CarDef[] = BUILTIN_CAR_DEFS.slice();
export const DEFAULT_CAR_ID = 'vaz-21053';

let activeCarId = DEFAULT_CAR_ID;
let activeSpec: CarSpec = VAZ_21053;
/** Active car spec (mutable via setActiveCar). */
export let CAR_SPEC: CarSpec = VAZ_21053;

export function setCarDefs(defs: CarDef[]): void {
  if (!defs.length) return;
  CAR_DEFS = defs.slice();
  const current = CAR_DEFS.find((c) => c.id === activeCarId) ?? CAR_DEFS[0];
  activeCarId = current.id;
  activeSpec = current.spec;
  CAR_SPEC = current.spec;
}

export function getCarDef(id: string): CarDef {
  return CAR_DEFS.find((c) => c.id === id) ?? CAR_DEFS[0];
}

export function getActiveCarId(): string {
  return activeCarId;
}

export function getActiveCarSpec(): CarSpec {
  return activeSpec;
}

export function setActiveCar(id: string): CarDef {
  const def = getCarDef(id);
  activeCarId = def.id;
  activeSpec = def.spec;
  CAR_SPEC = def.spec;
  return def;
}

// Back-compat export name used by other modules.
export const CAR = {
  mass: VAZ_21053.mass,
  wheelbase: VAZ_21053.wheelbase,
  frontAxle: VAZ_21053.frontAxle,
  rearAxle: VAZ_21053.rearAxle,
  maxSteer: VAZ_21053.maxSteer,
  power: 52000,
  maxDriveForce: 6000,
  topSpeed: 42,
  brakeForce: VAZ_21053.brakeForce,
  reverseForce: 4500,
  reverseTopSpeed: 8,
  cornerStiffnessFront: VAZ_21053.cornerStiffnessFront,
  cornerStiffnessRear: VAZ_21053.cornerStiffnessRear,
  handbrakeGrip: VAZ_21053.handbrakeGrip,
  handbrakeStiffness: VAZ_21053.handbrakeStiffness,
};

export function createCar(x: number, y: number, heading: number): CarState {
  const spec = activeSpec;
  return {
    x, y, heading,
    vx: 0, vy: 0, yawRate: 0,
    steer: 0, slip: 0, slide: 0,
    gLong: 0, gLat: 0,
    rpm: spec.idleRpm,
    gear: 1,
  };
}

export function resetCar(car: CarState, x: number, y: number, heading: number): void {
  const spec = activeSpec;
  car.x = x; car.y = y; car.heading = heading;
  car.vx = 0; car.vy = 0; car.yawRate = 0;
  car.steer = 0; car.slip = 0; car.slide = 0;
  car.gLong = 0; car.gLat = 0;
  car.rpm = spec.idleRpm;
  car.gear = 1;
}

const MAX_SUBSTEP = 1 / 140;

export interface SlopeInfo {
  /** Elevation gradient along car forward direction (positive = uphill). */
  gradeForward?: number;
}

/** Advances the car. Handles any dt by splitting it into stable substeps. */
export function simulateCar(car: CarState, input: CarInput, surface: SurfaceGrip, dt: number, slope: SlopeInfo = {}): void {
  if (!(dt > 0)) return;
  dt = Math.min(dt, 0.1);
  const steps = Math.min(12, Math.max(1, Math.ceil(dt / MAX_SUBSTEP)));
  const h = dt / steps;
  const spec = activeSpec;
  for (let i = 0; i < steps; i++) step(car, input, surface, h, spec, slope);
}

function lerpCurve(curve: [number, number][], x: number): number {
  if (x <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [x1, y1] = curve[i - 1];
    const [x2, y2] = curve[i];
    if (x <= x2) {
      const t = (x - x1) / Math.max(1, x2 - x1);
      return y1 + (y2 - y1) * t;
    }
  }
  return curve[curve.length - 1][1];
}

function wheelRpm(speed: number, spec: CarSpec, gearRatio: number): number {
  return (Math.abs(speed) / (2 * Math.PI * spec.tireRadius)) * 60 * gearRatio * spec.finalDrive;
}

function pickGear(car: CarState, speed: number, throttle: number, spec: CarSpec): number {
  if (car.gear < 1) car.gear = 1;
  const n = spec.gears.length;
  const upshiftRpm = spec.redlineRpm * 0.92;
  const downshiftRpm = Math.max(spec.idleRpm + 250, 1800);
  const currentRatio = spec.gears[clamp(car.gear, 1, n) - 1];
  const rpm = Math.max(spec.idleRpm, wheelRpm(speed, spec, currentRatio));

  let gear = clamp(car.gear, 1, n);
  if (rpm > upshiftRpm && gear < n) {
    gear++;
  } else if (rpm < downshiftRpm && gear > 1) {
    const lowerRatio = spec.gears[gear - 2];
    const rpmAfter = wheelRpm(speed, spec, lowerRatio);
    if (rpmAfter < spec.redlineRpm * 0.98) gear--;
  }
  // Kickdown-ish: if throttle is high and rpm is low, allow downshift sooner.
  if (throttle > 0.7 && gear > 1) {
    const lowerRatio = spec.gears[gear - 2];
    const rpmAfter = wheelRpm(speed, spec, lowerRatio);
    if (rpm < 2600 && rpmAfter < spec.redlineRpm * 0.9) gear--;
  }
  return gear;
}

function step(car: CarState, input: CarInput, surface: SurfaceGrip, dt: number, spec: CarSpec, slope: SlopeInfo): void {
  const cos = Math.cos(car.heading);
  const sin = Math.sin(car.heading);
  let u = car.vx * cos + car.vy * sin; // forward
  let v = -car.vx * sin + car.vy * cos; // right
  const u0 = u;
  const v0 = v;
  const absU = Math.abs(u);
  const speed = Math.hypot(u, v);
  const grip = surface.grip;
  const weight = spec.mass * 9.81;

  // Steering angle, less lock at speed.
  const lockFactor = 1 / (1 + absU * 0.045);
  const steerTarget = clamp(input.steer, -1, 1) * spec.maxSteer * lockFactor;
  car.steer = damp(car.steer, steerTarget, 16, dt);

  const frontLoad = (weight * spec.rearAxle) / spec.wheelbase;
  const rearLoad = (weight * spec.frontAxle) / spec.wheelbase;
  const frontGrip = grip * frontLoad;
  const rearGrip = grip * rearLoad * (input.handbrake ? spec.handbrakeGrip : 1);
  const frontStiffness = spec.cornerStiffnessFront * frontLoad * (input.handbrake ? 0.9 : 1);
  const rearStiffness = spec.cornerStiffnessRear * rearLoad * (input.handbrake ? spec.handbrakeStiffness : 1);

  const uSafe = Math.max(absU, 1.2);
  const steerSign = u < -0.05 ? -1 : 1;
  const alphaFront = Math.atan2(v + car.yawRate * spec.frontAxle, uSafe) - car.steer * steerSign;
  const alphaRear = Math.atan2(v - car.yawRate * spec.rearAxle, uSafe);

  let frontForce = -frontStiffness * alphaFront;
  let rearForce = -rearStiffness * alphaRear;
  frontForce = clamp(frontForce, -frontGrip, frontGrip);
  rearForce = clamp(rearForce, -rearGrip, rearGrip);

  const throttle = clamp(input.throttle, 0, 1);
  const brakePedal = clamp(input.brake, 0, 1);

  // Determine mode: reverse or forward.
  let drive = 0;
  let brake = 0;
  const wantsReverse = brakePedal > 0.05 && throttle < 0.05 && u <= 0.6;
  const wantsBrake = brakePedal > 0.05 && !wantsReverse;

  if (wantsBrake) {
    brake = brakePedal * spec.brakeForce;
  }

  if (wantsReverse) {
    // Simple reverse gear.
    car.gear = -1;
    const revRatio = spec.reverseRatio * spec.finalDrive;
    const rpm = clamp(wheelRpm(Math.max(absU, 0), spec, spec.reverseRatio), spec.idleRpm, spec.redlineRpm * 0.85);
    car.rpm = rpm;
    const torque = lerpCurve(spec.torqueCurve, rpm) * 0.85;
    const maxReverseForce = 4200;
    drive = -brakePedal * clamp((torque * revRatio * spec.efficiency) / spec.tireRadius, 0, maxReverseForce) * clamp(1 - absU / 7.5, 0, 1);
    if (u > 0) brake = brakePedal * spec.brakeForce * 0.7;
  } else {
    // Forward drivetrain with real gears.
    if (car.gear < 1) car.gear = 1;
    car.gear = pickGear(car, Math.max(0, u), throttle, spec);
    const gearRatio = spec.gears[clamp(car.gear, 1, spec.gears.length) - 1];
    const totalRatio = gearRatio * spec.finalDrive;

    // RPM from wheel speed, but don't drop below idle (clutch slip at low speed).
    const rpmFromWheels = wheelRpm(Math.max(0, u), spec, gearRatio);
    const minRpm = spec.idleRpm;
    let rpm = Math.max(minRpm, rpmFromWheels);

    // When nearly stopped and throttle pressed, let engine rev up (launch/clutch slip).
    if (u < 2.5 && throttle > 0.05) {
      const launchRpm = spec.idleRpm + throttle * (2800 - spec.idleRpm);
      rpm = Math.max(rpm, launchRpm * (1 - u / 3.0) + rpmFromWheels * (u / 3.0));
    }
    // Rev limiter.
    if (rpm > spec.redlineRpm) rpm = spec.redlineRpm;
    car.rpm = damp(car.rpm, rpm, throttle > 0.1 ? 12 : 8, dt);
    if (Math.abs(car.rpm - rpm) < 30) car.rpm = rpm;

    const torque = lerpCurve(spec.torqueCurve, car.rpm);
    const driveForceMax = (torque * totalRatio * spec.efficiency) / spec.tireRadius;

    if (throttle > 0.01) {
      // Limit wheel force at very low speed to simulate clutch and avoid infinite torque.
      const clutchLimit = 1 - clamp((2.5 - u) / 2.5, 0, 1) * 0.35;
      const force = driveForceMax * throttle * (0.65 + 0.35 * clutchLimit);
      drive += force;
      // Soft limiter bounce.
      if (car.rpm >= spec.redlineRpm - 30 && u > 3) {
        drive *= 0.25;
      }
    } else {
      // Engine braking when off throttle and in gear.
      if (u > 0.5) {
        const ebTorque = lerpCurve(spec.engineBraking, car.rpm);
        const engineBrakeForce = (ebTorque * totalRatio * spec.efficiency) / spec.tireRadius;
        // Stronger when actually moving in gear, fades near idle crawl.
        const fade = clamp((u - 0.3) / 1.5, 0, 1);
        drive -= engineBrakeForce * fade;
      }
    }
  }

  if (input.handbrake) brake += 4200;

  // Aerodynamic drag and rolling resistance. Tuned so the car slows down
  // noticeably on lift-off (realistic for a road car), but not absurdly fast.
  const dragForce = (0.42 * speed * speed + 14) * (u >= 0 ? 1 : -1);
  // Rolling resistance grows a bit with speed and is higher off-road.
  const rolling = (surface.rolling * 220 + 120) * (absU > 0.2 ? (u >= 0 ? 1 : -1) : 0);
  // Terrain slope: positive gradeForward means uphill.
  const gradeForward = clamp(slope.gradeForward ?? 0, -0.45, 0.45);
  const gravityLong = -spec.mass * 9.81 * gradeForward;

  let longForce = drive - dragForce - rolling + gravityLong;
  if (brake > 0) {
    if (Math.abs(u) < 0.35) {
      // Static/low-speed hold: brakes resist the net tendency instead of pushing through zero.
      if (Math.abs(longForce) <= brake) {
        longForce = 0;
        u = 0;
      } else {
        longForce += longForce > 0 ? -brake : brake;
      }
    } else {
      const brakeDir = u >= 0 ? -1 : 1;
      longForce += brakeDir * brake;
    }
  }

  // Never let braking push the car backwards through zero.
  const maxLong = grip * weight * 0.98;
  longForce = clamp(longForce, -maxLong, maxLong);

  // Tyre friction circle.
  const longUse = clamp(Math.abs(longForce) / maxLong, 0, 1);
  const latScale = Math.sqrt(Math.max(0, 1 - longUse * longUse));
  frontForce *= latScale;
  rearForce *= latScale;

  const lateralForce = frontForce * Math.cos(car.steer) + rearForce;

  const prevU = u;
  u += (longForce / spec.mass + v * car.yawRate) * dt;
  v += (lateralForce / spec.mass - u * car.yawRate) * dt;

  if (!input.handbrake) v *= Math.exp(-dt * 0.9);

  const maxYaw = (grip * 9.81 * 0.99) / Math.max(absU, 3);
  const yawCap = maxYaw * (input.handbrake ? 2.2 : 1);
  const yawDesired = clamp((u * Math.tan(car.steer)) / spec.wheelbase, -yawCap, yawCap);
  car.yawRate = damp(car.yawRate, yawDesired, input.handbrake ? 7 : 9.5, dt);

  car.gLong = ((u - u0) / dt - v * car.yawRate) / 9.81;
  car.gLat = ((v - v0) / dt + u * car.yawRate) / 9.81;

  // Kill jitter when almost stopped (but allow rolling on noticeable slopes).
  if (speed < 0.35 && input.throttle === 0 && brakePedal === 0 && !input.handbrake && Math.abs(gradeForward) < 0.03) {
    u = 0;
    v = 0;
    car.yawRate = 0;
    car.gLong = 0;
    car.gLat = 0;
    car.rpm = damp(car.rpm, spec.idleRpm, 5, dt);
    if (car.gear < 0) car.gear = 1;
  }
  if (brake > 0 && Math.abs(prevU) >= 0.35 && Math.sign(prevU) !== Math.sign(u) && Math.abs(u) < 1.5) {
    u = 0;
  }

  car.heading += car.yawRate * dt;
  const c2 = Math.cos(car.heading);
  const s2 = Math.sin(car.heading);
  car.vx = u * c2 - v * s2;
  car.vy = u * s2 + v * c2;
  car.x += car.vx * dt;
  car.y += car.vy * dt;

  car.slip = Math.atan2(v, Math.max(absU, 1));
  const slide = clamp((Math.abs(car.slip) - 0.04) / 0.55, 0, 1) * clamp(speed / 9, 0, 1);
  car.slide = slide;
}

export function speedOf(car: CarState): number {
  return Math.hypot(car.vx, car.vy);
}

export function speedKmh(car: CarState): number {
  return speedOf(car) * 3.6;
}

/** Pseudo gearbox used for HUD and engine sound. Kept for compatibility. */
export function gearAndRpm(car: CarState): { gear: number; rpm: number } {
  const spec = activeSpec;
  const rpmNorm = clamp((car.rpm - spec.idleRpm) / Math.max(1, spec.redlineRpm - spec.idleRpm), 0, 1);
  return { gear: car.gear < 0 ? 0 : car.gear, rpm: 0.2 + rpmNorm * 0.8 };
}
