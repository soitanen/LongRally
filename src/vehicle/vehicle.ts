/**
 * Raycast-style vehicle assembled from the Vehicle Fundamentals v1.6.4
 * specification (/together/update-order/), adapted to the game's flat 2D
 * world: `terrainHeightAt()` replaces the downward ray and contact forces are
 * integrated directly instead of through an external rigid-body engine.
 */
import type { CarInput, CarState, SurfaceGrip } from '../physics';
import type { VehicleSettings, AxleSettings } from './settings';
import { clamp, clamp01, fade, inverseLerp, lerp, moveTowards, signPos, wrapAngle } from './mathx';
import { TireWheel, type TireForce, type Vec3 } from './tire';
import { AssistState, applyPedalRamps, assistToggles, type AssistOutput } from './assists';
import { Drive, splitAxleTorque } from './drivetrain';

/** Fixed step used by the spec (50 Hz). Rendering keeps its own frame rate. */
export const VEHICLE_STEP = 1 / 50;

export interface GroundSample {
  height: number;
  /** d(height)/dx and d(height)/dy at the sample point. */
  gx: number;
  gy: number;
}

export type GroundQuery = (x: number, y: number) => GroundSample;

interface WheelEntry {
  wheel: TireWheel;
  axle: AxleSettings;
  axleIndex: number;
  /** -1 = left, +1 = right. */
  side: number;
  localX: number;
  localY: number;
  steerAngle: number;
  force: TireForce;
  load: number;
  /** Spring compression this step, metres. */
  compression: number;
  /** Static spring preload for this corner, N (level ride with shifted CoM). */
  preload: number;
  /** Force from spring + damper + anti-roll, N. */
  suspensionForce: number;
  /** Terrain sample directly below the wheel. */
  groundSample: GroundSample;
  worldX: number;
  worldY: number;
  grounded: boolean;
}

export interface VehicleSnapshot {
  x: number;
  y: number;
  heading: number;
  vx: number;
  vy: number;
  yawRate: number;
  z: number;
  vz: number;
  pitch: number;
  roll: number;
  pitchRate: number;
  rollRate: number;
  steer: number;
  slip: number;
  slide: number;
  gLong: number;
  gLat: number;
  rpm: number;
  gear: number;
}

const AIR_DENSITY = 1.225;
const GRAVITY = 9.81;
const DEG_TO_RAD = Math.PI / 180;
/** Tire peak slip angle, ≈6° — the window half-width of the wheel limit. */
const PEAK_SLIP_ANGLE = Math.atan(Math.tan(6 * DEG_TO_RAD));
const STEER_LIMIT_START_SPEED = 1; // m/s at the wheel mount
const STEER_LIMIT_FULL_SPEED = 3;
const SIDEWAYS_START_ANGLE = 75 * DEG_TO_RAD;
const SIDEWAYS_ANGLE = 90 * DEG_TO_RAD;
const COUNTER_STEER_LEAD = 0.1; // s, window closes ahead of a returning slide
/** Counter-steer is free: widen the window by up to 90° with the counter-steer share. */
const COUNTER_STEER_WINDOW = 90 * DEG_TO_RAD;
const HOLD_SLIDE_ANGLE = 40 * DEG_TO_RAD;
const HOLD_GAIN = 1.5;
const HOLD_LOOK_AHEAD = 0.1; // s
const LIFT_THROTTLE = 0.15;
const CONTROL_THROTTLE = 0.3;
const SLIDE_SPEED = 2; // m/s: slower it is a reverse or a roll
const BACKWARDS_TOLERANCE = 0.577; // tan 30°: further off axis it is a slide
const TRACTION_BRAKE_BUILD = 5;
const TRACTION_BRAKE_RELEASE = 3;
const TRACTION_BRAKE_READY_SHARE = 0.9;
const SPIN_STOP_TIME = 0.2; // s
const SPIN_OVERLOAD = 1.25;

export class Vehicle {
  readonly settings: VehicleSettings;
  private readonly ground: GroundQuery;
  private readonly wheels: WheelEntry[] = [];
  private readonly wheelsByAxle: WheelEntry[][] = [];
  private readonly drive: Drive;
  private readonly assists = new AssistState();
  /** Per-axle traction brake pressure (0..1), built and released like brake pressure. */
  private readonly tractionBrakeLevels: number[] = [];
  /** Slope used by the 2D ground query; set by the physics facade per step. */
  readonly groundState: { value: number; heading: number };
  private acc = 0;
  /** Throttle ramp limit shared with applyPedalRamps. */
  throttleLimit = 1;
  throttleApplied = 0;
  brakeApplied = 0;
  private prevGLong = 0;
  private prevGLat = 0;
  /** Previous/current fixed-step poses used only for render interpolation. */
  private prevPose: VehicleSnapshot | null = null;
  private currPose: VehicleSnapshot | null = null;
  /** Last assist output, exposed for diagnostics/tests. */
  lastAssist: ReturnType<AssistState['update']> | null = null;
  /** Control values actually fed to the wheels after ramps and assists. */
  lastEffectiveInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  /** Last yaw torque from contact forces, N*m. */
  lastYawTorque = 0;

