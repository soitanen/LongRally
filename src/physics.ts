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

/**
 * ???-21053 (Lada 1500). 1.45L carb (2105), 4-speed gearbox.
 * Sources: common factory specs. Kept as a spec so other cars can be added later.
 */
export const VAZ_21053: CarSpec = {
  name: '???-21053',
  mass: 1060,
  wheelbase: 2.424,
  frontAxle: 1.13,
  rearAxle: 1.294,
  maxSteer: 0.62,
  // 4-speed gearbox (common for 21053)
  gears: [3.753, 2.303, 1.493, 1.0],
  finalDrive: 4.1,
  reverseRatio: 3.867,
  tireRadius: 0.308, // ~175/70R13
  idleRpm: 850,
  redlineRpm: 6000,
  // 2105 engine: 71 hp (52 kW) @ 5600 rpm, 103.5 Nm @ 3400 rpm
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

/** Active car spec. Later this becomes selectable. */
export const CAR_SPEC: CarSpec = VAZ_21053;

// Back-compat export name used by other modules.
export const CAR = {
  mass: CAR_SPEC.mass,
  wheelbase: CAR_SPEC.wheelbase,
  frontAxle: CAR_SPEC.frontAxle,
  rearAxle: CAR_SPEC.rearAxle,
  maxSteer: CAR_SPEC.maxSteer,
  // legacy fields (unused by new physics but kept harmlessly)
  power: 52000,
  maxDriveForce: 6000,
  topSpeed: 42,
  brakeForce: CAR_SPEC.brakeForce,
  reverseForce: 4500,
  reverseTopSpeed: 8,
  cornerStiffnessFront: CAR_SPEC.cornerStiffnessFront,
  cornerStiffnessRear: CAR_SPEC.cornerStiffnessRear,
  handbrakeGrip: CAR_SPEC.handbrakeGrip,
  handbrakeStiffness: CAR_SPEC.handbrakeStiffness,
};

export function createCar(x: number, y: number, heading: number): CarState {
  return {
    x, y, heading,
    vx: 0, vy: 0, yawRate: 0,
    steer: 0, slip: 0, slide: 0,
    gLong: 0, gLat: 0,
    rpm: CAR_SPEC.idleRpm,
    gear: 1,
  };
}

export function resetCar(car: CarState, x: number, y: number, heading: number): void {
  car.x = x; car.y = y; car.heading = heading;
  car.vx = 0; car.vy = 0; car.yawRate = 0;
  car.steer = 0; car.slip = 0; car.slide = 0;
  car.gLong = 0; car.gLat = 0;
  car.rpm = CAR_SPEC.idleRpm;
  car.gear = 1;
}

const MAX_SUBSTEP = 1 / 140;

/** Advances the car. Handles any dt by splitting it into stable substeps. */
export function simulateCar(car: CarState, input: CarInput, surface: SurfaceGrip, dt: number): void {
  if (!(dt > 0)) return;
  dt = Math.min(dt, 0.1);
  const steps = Math.min(12, Math.max(1, Math.ceil(dt / MAX_SUBSTEP)));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) step(car, input, surface, h, CAR_SPEC);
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

function step(car: CarState, input: CarInput, surface: SurfaceGrip, dt: number, spec: CarSpec): void {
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

  let longForce = drive - dragForce - rolling;
  if (brake > 0) {
    const brakeDir = u >= 0 ? -1 : 1;
    longForce += brakeDir * brake;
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

  u += (longForce / spec.mass + v * car.yawRate) * dt;
  v += (lateralForce / spec.mass - u * car.yawRate) * dt;

  if (!input.handbrake) v *= Math.exp(-dt * 0.9);

  const maxYaw = (grip * 9.81 * 0.99) / Math.max(absU, 3);
  const yawCap = maxYaw * (input.handbrake ? 2.2 : 1);
  const yawDesired = clamp((u * Math.tan(car.steer)) / spec.wheelbase, -yawCap, yawCap);
  car.yawRate = damp(car.yawRate, yawDesired, input.handbrake ? 7 : 9.5, dt);

  car.gLong = ((u - u0) / dt - v * car.yawRate) / 9.81;
  car.gLat = ((v - v0) / dt + u * car.yawRate) / 9.81;

  // Kill jitter when almost stopped.
  if (speed < 0.35 && input.throttle === 0 && brakePedal === 0) {
    u = 0;
    v = 0;
    car.yawRate = 0;
    car.gLong = 0;
    car.gLat = 0;
    car.rpm = damp(car.rpm, spec.idleRpm, 5, dt);
    if (car.gear < 0) car.gear = 1;
  }
  if (brake > 0 && Math.sign(u) !== Math.sign(u + (longForce / spec.mass) * dt) && Math.abs(u) < 1.2) {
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
  const spec = CAR_SPEC;
  const rpmNorm = clamp((car.rpm - spec.idleRpm) / Math.max(1, spec.redlineRpm - spec.idleRpm), 0, 1);
  return { gear: car.gear < 0 ? 0 : car.gear, rpm: 0.2 + rpmNorm * 0.8 };
}
