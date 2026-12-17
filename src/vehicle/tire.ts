/**
 * Tire model adapted from Vehicle Fundamentals v1.6.4 (/tire/*).
 *
 * Wheel state persists between steps: angular velocity, grip (with relaxation),
 * spin/lock/holding flags and the previous-step cornering grip used by ABS.
 * Forces are returned to the vehicle, which integrates the 2D rigid body.
 */
import { clamp, clamp01, lerp, moveTowards, signPos, Curve } from './mathx';
import type { TireSettings } from './settings';

const HALF_PI = Math.PI / 2;
const HOLD_SPEED = 0.4;
const MAX_COMBINED_SLIP_ANGLE = 1.5;
const MIN_CORNERING_BRAKE_SHARE = 0.2;
const SPIN_OVERLOAD = 1.25;
const MIN_SPIN_SPEED = 1;
const AIRBORNE_DRAG_TORQUE = 5;
const ROLLING_RESISTANCE_SPEED = 0.1;

export interface Vec3 {
  /** Forward. */
  x: number;
  /** Right. */
  y: number;
  /** Up. */
  z: number;
}

export interface TireForce {
  normal: number;
  longitudinal: number;
  lateral: number;
  slipRatio: number;
  slipAngle: number;
}

/** Inverse of the rising part of a grip curve, built once per tire. */
class SlipSearch {
  private static readonly STEPS = 10;
  private readonly peakSlip: number;
  private readonly grips: Float32Array;

  constructor(curve: Curve) {
    this.peakSlip = Math.max(0.01, curve.peakTime());
    this.grips = new Float32Array((1 << SlipSearch.STEPS) - 1);
    this.fill(curve, 0, 0, this.peakSlip);
  }

  slipAtGrip(grip: number): number {
    let low = 0;
    let high = this.peakSlip;
    let node = 0;
    for (let i = 0; i < SlipSearch.STEPS; i++) {
      const middle = (low + high) * 0.5;
      if (this.grips[node] < grip) {
        low = middle;
        node = 2 * node + 2;
      } else {
        high = middle;
        node = 2 * node + 1;
      }
    }
    return high;
  }

  private fill(curve: Curve, node: number, low: number, high: number): void {
    if (node >= this.grips.length) return;
    const middle = (low + high) * 0.5;
    this.grips[node] = curve.at(middle);
    this.fill(curve, 2 * node + 1, low, middle);
    this.fill(curve, 2 * node + 2, middle, high);
  }
}

export interface WheelAssists {
  /** ABS strength 0..1. */
  antiLock: number;
  /** Rear brake reduction while cornering, 0..1. */
  corneringBrakes: number;
  /** Drift grip blending on rear spinning wheels, 0..1. */
  driftGrip: number;
  /** Driver-requested drift, used to relax the friction circle. */
  driftIntent: number;
}

export interface WheelStepInput {
  /** Signed forward velocity at the contact patch, m/s. */
  forwardSpeed: number;
  /** Signed lateral (right) velocity at the contact patch, m/s. */
  sideSpeed: number;
  /** Vertical load on the wheel, N. */
  load: number;
  /** Suspension force along the contact normal, N. */
  suspensionForce: number;
  /** Contact normal in local coordinates (usually (0,0,1)). */
  normal: Vec3;
  /** Axle drive share (0 = not driven), used by the spin hysteresis. */
  driveShare: number;
  /** Drive torque on this wheel, N*m. */
  driveTorque: number;
  /** Brake torque from the pedal on this wheel, N*m. */
  brakeTorque: number;
  /** Handbrake torque on this wheel, N*m. */
  handbrakeTorque: number;
  /** Inertia added to this wheel by the driveline, kg*m^2. */
  drivelineInertia: number;
  /** Spin-friction brake torque, N*m. */
  spinBrake: number;
  grounded: boolean;
  assists: WheelAssists;
  dt: number;
}

export class TireWheel {
  readonly radius: number;
  readonly inertia: number;
  settings: TireSettings;

  angularVelocity = 0;
  shownAngularVelocity = 0;
  spinAngle = 0;

  /** Contact-patch forward speed from the last simulate() call. */
  forwardSpeed = 0;
  slipRatio = 0;
  slipAngle = 0;
  longitudinalGrip = 0;
  lateralGrip = 0;
  /** Lateral grip from before the friction circle — ABS reads it next step. */
  corneringGrip = 0;

  isRolling = true;
  isLocked = false;
  isSpinning = false;
  isHolding = false;
  isAntiLockActive = false;
  isAntiLocked = false;
  hasOwnSpin = false;
  /** Surface multiplier and added rolling loss under this wheel. */
  surfaceGrip = 1;
  surfaceRollingResistance = 0;
  /** Friction-circle overload recorded before scaling, consumed by traction control next step. */
  driveOverload = 0;