  constructor(
    settings: VehicleSettings,
    ground: GroundQuery,
    groundState: { value: number; heading: number } = { value: 0, heading: 0 },
  ) {
    this.settings = settings;
    this.ground = ground;
    this.groundState = groundState;
    this.drive = new Drive(settings.engine, settings.gearbox);
    // Static corner weights from the CoM position: preload the springs so the
    // body sits level (zero static pitch) while the tyres carry the real
    // front/rear weight split.
    const axlePositions = settings.axles.map((ax) => ax.position);
    const frontX = Math.max(...axlePositions);
    const rearX = Math.min(...axlePositions);
    const frontShare = clamp((settings.com.x - rearX) / Math.max(0.1, frontX - rearX), 0, 1);
    const preloadFront = (settings.mass * GRAVITY * (frontShare - 0.5)) / 2;
    for (let a = 0; a < settings.axles.length; a++) {
      this.tractionBrakeLevels[a] = 0;
      const axle = settings.axles[a];
      for (const side of [-1, 1]) {
        const wheel = new TireWheel(axle.tire, axle.wheelRadius, axle.wheelMass);
        const entry: WheelEntry = {
          wheel,
          axle,
          axleIndex: a,
          side,
          localX: axle.position,
          localY: (side * axle.trackWidth) / 2,
          steerAngle: 0,
          force: { normal: 0, longitudinal: 0, lateral: 0, slipRatio: 0, slipAngle: 0 },
          load: 0,
          compression: 0,
          preload: axle.position > (frontX + rearX) / 2 ? preloadFront : -preloadFront,
          suspensionForce: 0,
          groundSample: { height: 0, gx: 0, gy: 0 },
          worldX: 0,
          worldY: 0,
          grounded: true,
        };
        this.wheels.push(entry);
        (this.wheelsByAxle[a] ??= []).push(entry);
      }
    }
  }

  reset(snap: VehicleSnapshot, x: number, y: number, heading: number): void {
    snap.x = x;
    snap.y = y;
    snap.heading = heading;
    snap.vx = 0;
    snap.vy = 0;
    snap.yawRate = 0;
    snap.z = this.ground(x, y).height;
    snap.vz = 0;
    snap.pitch = 0;
    snap.roll = 0;
    snap.pitchRate = 0;
    snap.rollRate = 0;
    snap.steer = 0;
    snap.slip = 0;
    snap.slide = 0;
    snap.gLong = 0;
    snap.gLat = 0;
    snap.rpm = this.settings.engine.idleRpm;
    snap.gear = 1;
    this.acc = 0;
    this.prevPose = null;
    this.currPose = null;
    this.drive.reset();
    this.assists.reset();
    for (let a = 0; a < this.tractionBrakeLevels.length; a++) this.tractionBrakeLevels[a] = 0;
    this.throttleLimit = 1;
    this.throttleApplied = 0;
    this.brakeApplied = 0;
    this.prevGLong = 0;
    this.prevGLat = 0;
    for (const w of this.wheels) {
      w.wheel.reset(0);
      w.steerAngle = 0;
      w.load = 0;
      w.compression = 0;
      w.suspensionForce = 0;
      w.grounded = true;
    }
  }

  /** Terrain elevation at a world point - exposed to the physics facade. */
  groundHeightAt(x: number, y: number): number {
    return this.ground(x, y).height;
  }

  /** Current vertical load under each wheel in kg-force: [FL, FR, RL, RR]. */
  wheelLoadsKg(): [number, number, number, number] {
    const out: [number, number, number, number] = [0, 0, 0, 0];
    for (const w of this.wheels) {
      const i = w.axleIndex * 2 + (w.side < 0 ? 0 : 1);
      if (i < 0 || i >= 4) continue;
      out[i] = w.grounded ? Math.max(0, w.load) / GRAVITY : 0;
    }
    return out;
  }

  /**
   * Write a pose interpolated between the last two 50 Hz steps into `target`.
   * Used only for rendering: gameplay keeps the exact physics state.
   */
  interpolateRender(target: VehicleSnapshot): void {
    if (!this.prevPose || !this.currPose) return;
    const a = clamp01(this.acc / VEHICLE_STEP);
    const p = this.prevPose;
    const c = this.currPose;
    target.x = lerp(p.x, c.x, a);
    target.y = lerp(p.y, c.y, a);
    target.z = lerp(p.z, c.z, a);
    target.vx = lerp(p.vx, c.vx, a);
    target.vy = lerp(p.vy, c.vy, a);
    target.vz = lerp(p.vz, c.vz, a);
    target.heading = p.heading + wrapAngle(c.heading - p.heading) * a;
    target.pitch = lerp(p.pitch, c.pitch, a);
    target.roll = lerp(p.roll, c.roll, a);
    target.pitchRate = lerp(p.pitchRate, c.pitchRate, a);
    target.rollRate = lerp(p.rollRate, c.rollRate, a);
    target.yawRate = lerp(p.yawRate, c.yawRate, a);
    target.steer = lerp(p.steer, c.steer, a);
  }

  /** Called every game tick; the physics itself runs at a fixed 50 Hz. */
  simulate(
    snap: VehicleSnapshot,
    input: CarInput,
    surface: SurfaceGrip,
    dt: number,
    wheelSurfaceQuery?: (x: number, y: number) => SurfaceGrip,
  ): void {
    if (!(dt > 0)) return;
    this.acc += Math.min(dt, 0.25);
    if (this.acc > 0.25) this.acc = 0.25;
    let guard = 0;
    while (this.acc >= VEHICLE_STEP && guard++ < 12) {
      this.acc -= VEHICLE_STEP;
      this.step(snap, input, surface, VEHICLE_STEP, wheelSurfaceQuery);
    }
  }

