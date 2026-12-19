/**
 * Driving assists adapted from Vehicle Fundamentals v1.6.4 (/assists/*).
 *
 * Core rule: an assist may only take something away (steer, torque, brake),
 * never steer, accelerate or brake on its own.
 */
import { clamp, clamp01, fade, inverseLerp, lerp, moveTowards, signPos } from './mathx';
import type { AssistSettings } from './settings';

/** Per-assist switches. The master switch stays off until the UI enables it. */
export const assistToggles = {
  enabled: false,
  steering: true,
  traction: true,
  drift: true,
  brakes: true,
  /** Extra yaw kick for reversing with full lock (not part of the tire model). */
  reverseSpin: true,
  /** Straight-running yaw damping and the 6 rad/s yaw-rate cap. */
  yawStability: true,
};

/** Tunable assist parameters exposed to the UI. */
export const assistParams = { steeringReach: 0.7, tractionSlipStart: 0.15 };

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const MIN_REACH = 0.5;
const MAX_REACH = 1.2;
const REAR_GRIP = 0.5;
const REAR_SLIDING = 1.1;
const REACH_GROWTH = 1.5;
const REACH_DECAY = 0.5;
const REACH_BACK = 1.5;
const MIN_LEAD_SPEED = 3;
const REVERSE_FADE_START = 1;
const REVERSE_FADE_END = 3;
const SIDEWAYS_START_ANGLE = 75;
const SIDEWAYS_ANGLE = 90;

const DRIFT_RISE = 3.3;
const DRIFT_FALL = 1;
const CONTROL_MIN_SLIDE = 20;
const HOLD_MIN_SLIDE = 8;
const CONTROL_THROTTLE = 0.3;
const LIFT_THROTTLE = 0.15;
const COUNTER_MEMORY = 1.5;
const SPINNING_ANGLE = 75;
const BACKWARDS_ANGLE = 90;
const TRACTION_SLIP_FULL = 0.6;
const TRACTION_CUT_RATE = 8;
const TRACTION_RECOVER_RATE = 3;
const TRACTION_BRAKE_BUILD = 5;
const TRACTION_BRAKE_RELEASE = 3;

/**
 * Master switch for every driving aid (steering, traction, ABS, drift) and for
 * the yaw stabiliser in Vehicle. Disabled by default so the raw physics can be
 * evaluated; call setAssistsEnabled(true) to restore the tuned behaviour.
 */
export let assistsEnabled = false;

export function setAssistsEnabled(enabled: boolean): void {
  assistToggles.enabled = enabled;
  assistsEnabled = enabled;
}

/** Effective assist strengths: settings scaled by their switches and master. */
function strengthsOf(settings: AssistSettings) {
  return {
    steering: assistToggles.enabled && assistToggles.steering ? clamp01(settings.steering) : 0,
    traction: assistToggles.enabled && assistToggles.traction ? clamp01(settings.traction) : 0,
    drift: assistToggles.enabled && assistToggles.drift ? clamp01(settings.drift) : 0,
    brakes: assistToggles.enabled && assistToggles.brakes ? clamp01(settings.brakes) : 0,
  };
}

export interface AssistInput {
  steer: number;
  /** Signed throttle: -1 = reverse. */
  throttle: number;
  brake: number;
  handbrake: number;
  burnout: number;
  /** Slide angle of the body and of the rear axle, radians (non-negative). */
  slideAngle: number;
  rearSlideAngle: number;
  /** Change of slide angle, rad/s. */
  slideRate: number;
  forwardSpeed: number;
  /** Speed along the direction of travel: a slide with the tail out counts forwards. */
  travelSpeed: number;
  lateralSpeed: number;
  yawRate: number;
  speedSquared: number;
  minTurnRadius: number;
  /** Lowest lateral grip under any wheel (min-µ surface). */
  lateralPeakGrip: number;
  /** Roll-over threshold in g; Infinity when grip gives out first. */
  rollGrip: number;
  /** Largest driven-wheel slip ratio in the drive direction from the previous step. */
  drivenSlip: number;
  /** Largest driven-wheel friction-circle share from the previous step. */
  drivenOverload: number;
  dt: number;
}

export interface AssistOutput {
  steer: number;
  handbrake: number;
  driftIntent: number;
  /** How much the driver shows they hold a slide, 0..1. */
  driftControl: number;
  /** Torque multiplier for the rear axle during a drift. */
  driftDrive: number;
  tractionScale: number;
  tractionBrakeLevel: number;
  /** How far the traction brake lets go for a slide (rear axle). */
  tractionBrakeRelease: number;
  counterSteer: number;
  /** Rear slip as a share of the tire's peak slip angle. */
  rearSlip: number;
  slideAngle: number;
  slideRate: number;
  rearSlideAngle: number;
  /** Effective strengths after applying the toggles and the master switch. */
  steering: number;
  traction: number;
  drift: number;
  brakes: number;
  /** Per-axle values for the wheel model. */
  antiLock: number;
  corneringBrakes: number;
  driftGrip: number;
  driftIntentForWheel: number;
  /** Diagnostics. */
  gripSteer: number;
  reach: number;
  rollGrip: number;
  sidewaysFade: number;
}

