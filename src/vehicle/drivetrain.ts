/**
 * Combustion drivetrain from Vehicle Fundamentals v1.6.4 (/drivetrain/*).
 * Produces drive torque and the driveline inertia felt at the wheels.
 */
import { clamp, clamp01, inverseLerp, lerp, moveTowards } from './mathx';
import type { EngineSettings, GearboxSettings } from './settings';

const RAD_PER_SEC_TO_RPM = 60 / (2 * Math.PI);

const CLUTCH_CLOSED_THROTTLE = 0.25;
const REV_UP_RATE = 11;
const CLUTCH_PULL_RATE = 900;
const COAST_RATE = 2600;
const IDLE_RETURN_RATE = 1800;
const CLUTCH_RELEASE_FACTOR = 1.25;
const LIMITER_BAND = 250;
/**
 * Intentional deviation from the spec's 1 m/s: the game lets you brake a
 * rollback with the throttle up to 3 m/s before engaging first gear.
 */
const DIRECTION_CHANGE_SPEED = 3;
const FULL_ENGINE_BRAKE_SHARE = 0.9;

export interface DriveInput {
  /** Signed throttle, -1 = reverse. */
  throttle: number;
  /** Mean angular velocity of the driven wheels, rad/s. */
  drivenWheelSpeed: number;
  /** Mean non-slipping road speed of the driven wheels, m/s. */
  drivenRollingSpeed: number;
  /** Direction of travel including sideways sliding, m/s. */
  travelSpeed: number;
  /** Signed forward speed for the speed limiter, m/s. */
  speedForward: number;
  grounded: boolean;
  driftIntent: number;
  dt: number;
}

export interface DriveOutput {
  torque: number;
  inertia: number;
}

export class Drive {
  gear = 1;
  rpm: number;
  shiftTimer = 0;
  isAtLimiter = false;

  private readonly engine: EngineSettings;
  private readonly gearbox: GearboxSettings;
  private readonly launchRpm: number;

  constructor(engine: EngineSettings, gearbox: GearboxSettings) {
    this.engine = engine;
    this.gearbox = gearbox;
    this.rpm = engine.idleRpm;
    this.launchRpm = lerp(engine.idleRpm, engine.maxRpm, engine.torqueCurve.peakTime());
  }

  reset(): void {
    this.gear = 1;
    this.rpm = this.engine.idleRpm;
    this.shiftTimer = 0;
    this.isAtLimiter = false;
  }

  private totalRatio(): number {
    const g = this.gearbox;
    return (this.gear < 0 ? -g.reverseRatio : g.ratios[clamp(this.gear, 1, g.ratios.length) - 1]) * g.finalDriveRatio;
  }

  private selectDirection(travelSpeed: number, throttle: number): void {
    if (throttle < -0.05 && travelSpeed < DIRECTION_CHANGE_SPEED) this.gear = -1;
    else if (throttle > 0.05 && travelSpeed > -DIRECTION_CHANGE_SPEED && this.gear < 0) this.gear = 1;
  }

  private shiftAutomatically(rollingSpeed: number, grounded: boolean, driftIntent: number, dt: number): void {
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    if (this.gear < 0 || !grounded || this.shiftTimer > 0) return;
    const ratio = this.totalRatio();
    const roadRpm = Math.abs(rollingSpeed * ratio) * RAD_PER_SEC_TO_RPM;
    const heldByLimiter = this.isAtLimiter && driftIntent <= 0 && roadRpm > this.engine.maxRpm - LIMITER_BAND;
    if (
      this.gear < this.gearbox.ratios.length &&
      (roadRpm > Math.min(this.gearbox.shiftUpRpm, this.engine.maxRpm) || heldByLimiter)
    ) {
      this.gear++;
      this.shiftTimer = this.gearbox.shiftDelay;
    } else if (roadRpm < this.gearbox.shiftDownRpm && this.gear > 1) {
      this.gear--;
      this.shiftTimer = this.gearbox.shiftDelay;
    }
  }