  private localVelocity(snap: VehicleSnapshot): { u: number; v: number } {
    const c = Math.cos(snap.heading);
    const s = Math.sin(snap.heading);
    return { u: snap.vx * c + snap.vy * s, v: -snap.vx * s + snap.vy * c };
  }

  private step(
    snap: VehicleSnapshot,
    rawInput: CarInput,
    surface: SurfaceGrip,
    dt: number,
    wheelSurfaceQuery?: (x: number, y: number) => SurfaceGrip,
  ): void {
    this.prevPose = this.currPose ? { ...this.currPose } : { ...snap };
    const s = this.settings;
    const mass = s.mass;
    const { u: u0, v: v0 } = this.localVelocity(snap);
    const speed = Math.hypot(u0, v0);
    // speedForward is the signed speed along the car's axis; travelSpeed is
    // what the driver reads. A slide with the tail swung round counts as
    // forwards so pedals and gearbox do not read it as a reverse.
    const speedForward = u0;
    let travelSpeed = speedForward;
    if (speedForward < 0) {
      const planar = Math.hypot(u0, v0);
      if (planar >= SLIDE_SPEED && Math.abs(v0) > -speedForward * BACKWARDS_TOLERANCE) {
        travelSpeed = planar;
      }
    }

    // --- 1..2: input snapshot and local/slide velocities -----------------
    const burnout =
      clamp01(rawInput.burnout ?? 0) > 0
        ? clamp01(rawInput.burnout ?? 0)
        : rawInput.throttle > 0.5 && rawInput.brake > 0.5 && speed < 10 / 3.6
          ? 1
          : 0;
    // Pressing forward while reversing must brake first; forward drive is only
    // engaged once the car has almost stopped rolling backwards.
    const forwardBrake = rawInput.throttle > 0.05 && travelSpeed < -0.8;
    const wantsReverse = !forwardBrake && rawInput.brake > 0.05 && rawInput.throttle < 0.05 && travelSpeed <= 1.0;
    const rawThrottle = forwardBrake ? 0 : wantsReverse ? -rawInput.brake : clamp01(rawInput.throttle);
    const rawBrake = forwardBrake ? clamp01(rawInput.throttle) : burnout > 0 || wantsReverse ? 0 : clamp01(rawInput.brake);
    // The overload throttle limit belongs to traction control only. With just
    // the steering assist enabled, cornering must not cut the driver's gas.
    const ramps = assistToggles.enabled
      ? applyPedalRamps(
          rawThrottle, rawBrake, travelSpeed, this.assists.driftIntent, dt, this,
          assistToggles.traction ? this.drivenOverload() : 0,
          !rawInput.analogThrottle, !rawInput.analogBrake,
        )
      : { throttle: rawThrottle, brake: rawBrake };
    const throttle = ramps.throttle;
    const brake = ramps.brake;
    const handbrake = rawInput.handbrake ? 1 : 0;
    // Power oversteer: spinning driven rear wheels at high throttle count as
    // a drift request, so the steering assist stops fighting the slide.
    const rearIsDriven = this.wheels.some(
      (w) => w.axleIndex === s.axles.length - 1 && w.axle.driveShare > 0,
    );
    const rearSpinning = this.wheels.some(
      (w) => w.axleIndex === s.axles.length - 1 && w.axle.driveShare > 0 && w.wheel.isSpinning,
    );
    const powerSlide = rearIsDriven && rearSpinning && Math.abs(throttle) > 0.5 ? 0.6 : 0;
    // Classic reverse spin: reversing with a full lock lets the driven rear
    // wheels walk the tail around. The spec's tire forces reach an equilibrium
    // too early for that manoeuvre, so add a modest yaw moment in this case.
    const reverseSpin =
      assistToggles.enabled &&
      assistToggles.reverseSpin &&
      throttle < -0.3 &&
      travelSpeed < -2 &&
      Math.abs(rawInput.steer) > 0.5;

    const slideAngle = Math.atan2(Math.abs(v0), Math.abs(u0));
    const rearLocalX = s.axles[s.axles.length - 1].position;
    const rearU = u0;
    const rearV = v0 + snap.yawRate * (rearLocalX - s.com.x);
    const rearSlideAngle = Math.atan2(Math.abs(rearV), Math.abs(rearU));
    const slideRate = (slideAngle - this.assists.previousSlideAngle) / dt;

    // --- 3..4: assist intentions and steering ---------------------------
    const minTurnRadius = s.turningCircle * 0.5;
    // Each tire gets the material directly below its own contact ray. Resolve
    // these before assists so steering uses the weakest actual wheel surface.
    const cosH = Math.cos(snap.heading);
    const sinH = Math.sin(snap.heading);
    for (const w of this.wheels) {
      w.worldX = snap.x + cosH * w.localX - sinH * w.localY;
      w.worldY = snap.y + sinH * w.localX + cosH * w.localY;
      const wheelSurface = wheelSurfaceQuery?.(w.worldX, w.worldY) ?? surface;
      const extraRolling = wheelSurface.rollingResistance ?? (wheelSurface.rolling * 0.004);
      w.wheel.setSurface(wheelSurface.grip, extraRolling);
    }
    // The weakest surface under any wheel limits steering.
    let lateralPeak = Infinity;
    for (const w of this.wheels) lateralPeak = Math.min(lateralPeak, w.wheel.lateralPeak);
    if (!Number.isFinite(lateralPeak)) lateralPeak = 1.05;
    const track = s.axles[0].trackWidth;
    const rollThreshold = track / (2 * Math.max(0.01, s.com.z));
    const rollGrip = rollThreshold < lateralPeak ? role(rollThreshold) : Infinity;
    const assistOut = this.assists.update(
      {
        steer: clamp(rawInput.steer, -1, 1),
        throttle,
        brake,
        handbrake,
        burnout: Math.max(burnout, powerSlide),
        slideAngle,
        rearSlideAngle,
        slideRate,
        forwardSpeed: speedForward,
        travelSpeed,
        lateralSpeed: v0,
        yawRate: snap.yawRate,
        speedSquared: speed * speed,
        minTurnRadius,
        lateralPeakGrip: lateralPeak,
        rollGrip,
        drivenSlip: this.drivenSlip(rawInput.throttle),
        drivenOverload: this.drivenOverload(),
        dt,
      },
      s.assists,
    );
    this.lastAssist = assistOut;
    this.lastEffectiveInput.steer = assistOut.steer;
    this.lastEffectiveInput.throttle = throttle;
    this.lastEffectiveInput.brake = brake;
    this.lastEffectiveInput.handbrake = handbrake;
    snap.steer = lerp(snap.steer, assistOut.steer, 1 - Math.exp(-16 * dt));

    // Ackermann first, then the per-wheel window around each mount's line of
    // travel. Only the steering assist (and its counter-steer share) applies it.
    let askedSteer = 0;
    let appliedSteer = 0;
    for (const w of this.wheels) {
      const asked = this.ackermann(w, assistOut.steer, minTurnRadius);
      w.steerAngle = asked;
      if (assistOut.steering > 0) {
        w.steerAngle = this.limitWheelSteer(w, u0, v0, snap.yawRate, assistOut, throttle);
      }
      if (w.axleIndex === 0) {
        askedSteer += Math.abs(asked);
        appliedSteer += Math.abs(w.steerAngle);
      }
    }
    // The green HUD marker must follow the angle the wheels actually got,
    // including the per-wheel steer window, not just the assist output.
    if (askedSteer > 1e-4) {
      const scale = clamp(appliedSteer / askedSteer, 0, 1);
      this.lastEffectiveInput.steer = assistOut.steer * scale;
    }

    // --- 5: wheel contacts, spring/damper, anti-roll ---------------------
    const centerGround = this.ground(snap.x, snap.y);
    for (const w of this.wheels) {
      const gh = this.ground(w.worldX, w.worldY);
      w.groundSample = gh;

      // Ray from the suspension mount down to the terrain. Pitch/roll tilt
      // the mount, so each corner sees a different spring length.
      const mountZ =
        snap.z + w.axle.mountHeight + snap.pitch * w.localX + snap.roll * w.localY;
      const springLength = Math.max(0, mountZ - gh.height - w.axle.wheelRadius);
      w.compression = clamp(w.axle.suspensionTravel - springLength, 0, w.axle.suspensionTravel);
      const armX = w.localX - s.com.x;
      const armY = w.localY - s.com.y;
      const pointU = u0 - snap.yawRate * armY;
      const pointV = v0 + snap.yawRate * armX;
      const pointWorldVx = pointU * cosH - pointV * sinH;
      const pointWorldVy = pointU * sinH + pointV * cosH;
      const mountVz = snap.vz + snap.pitchRate * armX + snap.rollRate * armY;
      // Ground-relative contact speed avoids damper kicks from driving over a
      // slope and uses the terrain normal to measure the ray's shortening.
      const groundVz = gh.gx * pointWorldVx + gh.gy * pointWorldVy;
      const normalLength = Math.hypot(gh.gx, gh.gy, 1);
      const compressionSpeed = -(mountVz - groundVz) / normalLength;
      w.grounded = w.compression > 1e-4;
      const maxSpringForce = mass * GRAVITY * 2; // cap a DEM spike / hard landing
      w.suspensionForce = w.grounded
        ? clamp(w.axle.springRate * w.compression + w.preload + w.axle.damperRate * compressionSpeed, 0, maxSpringForce)
        : 0;
      // The tire's vertical load is the full suspension force (spring + damper
      // + anti-roll), exactly as in the reference model.
      w.load = w.suspensionForce;
    }

    // Anti-roll transfers load between the wheels of an axle without changing
    // the total axle load.
    for (let a = 0; a < s.axles.length; a++) {
      const axle = s.axles[a];
      if (axle.antiRollRate <= 0) continue;
      const pair = this.wheels.filter((w) => w.axleIndex === a);
      if (pair.length !== 2) continue;
      const antiRoll = (pair[0].compression - pair[1].compression) * axle.antiRollRate;
      for (let i = 0; i < 2; i++) {
        if (!pair[i].grounded) continue;
        pair[i].suspensionForce = Math.max(0, pair[i].suspensionForce + (i === 0 ? antiRoll : -antiRoll));
        pair[i].load = pair[i].suspensionForce;
      }
    }

    // --- 6..7: drivetrain and per-axle assist state ----------------------
    const driven = this.wheels.filter((w) => w.axle.driveShare > 0);
    // Engine rpm follows the *turning* speed: road speed while the wheel
    // rolls, its own spin only when it is actually slipping. Using raw wheel
    // angular velocity here pins the engine at the limiter in every gear.
    const drivenWheelSpeed = driven.length
      ? driven.reduce(
          (a, w) =>
            a +
            (w.wheel.isRolling
              ? w.wheel.forwardSpeed / w.wheel.radius
              : w.wheel.angularVelocity),
          0,
        ) / driven.length
      : 0;
    const drivenRollingSpeed = driven.length
      ? driven.reduce((a, w) => a + w.wheel.forwardSpeed / w.wheel.radius, 0) / driven.length
      : 0;
    const driveOut = this.drive.simulate({
      throttle,
      drivenWheelSpeed,
      drivenRollingSpeed,
      travelSpeed,
      speedForward,
      grounded: driven.some((w) => w.grounded),
      driftIntent: assistOut.driftIntent,
      dt,
    });

    const totalDriveShare = s.axles.reduce((a, ax) => a + ax.driveShare, 0) || 1;
    const hasFrontDrive = s.axles.some((ax) => ax.position > 0 && ax.driveShare > 0);
    const hasRearDrive = s.axles.some((ax) => ax.position < 0 && ax.driveShare > 0);
    const burnoutToRear =
      hasFrontDrive && hasRearDrive ? Math.max(burnout, powerSlide) * this.assists.driftIntent : 0;
    let fx = 0;
    let fy = 0;
    let yawTorque = 0;
    let pitchTire = 0;
    let rollTire = 0;
    let brakeCommanded = 0;
    let brakeApplied = 0;

    for (let a = 0; a < s.axles.length; a++) {
      const axle = s.axles[a];
      const axleWheels = this.wheelsByAxle[a] ?? [];
      const isRearAxle = axle.position < 0;
      let driveShare = axle.driveShare / totalDriveShare;
      if (burnoutToRear > 0) {
        driveShare = isRearAxle ? lerp(0.5, 0.7, burnoutToRear) : lerp(0.5, 0.3, burnoutToRear);
      }
      let axleTorque = driveOut.torque * driveShare;
      if (isRearAxle) axleTorque *= assistOut.driftDrive;
      axleTorque *= fade(1, assistOut.tractionScale, assistOut.traction);
      // Keep a driven axle at the strongest tire's peak torque. The weaker
      // wheel is then handled by the differential/traction brake; requested
      // drift intent is the only route past the peak.
      if (assistOut.traction > 0 && axleWheels.length === 2) {
        const peak = 2 * Math.max(
          axleWheels[0].wheel.peakTorque(axleWheels[0].load),
          axleWheels[1].wheel.peakTorque(axleWheels[1].load),
        );
        const meanRollingSpeed = (axleWheels[0].wheel.forwardSpeed + axleWheels[1].wheel.forwardSpeed) * 0.5;
        const againstRoll = axleTorque * meanRollingSpeed < 0;
        if (peak > 0 && Math.abs(axleTorque) > peak && !againstRoll) {
          const limited = lerp(peak * Math.sign(axleTorque), axleTorque, assistOut.driftIntent);
          axleTorque = lerp(axleTorque, limited, assistOut.traction);
        }
      }

      let [leftT, rightT] = splitAxleTorque(
        axleTorque,
        axle.limitedSlip,
        axleWheels[0]?.wheel.shownAngularVelocity ?? 0,
        axleWheels[1]?.wheel.shownAngularVelocity ?? 0,
        axleWheels.some((w) => w.wheel.hasOwnSpin),
        axle.diffType,
      );
      const wheelInertia = driveOut.inertia * (bothSpinning(axleWheels) ? 0.5 : 0.25);
      const brakeTorque = s.maxBrakeTorque * brake * axle.brakeShare;
      const handbrakeTorque = s.maxHandbrakeTorque * assistOut.handbrake * axle.handbrakeShare;
      brakeCommanded += brakeTorque * axleWheels.length;
      const wheelAssists = {
        antiLock: assistOut.antiLock,
        corneringBrakes: isRearAxle ? assistOut.corneringBrakes : 0,
        driftGrip: isRearAxle ? assistOut.driftGrip : 0,
        driftIntent: assistOut.driftIntent,
      };

      // Full traction brake on this axle (Vehicle Fundamentals 1.6.1): the
      // weaker wheel keeps only what its tire passes on; anything above that
      // is taken away as brake torque, and its own spin is braked back towards
      // road speed within SPIN_STOP_TIME.
      const leftWheel = axleWheels[0];
      const rightWheel = axleWheels[1];
      const leftPeak = leftWheel ? leftWheel.wheel.peakTorque(leftWheel.load) : 0;
      const rightPeak = rightWheel ? rightWheel.wheel.peakTorque(rightWheel.load) : 0;
      const isLeftWeak = leftPeak < rightPeak;
      const weakIndex = isLeftWeak ? 0 : 1;
      const weak = isLeftWeak ? leftWheel : rightWheel;
      const weakTorque = Math.abs(isLeftWeak ? leftT : rightT);
      const strongTorque = Math.abs(isLeftWeak ? rightT : leftT);
      const weakPeak = Math.min(leftPeak, rightPeak);
      const strongPeak = Math.max(leftPeak, rightPeak);
      const excess = Math.max(0, weakTorque - weakPeak);
      const strongOverload = strongPeak > 0 ? strongTorque / strongPeak : Infinity;
      // An all-wheel-drive burnout keeps the front traction brake as a diff lock.
      const release = isRearAxle
        ? assistOut.tractionBrakeRelease
        : assistOut.tractionBrakeRelease * (1 - burnoutToRear);
      const strength = (1 - inverseLerp(1, SPIN_OVERLOAD, strongOverload)) * (1 - release) * assistOut.traction;
      const target =
        ((weakTorque >= TRACTION_BRAKE_READY_SHARE * weakPeak) || (weak?.wheel.hasOwnSpin ?? false)) && strength > 0
          ? 1
          : 0;
      let level = this.tractionBrakeLevels[a] ?? 0;
      level = moveTowards(level, target, (target > level ? TRACTION_BRAKE_BUILD : TRACTION_BRAKE_RELEASE) * dt);
      this.tractionBrakeLevels[a] = level;
      let weakSpinBrake = 0;
      if (weak && weak.wheel.hasOwnSpin && weak.grounded) {
        const spin = Math.abs(weak.wheel.angularVelocity - weak.wheel.forwardSpeed / weak.wheel.radius);
        weakSpinBrake = ((weak.wheel.inertia + wheelInertia) * spin / SPIN_STOP_TIME) * strength * level;
      }
      const tractionBrakeTorque = excess * strength * level;
      if (tractionBrakeTorque > 0) {
        if (isLeftWeak) leftT = moveTowards(leftT, 0, tractionBrakeTorque);
        else rightT = moveTowards(rightT, 0, tractionBrakeTorque);
      }

      for (let i = 0; i < axleWheels.length; i++) {
        const w = axleWheels[i];
        const armX = w.localX - s.com.x;
        const armY = w.localY - s.com.y;
        const pointU = u0 - snap.yawRate * armY;
        const pointV = v0 + snap.yawRate * armX;
        const forwardSpeed = pointU * Math.cos(w.steerAngle) + pointV * Math.sin(w.steerAngle);
        const sideSpeed = -pointU * Math.sin(w.steerAngle) + pointV * Math.cos(w.steerAngle);
        const slopeForward = w.groundSample.gx * cosH + w.groundSample.gy * sinH;
        const slopeRight = -w.groundSample.gx * sinH + w.groundSample.gy * cosH;
        const normalLength = Math.hypot(slopeForward, slopeRight, 1);
        const normal: Vec3 = {
          x: -slopeForward / normalLength,
          y: -slopeRight / normalLength,
          z: 1 / normalLength,
        };
        w.force = w.wheel.simulate(
          {
            forwardSpeed,
            sideSpeed,
            load: w.load,
            suspensionForce: w.load,
            normal,
            driveShare: w.axle.driveShare,
            driveTorque: i === 0 ? leftT : rightT,
            brakeTorque,
            handbrakeTorque,
            drivelineInertia: wheelInertia,
            spinBrake: i === weakIndex ? weakSpinBrake : 0,
            grounded: w.grounded,
            assists: wheelAssists,
            dt,
          },
        );
        brakeApplied += Math.max(0, w.wheel.appliedBrake - handbrakeTorque);
        fx += w.force.longitudinal * Math.cos(snap.heading + w.steerAngle) - w.force.lateral * Math.sin(snap.heading + w.steerAngle);
        fy += w.force.longitudinal * Math.sin(snap.heading + w.steerAngle) + w.force.lateral * Math.cos(snap.heading + w.steerAngle);
        // Torque must use the contact force in the *car* frame: the wheel
        // force components are in the steered wheel's frame. At full lock the
        // longitudinal force of an AWD/FWD front axle adds real yaw moment —
        // using the unrotated components cancelled it out incorrectly.
        const cs = Math.cos(w.steerAngle);
        const sn = Math.sin(w.steerAngle);
        const fxCar = w.force.longitudinal * cs - w.force.lateral * sn;
        const fyCar = w.force.longitudinal * sn + w.force.lateral * cs;
        yawTorque += armX * fyCar - armY * fxCar;
        // Tire forces act at the contact point below the centre of mass, so
        // they create the real weight transfer (squat/dive/roll), not just yaw.
        const contactH = Math.max(0.01, snap.z + s.com.z - w.groundSample.height);
        pitchTire += contactH * fxCar;
        rollTire += contactH * fyCar;
      }
      // Welded axle: both wheels are locked together, so in a bend the inner
      // wheel is forced to scrub instead of rotating freely.
      if (axle.diffType === 'welded' && axleWheels.length === 2) {
        const a = axleWheels[0].wheel;
        const b = axleWheels[1].wheel;
        const avg = (a.angularVelocity + b.angularVelocity) * 0.5;
        a.angularVelocity = avg;
        b.angularVelocity = avg;
        a.shownAngularVelocity = avg;
        b.shownAngularVelocity = avg;
      }
      if (reverseSpin && isRearAxle) {
        // Reversing rotates the car opposite to the steering input.
        yawTorque += -Math.sign(rawInput.steer) * s.mass * 0.5 * Math.abs(u0);
      }
    }
    // ABS and traction braking reduce the pedal torque at the tyres; show that
    // reduced amount as the blue "in physics" mark on the brake bar.
    if (brake > 0.02 && brakeCommanded > 0) {
      this.lastEffectiveInput.brake = clamp01(brake * (brakeApplied / brakeCommanded));
    }
    // Traction control and drift limiting scale the drive torque as well.
    this.lastEffectiveInput.throttle = throttle
      * fade(1, assistOut.tractionScale, assistOut.traction)
      * assistOut.driftDrive;

    // --- 8: vertical body dynamics: heave, pitch and roll ---------------
    let fz = 0;
    let pitchTorque = 0;
    let rollTorque = 0;
    let groundedCount = 0;
    for (const w of this.wheels) {
      if (!w.grounded) continue;
      fz += w.suspensionForce;
      pitchTorque += w.suspensionForce * (w.localX - s.com.x);
      rollTorque += w.suspensionForce * (w.localY - s.com.y);
      groundedCount++;
    }
    // Aerodynamic drag acts on the full 3D velocity (also while airborne);
    // the vertical component damps the fall, not only the horizontal motion.
    const airSpeed = Math.hypot(snap.vx, snap.vy, snap.vz);
    const airDragFactor = 0.5 * AIR_DENSITY * s.dragArea * airSpeed;
    snap.vz = clamp(
      snap.vz + ((fz - mass * GRAVITY - airDragFactor * snap.vz) / mass) * dt,
      -40,
      40,
    );
    snap.vz *= Math.exp(-0.02 * dt);
    snap.z += snap.vz * dt;
    if (!Number.isFinite(snap.z) || !Number.isFinite(snap.vz)) {
      snap.z = centerGround.height;
      snap.vz = 0;
    }

    pitchTorque += pitchTire;
    rollTorque += rollTire;
    const inertiaPitch = Math.max(1, s.bodyInertia.pitch);
    const inertiaRoll = Math.max(1, s.bodyInertia.roll);
    snap.pitchRate = (snap.pitchRate + (pitchTorque / inertiaPitch) * dt) * Math.exp(-1.5 * dt);
    snap.rollRate = (snap.rollRate + (rollTorque / inertiaRoll) * dt) * Math.exp(-1.5 * dt);
    snap.pitch = clamp(snap.pitch + snap.pitchRate * dt, -0.35, 0.35);
    snap.roll = clamp(snap.roll + snap.rollRate * dt, -0.35, 0.35);
    // Hard floor: never let the chassis sink through the terrain.
    const floor = centerGround.height - 0.3;
    if (snap.z < floor) {
      snap.z = floor;
      if (snap.vz < 0) snap.vz = 0;
    }

    // --- 9: slope, air drag and integration -----------------------------
    if (groundedCount > 0) {
      fx -= mass * GRAVITY * centerGround.gx * (groundedCount / this.wheels.length);
      fy -= mass * GRAVITY * centerGround.gy * (groundedCount / this.wheels.length);
    }
    fx -= airDragFactor * snap.vx;
    fy -= airDragFactor * snap.vy;

    snap.vx += (fx / mass) * dt;
    snap.vy += (fy / mass) * dt;
    // Per-car yaw inertia (kg·m²) from settings; real cars are not uniform
    // boxes, so this is tuned in car.json.
    const inertiaZ = Math.max(1, s.bodyInertia.yaw);
    this.lastYawTorque = yawTorque;
    snap.yawRate += (yawTorque / inertiaZ) * dt;
    // Straight-running stability: with little steer demand the loaded front
    // axle would otherwise keep adding yaw moment after a disturbance (e.g.
    // trail braking) and the car would spin by itself.
    const steerDemand = Math.abs(assistOut.steer);
    // Both the straight-running damping and the yaw-rate cap are optional
    // stabilisers outside the tire model; turn them off for raw dynamics.
    const yawStability = assistToggles.enabled && assistToggles.yawStability;
    const stabilityDamping = !yawStability
      ? 0
      : rawInput.handbrake || powerSlide > 0 || reverseSpin
        ? 0.08
        : 0.8 + 3.2 * clamp01(1 - steerDemand * 4);
    snap.yawRate *= Math.exp(-stabilityDamping * dt);
    // The rigid body in the spec cannot yaw faster than the tires can supply
    // centripetal force (v^2/R <= mu*g). This is a safety bound, not tire
    // physics, so the optional stabiliser owns it.
    if (yawStability) {
      const yawCap = 6;
      snap.yawRate = clamp(snap.yawRate, -yawCap, yawCap);
    }
    snap.heading += snap.yawRate * dt;
    snap.x += snap.vx * dt;
    snap.y += snap.vy * dt;

    const after = this.localVelocity(snap);
    snap.gLong = ((after.u - u0) / dt - after.v * snap.yawRate) / GRAVITY;
    snap.gLat = ((after.v - v0) / dt + after.u * snap.yawRate) / GRAVITY;
    this.prevGLong = snap.gLong;
    this.prevGLat = snap.gLat;

    snap.rpm = this.drive.rpm;
    snap.gear = this.drive.gear < 0 ? -1 : this.drive.gear;
    snap.slip = Math.atan2(after.v, Math.max(Math.abs(after.u), 1));
    const sp = Math.hypot(after.u, after.v);
    snap.slide = clamp01((Math.abs(snap.slip) - 0.04) / 0.55) * clamp01(sp / 9);

    // Parked jitter suppression, but still allow rolling down real slopes.
    if (
      sp < 0.25 &&
      throttle === 0 &&
      brake === 0 &&
      !rawInput.handbrake &&
      Math.hypot(centerGround.gx, centerGround.gy) < 0.03 &&
      Math.abs(snap.vz) < 0.05
    ) {
      snap.vx = 0;
      snap.vy = 0;
      snap.vz = 0;
      snap.yawRate = 0;
      snap.gLong = 0;
      snap.gLat = 0;
    }
    this.currPose = { ...snap };
  }