/** Mutable assist state; must live as long as the vehicle. */
export class AssistState {
  driftIntent = 0;
  driftControl = 0;
  counterSteerSide = 0;
  rearCounterSteered = 0;
  tractionScale = 1;
  tractionBrakeLevel = 0;
  previousSlideAngle = 0;
  reach = assistParams.steeringReach;
  handbrakeHeld = 0;

  reset(): void {
    this.driftIntent = 0;
    this.driftControl = 0;
    this.counterSteerSide = 0;
    this.rearCounterSteered = 0;
    this.tractionScale = 1;
    this.tractionBrakeLevel = 0;
    this.previousSlideAngle = 0;
    this.reach = assistParams.steeringReach;
    this.handbrakeHeld = 0;
  }

  /**
   * 1.6.1 reach: the rear's spare grip sets the room. Up to half the peak slip
   * angle the reach may grow to 1.2; by 1.1 times the peak it shrinks to 0.5.
   */
  private updateReach(steer: number, gripSteer: number, rearSlip: number, dt: number): void {
    const room = lerp(MAX_REACH, MIN_REACH, inverseLerp(REAR_GRIP, REAR_SLIDING, rearSlip));
    const asksMore = Math.abs(steer) > this.reach * gripSteer;
    const target = asksMore ? room : assistParams.steeringReach;
    const rate = target > this.reach ? REACH_GROWTH : room < this.reach ? REACH_BACK : REACH_DECAY;
    const minReach = Math.min(assistParams.steeringReach, MIN_REACH);
    this.reach = clamp(moveTowards(this.reach, target, rate * dt), minReach, MAX_REACH);
  }