  private brakeTorqueApplied = 0;

  /** Brake torque left after ABS, for HUD diagnostics (handbrake included). */
  get appliedBrake(): number {
    return this.brakeTorqueApplied;
  }
  private longitudinalPeakSlip = 0.15;
  private lateralPeakSlip = Math.tan(6 * Math.PI / 180);
  private longitudinalPeakGrip = 1;
  private lateralPeakGrip = 1.05;
  private slipSearch: SlipSearch;

  constructor(settings: TireSettings, radius: number, wheelMass: number) {
    this.settings = settings;
    this.radius = Math.max(0.1, radius);
    this.inertia = 0.5 * wheelMass * this.radius * this.radius;
    this.slipSearch = new SlipSearch(settings.longitudinal);
    this.recomputePeaks();
  }

  /** Change ground properties without allocating curves or rebuilding search tables. */
  setSurface(grip: number, rollingResistance = 0): void {
    const factor = Number.isFinite(grip) ? Math.max(0, grip) : 1;
    const rolling = Number.isFinite(rollingResistance) ? Math.max(0, rollingResistance) : 0;
    if (factor === this.surfaceGrip && rolling === this.surfaceRollingResistance) return;
    this.surfaceGrip = factor;
    this.surfaceRollingResistance = rolling;
    this.recomputePeaks();
  }

  private recomputePeaks(): void {
    this.longitudinalPeakSlip = Math.max(0.01, this.settings.longitudinal.peakTime());
    const peakAngle = this.settings.lateral.peakTime() * HALF_PI;
    this.lateralPeakSlip = Math.tan(Math.max(peakAngle, 0.5 * Math.PI / 180));
    this.longitudinalPeakGrip = this.settings.longitudinal.peakValue() * this.surfaceGrip;
    this.lateralPeakGrip = this.settings.lateral.peakValue() * this.surfaceGrip;
  }

  get lateralPeak(): number { return this.lateralPeakGrip; }

  /** Reset all transient state (teleport / respawn). */
  reset(forwardSpeed = 0): void {
    this.angularVelocity = forwardSpeed / this.radius;
    this.shownAngularVelocity = this.angularVelocity;
    this.spinAngle = 0;
    this.slipRatio = 0;
    this.slipAngle = 0;
    this.longitudinalGrip = 0;
    this.lateralGrip = 0;
    this.corneringGrip = 0;
    this.isRolling = true;
    this.isLocked = false;
    this.isSpinning = false;
    this.isHolding = false;
    this.isAntiLockActive = false;
    this.isAntiLocked = false;
    this.hasOwnSpin = false;
  }

  peakTorque(load: number): number {
    return this.longitudinalPeakGrip * load * this.radius;
  }

  private updateSpinning(slipSpeed: number, forwardSpeedAbs: number, driveTorque: number, load: number): void {
    const torque = Math.abs(driveTorque);
    const peakTorque = this.peakTorque(load);
    const isOverloaded = torque > SPIN_OVERLOAD * peakTorque;
    const isLoose =
      this.hasOwnSpin &&
      this.driveShareThisStep > 0 &&
      (torque > peakTorque ||
        Math.abs(slipSpeed) > Math.max(this.longitudinalPeakSlip * forwardSpeedAbs, MIN_SPIN_SPEED));
    this.isSpinning = isOverloaded || isLoose;
  }

  private combineSlip(slipAngle: number, longitudinalSlip: number): [number, number] {
    const lateralSlip = Math.tan(Math.min(slipAngle, MAX_COMBINED_SLIP_ANGLE));
    const slip = Math.hypot(longitudinalSlip, lateralSlip);
    if (slip === 0) return [this.longitudinalGrip, this.lateralGrip];
    const lon = longitudinalSlip / this.longitudinalPeakSlip;
    const lat = lateralSlip / this.lateralPeakSlip;
    const combined = Math.hypot(lon, lat);
    const combinedSlipAngle = Math.atan(combined * this.lateralPeakSlip);
    return [
      this.settings.longitudinal.at(combined * this.longitudinalPeakSlip) * (longitudinalSlip / slip),
      this.settings.lateral.at(combinedSlipAngle / HALF_PI) * (lateralSlip / slip),
    ];
  }