  /**
   * 1.6.1 wheel limit: a wheel may not point further than the tire's peak slip
   * angle from the line its mount travels along. Only towards straight ahead,
   * never past it. Counter-steer widens the window so the driver's catch stays
   * free; the drift hold closes it ahead of a returning slide.
   */
  private limitWheelSteer(
    w: WheelEntry,
    u: number,
    v: number,
    yawRate: number,
    out: AssistOutput,
    throttle: number,
  ): number {
    const steerAngle = w.steerAngle;
    if (steerAngle === 0) return 0;

    // Velocity of this wheel's mount in the car frame (x forward, y right).
    const pointU = u - yawRate * (w.localY - this.settings.com.y);
    const pointV = v + yawRate * (w.localX - this.settings.com.x);
    const speed = Math.hypot(pointU, pointV);
    // Fold the direction for reverse travel, so the same slip window applies.
    const travelAngle = Math.atan2(pointV * signPos(pointU), Math.abs(pointU));

    let f = Math.max(out.steering, out.counterSteer * out.steering);
    f *= inverseLerp(STEER_LIMIT_START_SPEED, STEER_LIMIT_FULL_SPEED, speed)
      * inverseLerp(SIDEWAYS_ANGLE, SIDEWAYS_START_ANGLE, Math.abs(travelAngle));
    if (f <= 0) return steerAngle;

    // The window closes ahead of a returning slide, and the drift hold closes
    // it further while the driver keeps the throttle in a slide.
    let closing = out.counterSteer * Math.max(0, -out.slideRate) * COUNTER_STEER_LEAD;
    if (out.counterSteer > 0 && out.drift > 0) {
      const hold = out.driftControl
        * inverseLerp(LIFT_THROTTLE, CONTROL_THROTTLE, Math.abs(throttle))
        * out.drift
        * inverseLerp(0, PEAK_SLIP_ANGLE, out.rearSlideAngle);
      const slideAhead = out.slideAngle + HOLD_LOOK_AHEAD * Math.max(0, out.slideRate);
      closing += out.counterSteer * hold * HOLD_GAIN * Math.max(0, HOLD_SLIDE_ANGLE - slideAhead);
    }
    closing *= signPos(steerAngle);
    const widen = out.counterSteer * COUNTER_STEER_WINDOW;
    const low = travelAngle - PEAK_SLIP_ANGLE - closing - widen;
    const high = travelAngle + PEAK_SLIP_ANGLE - closing + widen;
    let limited = clamp(steerAngle, low, high);
    limited = steerAngle > 0 ? clamp(limited, 0, steerAngle) : clamp(limited, steerAngle, 0);
    return fade(steerAngle, limited, f);
  }