  update(input: AssistInput, settings: AssistSettings): AssistOutput {
    // The master toggle may be set directly by the UI; keep the legacy export
    // in sync so every reader sees the same master state.
    assistsEnabled = assistToggles.enabled;
    const strength = strengthsOf(settings);
    const peakSlipAngle = Math.atan(Math.tan(6 * DEG_TO_RAD));
    const rearSlip = input.rearSlideAngle / peakSlipAngle;

    if (!assistsEnabled) {
      return {
        steer: input.steer,
        handbrake: input.handbrake,
        driftIntent: 0,
        driftControl: 0,
        driftDrive: 1,
        tractionScale: 1,
        tractionBrakeLevel: 0,
        tractionBrakeRelease: 0,
        counterSteer: 0,
        rearSlip,
        slideAngle: input.slideAngle,
        slideRate: input.slideRate,
        rearSlideAngle: input.rearSlideAngle,
        steering: 0,
        traction: 0,
        drift: 0,
        brakes: 0,
        antiLock: 0,
        corneringBrakes: 0,
        driftGrip: 0,
        driftIntentForWheel: 0,
        gripSteer: 0,
        reach: this.reach,
        rollGrip: input.rollGrip,
        sidewaysFade: 0,
      };
    }

    const dt = input.dt;

    // Requested drift: handbrake or burnout at low speed.
    const burnoutSlide = input.burnout > 0 && input.speedSquared < (10 / 3.6) ** 2 ? 1 : 0;
    const request = Math.max(input.handbrake, burnoutSlide);
    if (request > 0) {
      this.driftIntent = moveTowards(this.driftIntent, 1, DRIFT_RISE * request * dt);
    } else if (!(input.speedSquared > 1 && input.rearSlideAngle >= peakSlipAngle)) {
      this.driftIntent = moveTowards(this.driftIntent, 0, DRIFT_FALL * dt);
    }

    // Drift control needs sustained rear slip and the driver steering into it.
    const minSlide = lerp(CONTROL_MIN_SLIDE, HOLD_MIN_SLIDE, this.driftIntent * strength.drift) * DEG_TO_RAD;
    const isSliding = input.speedSquared > 1 && input.rearSlideAngle >= minSlide;
    const towardsSlide = input.steer * signPos(input.lateralSpeed) * signPos(input.forwardSpeed);
    const backsOff =
      input.brake > 0.1 || Math.abs(input.throttle) < LIFT_THROTTLE || (towardsSlide < -0.5 && input.slideRate > 0);
    if (!isSliding || backsOff) {
      this.driftControl = moveTowards(this.driftControl, 0, 4 * dt);
    } else if (towardsSlide > 0.5 && Math.abs(input.throttle) >= CONTROL_THROTTLE) {
      const rate = this.driftIntent > 0.5 ? DRIFT_RISE : 1;
      this.driftControl = moveTowards(this.driftControl, 1, rate * dt);
    }

    // Counter-steer detection on the rear axle. It only counts when the
    // driver actually steers into the slide — ordinary cornering must not
    // switch the steering assist off.
    const steeringIntoSlide = input.steer * signPos(input.lateralSpeed) > 0;
    const rearShare = steeringIntoSlide
      ? inverseLerp(0.1, 0.5, input.rearSlideAngle)
      : 0;
    if (rearShare > 0) this.counterSteerSide = signPos(input.steer);
    this.rearCounterSteered = Math.max(
      rearShare,
      moveTowards(this.rearCounterSteered, 0, dt / COUNTER_MEMORY),
    );
    const travelAngle = Math.atan2(Math.abs(input.lateralSpeed), input.forwardSpeed) * RAD_TO_DEG;
    const counterSteer =
      input.steer * this.counterSteerSide > 0
        ? this.rearCounterSteered *
          inverseLerp(BACKWARDS_ANGLE * DEG_TO_RAD, SPINNING_ANGLE * DEG_TO_RAD, travelAngle * DEG_TO_RAD)
        : 0;

    // Steering assist: grip limit, rear-slip reach, lead and roll-over limit.
    const speedSquared = Math.max(1, input.speedSquared);
    // Braking unloads the rear axle. Without trimming the requested steer the
    // front axle builds more yaw moment than the rear can oppose, and the car
    // spins even under a light trail brake.
    const brakingGrip = 1 - 0.45 * clamp01(input.brake);
    const gripSteer = ((input.lateralPeakGrip * 9.81 * input.minTurnRadius) / speedSquared) * brakingGrip;
    this.updateReach(input.steer, gripSteer, rearSlip, dt);

    const maxSteer = this.reach * gripSteer;
    let limited = clamp(input.steer, -maxSteer, maxSteer);
    if (input.forwardSpeed > MIN_LEAD_SPEED) {
      const yawSteer = (input.yawRate * input.minTurnRadius) / input.forwardSpeed;
      const led = limited + 2 * (limited - yawSteer);
      limited = input.steer > 0 ? clamp(led, 0, input.steer) : clamp(led, input.steer, 0);
    }
    limited = fade(limited, input.steer, clamp01(counterSteer));
    limited = fade(limited, input.steer, this.driftIntent);
    const rollSteer = (input.rollGrip * 9.81 * input.minTurnRadius) / speedSquared;
    limited = clamp(limited, -rollSteer, rollSteer);
    const reverseFade = input.travelSpeed < 0
      ? inverseLerp(-REVERSE_FADE_END, -REVERSE_FADE_START, input.travelSpeed)
      : 1;
    limited = fade(input.steer, limited, reverseFade);
    const sidewaysFade = inverseLerp(SIDEWAYS_START_ANGLE * DEG_TO_RAD, SIDEWAYS_ANGLE * DEG_TO_RAD, input.slideAngle);
    limited = fade(limited, input.steer, sidewaysFade);
    const steer = fade(input.steer, limited, strength.steering);

    // Traction control cuts only the pushing part of drive torque.
    const spin = input.forwardSpeed !== 0 ? Math.max(0, input.drivenSlip) : 0;
    const slipScale = 1 - inverseLerp(assistParams.tractionSlipStart, TRACTION_SLIP_FULL, spin);
    const overloadScale = 1 - inverseLerp(1.1, 1.6, input.drivenOverload);
    const targetScale = fade(Math.min(slipScale, overloadScale), this.driftControl, this.driftIntent);
    this.tractionScale = moveTowards(
      this.tractionScale,
      targetScale,
      (targetScale < this.tractionScale ? TRACTION_CUT_RATE : TRACTION_RECOVER_RATE) * dt,
    );
    const brakeTarget = spin > assistParams.tractionSlipStart ? 1 : 0;
    this.tractionBrakeLevel = moveTowards(
      this.tractionBrakeLevel,
      brakeTarget,
      (brakeTarget > this.tractionBrakeLevel ? TRACTION_BRAKE_BUILD : TRACTION_BRAKE_RELEASE) * dt,
    );

    // Handbrake assist: fade it out when the car is already sliding enough.
    let handbrake = input.handbrake;
    if (handbrake > 0) this.handbrakeHeld += dt;
    else this.handbrakeHeld = 0;
    if (handbrake > 0 && strength.drift > 0) {
      const pullSpeed = Math.abs(input.forwardSpeed);
      const pullStrength =
        inverseLerp(50 / 3.6, 80 / 3.6, pullSpeed) *
        (1 - inverseLerp(0.8, 1.5, this.handbrakeHeld)) *
        strength.drift;
      const angle = input.slideAngle + 0.2 * Math.max(0, input.slideRate);
      handbrake *= fade(
        1,
        1 - inverseLerp(20 * DEG_TO_RAD, 30 * DEG_TO_RAD, angle),
        pullStrength,
      );
      if (input.rollGrip < 1.2) {
        const lateral = (Math.abs(input.yawRate) * Math.sqrt(speedSquared)) / (input.rollGrip * 9.81);
        handbrake *= fade(1, 1 - inverseLerp(0.6, 1, lateral), strength.steering);
      }
    }

    // Drift drive: reduce power past the target slide angle.
    const slide = input.slideAngle + 0.15 * Math.max(0, input.slideRate);
    const control = this.driftControl * strength.drift;
    const from = lerp(45, 50, control) * DEG_TO_RAD;
    const to = lerp(60, 70, control) * DEG_TO_RAD;
    let share = lerp(1, lerp(0.2, 0.35, control), inverseLerp(from, to, slide));
    share = fade(1, share, Math.abs(input.steer) * counterSteer);
    const driftDrive = strength.drift > 0 && input.throttle !== 0 ? fade(1, share, strength.drift) : 1;

    this.previousSlideAngle = input.slideAngle;

    return {
      steer,
      handbrake,
      driftIntent: this.driftIntent,
      driftControl: this.driftControl,
      driftDrive,
      tractionScale: this.tractionScale,
      tractionBrakeLevel: this.tractionBrakeLevel,
      tractionBrakeRelease: this.driftIntent,
      counterSteer,
      rearSlip,
      slideAngle: input.slideAngle,
      slideRate: input.slideRate,
      rearSlideAngle: input.rearSlideAngle,
      steering: strength.steering,
      traction: strength.traction,
      drift: strength.drift,
      brakes: strength.brakes,
      antiLock: strength.brakes,
      corneringBrakes: (1 - this.driftIntent) * strength.brakes,
      driftGrip: this.driftControl * strength.drift,
      driftIntentForWheel: this.driftIntent,
      gripSteer,
      reach: this.reach,
      rollGrip: input.rollGrip,
      sidewaysFade,
    };
  }
}