  private updateGrip(
    forwardSpeed: number,
    sideSpeed: number,
    load: number,
    driveTorque: number,
    driftGrip: number,
    dt: number,
  ): void {
    const tire = this.settings;
    const forwardSpeedAbs = Math.abs(forwardSpeed);
    const slipSpeed = this.angularVelocity * this.radius - forwardSpeed;
    this.slipRatio = forwardSpeedAbs > 0 ? clamp(slipSpeed / forwardSpeedAbs, -1, 1) : Math.sign(slipSpeed);
    this.slipAngle = Math.atan2(Math.abs(sideSpeed), forwardSpeedAbs);

    this.isHolding = this.brakeTorqueApplied > 0 && forwardSpeedAbs < HOLD_SPEED;
    this.isLocked = this.brakeTorqueApplied > 0 && this.angularVelocity === 0 && !this.isAntiLocked;
    this.updateSpinning(slipSpeed, forwardSpeedAbs, driveTorque, load);
    this.isRolling = !this.isHolding && !this.isLocked && !this.isSpinning;

    const gripSlip = this.isRolling
      ? this.isAntiLockActive
        ? this.longitudinalPeakSlip
        : Math.min(Math.abs(this.slipRatio), this.longitudinalPeakSlip)
      : Math.abs(this.slipRatio);
    let longTarget = tire.longitudinal.at(gripSlip);
    let latTarget = tire.lateral.at(this.slipAngle / HALF_PI);

    const rollingLateral = latTarget;
    if (!this.isHolding && (this.isLocked || this.isSpinning)) {
      const longitudinalSlip =
        this.isSpinning && forwardSpeedAbs > 0
          ? Math.abs(slipSpeed) / forwardSpeedAbs
          : Math.abs(this.slipRatio);
      [longTarget, latTarget] = this.combineSlip(this.slipAngle, longitudinalSlip);
      if (this.isSpinning && !this.isLocked) latTarget = lerp(latTarget, rollingLateral, driftGrip);
    }

    longTarget *= this.surfaceGrip * Math.sign(this.slipRatio);
    latTarget *= this.surfaceGrip * -Math.sign(sideSpeed);
    if (this.isHolding) longTarget = -Math.sign(forwardSpeed) * this.surfaceGrip;

    this.longitudinalGrip = lerp(
      this.longitudinalGrip,
      longTarget,
      (Math.abs(slipSpeed) * dt) / Math.max(1e-4, tire.longitudinalRelaxationLength),
    );
    this.lateralGrip = lerp(
      this.lateralGrip,
      latTarget,
      (Math.abs(sideSpeed) * dt) / Math.max(1e-4, tire.lateralRelaxationLength),
    );
  }

  private limitByWheelTorque(dt: number, load: number): void {
    if (this.isHolding) return;
    const inertia = this.isSpinning ? this.inertia + this.drivelineInertiaThisStep : this.inertia;
    const omegaRoad = this.forwardSpeedThisStep / this.radius;
    const wheelTorque = Math.max(
      inertia * (Math.abs(this.angularVelocity - omegaRoad) / Math.max(1e-5, dt)),
      this.brakeTorqueApplied,
    );
    const maxGrip = load > 0 ? wheelTorque / this.radius / load : 0;
    this.longitudinalGrip = clamp(this.longitudinalGrip, -maxGrip, maxGrip);
  }

  private applyFrictionCircle(driftIntent: number): void {
    this.corneringGrip = this.lateralGrip;
    this.driveOverload = 0;
    if (this.isRolling) {
      const longitudinal = this.longitudinalGrip / Math.max(1e-6, this.longitudinalPeakGrip);
      const lateral = this.lateralGrip / Math.max(1e-6, this.lateralPeakGrip);
      const combined = Math.hypot(longitudinal, lateral);
      if (this.driveTorqueThisStep * this.forwardSpeedThisStep > 0) this.driveOverload = combined;
      if (combined > 1) {
        const share = this.isAntiLocked ? 1 / combined : lerp(1 / combined, 1, driftIntent);
        this.longitudinalGrip *= share;
        this.lateralGrip *= share;
      }
    }
    if (this.isRolling) {
      this.slipRatio = this.slipSearch.slipAtGrip(
        Math.abs(this.longitudinalGrip) / Math.max(1e-6, this.surfaceGrip),
      ) * Math.sign(this.longitudinalGrip);
    }
  }

  private drivelineInertiaThisStep = 0;
  private forwardSpeedThisStep = 0;
  private driveShareThisStep = 0;
  private driveTorqueThisStep = 0;