  private ackermann(w: WheelEntry, steer: number, minTurnRadius: number): number {
    if (Math.abs(steer) < 1e-4) return 0;
    const offset = w.axle.position - this.settings.turnCenter;
    if (Math.abs(offset) < 1e-4) return 0;
    const turnRadius = minTurnRadius / Math.abs(steer);
    const halfTrack = w.axle.trackWidth * 0.5;
    const inner = Math.atan2(offset, turnRadius - halfTrack);
    const outer = Math.atan2(offset, turnRadius + halfTrack);
    // Positive steer turns right: the right (side +1) wheel is inner. For a
    // left turn the left wheel (side -1) is inner, so the sides swap.
    if (steer > 0) return w.side > 0 ? inner : outer;
    return w.side > 0 ? -outer : -inner;
  }

  private drivenSlip(throttle: number): number {
    let slip = -Infinity;
    const direction = signPos(throttle);
    for (const w of this.wheels) {
      if (w.axle.driveShare <= 0) continue;
      slip = Math.max(slip, w.wheel.slipRatio * direction);
    }
    return Number.isFinite(slip) ? slip : 0;
  }

  private drivenOverload(): number {
    let overload = 0;
    for (const w of this.wheels) if (w.axle.driveShare > 0) overload = Math.max(overload, w.wheel.driveOverload);
    return overload;
  }
}

function bothSpinning(wheels: WheelEntry[]): boolean {
  return wheels.length > 1 && wheels.every((w) => w.wheel.isSpinning);
}

function role(threshold: number): number {
  return 0.8 * threshold;
}

/** Convenience: cast a CarState into the structural snapshot type. */
export function asSnapshot(car: CarState): VehicleSnapshot {
  return car as VehicleSnapshot;
}

/** Compatibility helper for code that checks clamp01 from this module. */
export { inverseLerp, moveTowards };