/**
 * Keyboard pedal ramps. Steering is deliberately not ramped. An analog
 * gamepad trigger sets `rampThrottle`/`rampBrake` to false and passes the
 * pedal value straight through, as required by the spec's input layer.
 */
export function applyPedalRamps(
  rawThrottle: number,
  rawBrake: number,
  speed: number,
  driftIntent: number,
  dt: number,
  state: { throttleLimit: number; throttleApplied: number; brakeApplied: number },
  driveOverload = 0,
  rampThrottle = true,
  rampBrake = true,
): { throttle: number; brake: number } {
  let throttle: number;
  if (!rampThrottle) {
    state.throttleApplied = Math.abs(rawThrottle);
    state.throttleLimit = 1;
    throttle = rawThrottle;
  } else {
    // The ramp learns the weakest driven-wheel demand from the last tire step.
    // It backs off above the peak and recovers slowly once the tires regain grip.
    const overloadTarget = driveOverload > 1 ? clamp01(1 / driveOverload) : 1;
    const throttleLimitRate = overloadTarget < state.throttleLimit ? TRACTION_CUT_RATE : 5;
    state.throttleLimit = moveTowards(state.throttleLimit, overloadTarget, throttleLimitRate * dt);
    const buildTime = speed < 30 / 3.6 ? 0.6 : lerp(0.6, 1.6, clamp01((speed - 30 / 3.6) / (50 / 3.6)));
    // The ramp is a *time*, not a permanent throttle scale: holding the pedal
    // must eventually reach 100% even at high speed.
    // Release immediately; only the build-up is ramped.
    state.throttleApplied = Math.abs(rawThrottle) < state.throttleApplied
      ? Math.abs(rawThrottle)
      : moveTowards(state.throttleApplied, Math.abs(rawThrottle), dt / Math.max(0.05, buildTime));
    let ramped = Math.min(state.throttleApplied, state.throttleLimit);
    ramped = lerp(ramped, Math.abs(rawThrottle), driftIntent);
    if (Math.abs(rawThrottle) < 0.05) {
      state.throttleLimit = Math.max(0.15, state.throttleLimit);
    }
    throttle = ramped * signPos(rawThrottle);
  }

  let brake: number;
  if (!rampBrake) {
    state.brakeApplied = clamp01(rawBrake);
    brake = state.brakeApplied;
  } else {
    state.brakeApplied = clamp01(rawBrake) < state.brakeApplied
      ? clamp01(rawBrake)
      : moveTowards(state.brakeApplied, clamp01(rawBrake), speed < 2 ? 1 : dt / 0.3);
    brake = state.brakeApplied;
  }
  return { throttle, brake };
}