  /** Advance tire forces and wheel spin. Returns the force to apply at the contact. */
  simulate(input: WheelStepInput): TireForce {
    const {
      forwardSpeed,
      sideSpeed,
      load,
      suspensionForce,
      normal,
      driveShare,
      driveTorque,
      brakeTorque,
      handbrakeTorque,
      drivelineInertia,
      spinBrake,
      grounded,
      assists,
      dt,
    } = input;

    this.drivelineInertiaThisStep = drivelineInertia;
    this.forwardSpeedThisStep = forwardSpeed;
    this.driveShareThisStep = driveShare;
    this.driveTorqueThisStep = driveTorque;
    this.driveOverload = 0;
    this.forwardSpeed = forwardSpeed;

    // ABS is applied before tire forces, using last step's cornering grip.
    this.isAntiLockActive = false;
    let isWithinPeak = false;
    let effectiveBrake = brakeTorque;
    let effectiveDrive = driveTorque;
    if (assists.antiLock > 0 && grounded) {
      const lateral = Math.min(Math.abs(this.corneringGrip) / this.lateralPeakGrip, 1);
      const share = Math.max(Math.sqrt(1 - lateral * lateral), MIN_CORNERING_BRAKE_SHARE);
      const peak = this.peakTorque(load) * lerp(1, share, assists.corneringBrakes);
      const limited = lerp(effectiveBrake, Math.min(effectiveBrake, peak), clamp01(assists.antiLock));
      this.isAntiLockActive = limited < effectiveBrake && Math.abs(forwardSpeed) >= HOLD_SPEED;
      isWithinPeak = limited <= peak;
      effectiveBrake = limited;
      if (this.isAntiLockActive && effectiveDrive * forwardSpeed < 0) {
        effectiveDrive = lerp(effectiveDrive, 0, clamp01(assists.antiLock));
      }
    }
    this.isAntiLocked = isWithinPeak && effectiveBrake > 0 && effectiveBrake >= handbrakeTorque;
    this.brakeTorqueApplied = Math.max(effectiveBrake, handbrakeTorque);

    if (grounded && load > 0) {
      this.updateGrip(forwardSpeed, sideSpeed, load, effectiveDrive, assists.driftGrip, dt);
      this.limitByWheelTorque(dt, load);
      this.applyFrictionCircle(assists.driftIntent);
    } else {
      this.longitudinalGrip = 0;
      this.lateralGrip = 0;
      this.corneringGrip = 0;
      this.slipRatio = 0;
      this.slipAngle = 0;
      this.isRolling = false;
      this.isLocked = false;
      this.isSpinning = false;
      this.isHolding = false;
    }

    const rollingResistance = grounded && load > 0
      ? -(this.settings.rollingResistance + this.surfaceRollingResistance) * load * clamp(forwardSpeed / ROLLING_RESISTANCE_SPEED, -1, 1)
      : 0;
    const normalForce = grounded ? suspensionForce * Math.max(0, normal.z) : 0;
    const force: TireForce = {
      normal: normalForce,
      longitudinal: this.longitudinalGrip * load + rollingResistance,
      lateral: this.lateralGrip * load,
      slipRatio: this.slipRatio,
      slipAngle: this.slipAngle,
    };

    // Wheel spin: force uses the previous angular velocity, spin is updated after.
    if (grounded && !this.isSpinning) {
      this.angularVelocity = forwardSpeed / this.radius + (effectiveDrive / this.inertia) * dt;
    } else if (grounded) {
      const inertia = this.inertia + drivelineInertia;
      const start = this.hasOwnSpin ? this.angularVelocity : this.shownAngularVelocity;
      this.angularVelocity =
        start + ((effectiveDrive - this.longitudinalGrip * load * this.radius) / Math.max(1e-5, inertia)) * dt;
      this.angularVelocity = moveTowards(
        this.angularVelocity,
        forwardSpeed / this.radius,
        (spinBrake / Math.max(1e-5, inertia)) * dt,
      );
    } else {
      // Airborne: throttle still spins the wheel up, drag uses full inertia.
      const inertia = this.inertia + drivelineInertia;
      this.angularVelocity += (effectiveDrive / Math.max(1e-5, inertia)) * dt;
      this.angularVelocity = moveTowards(
        this.angularVelocity,
        0,
        (AIRBORNE_DRAG_TORQUE / Math.max(1e-5, inertia)) * dt,
      );
    }
    this.hasOwnSpin = !grounded || this.isSpinning;

    // Brake is applied last: it can never make the wheel spin backwards.
    this.angularVelocity = moveTowards(
      this.angularVelocity,
      0,
      (this.brakeTorqueApplied /
        Math.max(1e-5, this.hasOwnSpin ? this.inertia + drivelineInertia : this.inertia)) *
        dt,
    );
    if (this.brakeTorqueApplied > 0 && Math.abs(this.angularVelocity) < 1e-6) this.angularVelocity = 0;

    this.shownAngularVelocity = this.isRolling
      ? (forwardSpeed + this.slipRatio * Math.abs(forwardSpeed)) / this.radius
      : this.angularVelocity;
    this.spinAngle += this.shownAngularVelocity * dt;

    return force;
  }
}