  simulate(input: DriveInput): DriveOutput {
    const e = this.engine;
    this.selectDirection(input.travelSpeed, input.throttle);
    this.shiftAutomatically(input.drivenRollingSpeed, input.grounded, input.driftIntent, input.dt);

    const ratio = this.totalRatio();
    const gearboxRpm = input.drivenWheelSpeed * ratio * RAD_PER_SEC_TO_RPM;
    const gearboxSpeed = Math.abs(gearboxRpm);
    const throttle = clamp01(input.throttle * Math.sign(ratio));
    this.rpm = clamp(this.rpm, e.idleRpm, e.maxRpm);
    this.isAtLimiter = false;

    let throttleTorque = e.torqueCurve.at(inverseLerp(e.idleRpm, e.maxRpm, this.rpm)) * e.maxTorque * throttle;
    const clutch = clamp01(throttle / CLUTCH_CLOSED_THROTTLE);
    const clutchReleaseRpm = e.idleRpm * CLUTCH_RELEASE_FACTOR;
    const engineBrake =
      e.engineBrakeCurve.at(inverseLerp(clutchReleaseRpm, e.maxRpm * FULL_ENGINE_BRAKE_SHARE, gearboxSpeed)) *
      e.engineBrakeTorque *
      Math.sign(gearboxRpm);

    if (throttle > 0 && clutch >= 1) {
      const wheelRpm = Math.abs(input.drivenWheelSpeed * ratio) * RAD_PER_SEC_TO_RPM;
      this.rpm = Math.max(wheelRpm, this.launchRpm);
      // The limiter only matters with a closed clutch; a slipping clutch must
      // not cut launch torque.
      if (wheelRpm > e.maxRpm - LIMITER_BAND) {
        this.isAtLimiter = true;
        throttleTorque *= inverseLerp(e.maxRpm, e.maxRpm - LIMITER_BAND, wheelRpm);
      }
    } else if (throttle > 0) {
      this.rpm += throttleTorque * REV_UP_RATE * input.dt;
      this.rpm = moveTowards(this.rpm, Math.max(gearboxSpeed, e.idleRpm), clutch * CLUTCH_PULL_RATE * input.dt);
    } else if (gearboxSpeed > e.idleRpm * CLUTCH_RELEASE_FACTOR) {
      this.rpm = moveTowards(this.rpm, gearboxSpeed, COAST_RATE * input.dt);
    } else {
      this.rpm = moveTowards(this.rpm, e.idleRpm, IDLE_RETURN_RATE * input.dt);
    }

    this.rpm = clamp(this.rpm, e.idleRpm, e.maxRpm);

    let torque = (throttleTorque * clutch - engineBrake) * ratio * e.efficiency;
    // Speed limit trims only torque pushing in the direction of travel.
    const limit = this.gearbox.speedLimit ?? 0;
    if (limit > 0 && torque * input.speedForward > 0) {
      const kmh = Math.abs(input.speedForward) * 3.6;
      torque *= inverseLerp(limit, limit - 2, kmh);
    }
    return {
      torque,
      inertia: e.inertia * ratio * ratio,
    };
  }
}

/** Split axle torque between wheels, including a limited-slip differential. */
export function splitAxleTorque(
  torque: number,
  limitedSlip: number,
  leftAngular: number,
  rightAngular: number,
  hasOwnSpin: boolean,
  diffType: 'open' | 'lsd' | 'welded',
): [number, number] {
  const left = torque * 0.5;
  const right = torque * 0.5;
  // Open always splits evenly. LSD couples the wheels only once one spins;
  // welded behaves like a fully locked clutch.
  if (diffType === 'open' || limitedSlip <= 0 || (diffType === 'lsd' && !hasOwnSpin)) return [left, right];
  const strength = diffType === 'welded' ? 1 : limitedSlip;
  const direction = torque >= 0 ? 1 : -1;
  const difference = (leftAngular - rightAngular) * direction;
  const transfer = strength * Math.abs(torque) * 0.5 * clamp(difference / 2, -1, 1);
  return [left - transfer * direction, right + transfer * direction];
}

