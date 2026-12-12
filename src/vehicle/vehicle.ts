/**
 * Raycast-style vehicle assembled from the Vehicle Fundamentals v1.5.0
 * specification (/together/update-order/), adapted to the game's flat 2D
 * world: `terrainHeightAt()` replaces the downward ray and contact forces are
 * integrated directly instead of through an external rigid-body engine.
 */
import type { CarInput, CarState, SurfaceGrip } from '../physics';
import type { VehicleSettings, AxleSettings } from './settings';
import { ScaledCurve, clamp, clamp01, inverseLerp, lerp, moveTowards, wrapAngle } from './mathx';
import { TireWheel, type TireForce, type Vec3 } from './tire';
import { AssistState, applyPedalRamps, assistsEnabled } from './assists';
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

export class Vehicle {
  readonly settings: VehicleSettings;
  private readonly ground: GroundQuery;
  private readonly wheels: WheelEntry[] = [];
  private readonly drive: Drive;
  private readonly assists = new AssistState();
  /** Slope used by the 2D ground query; set by the physics facade per step. */
  readonly groundState: { value: number; heading: number };
  private acc = 0;
  private gripCache = -1;
  private rollingCache = -1;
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
    for (let a = 0; a < settings.axles.length; a++) {
      const axle = settings.axles[a];
      for (const side of [-1, 1]) {
        const wheel = new TireWheel(axle.tire, axle.wheelRadius, axle.wheelMass);
        this.wheels.push({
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
          suspensionForce: 0,
          groundSample: { height: 0, gx: 0, gy: 0 },
          worldX: 0,
          worldY: 0,
          grounded: true,
        });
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

  /** Rebuild tire curves when the surface grip changes. */
  private applySurface(surface: SurfaceGrip): void {
    if (Math.abs(surface.grip - this.gripCache) < 0.001 && Math.abs(surface.rolling - this.rollingCache) < 0.001) return;
    this.gripCache = surface.grip;
    this.rollingCache = surface.rolling;
    for (const w of this.wheels) {
      const base = w.axle.tire;
      w.wheel.setTire({
        ...base,
        longitudinal: new ScaledCurve(base.longitudinal, surface.grip),
        lateral: new ScaledCurve(base.lateral, surface.grip),
        rollingResistance: base.rollingResistance + surface.rolling * 0.004,
      });
    }
  }

  /** Terrain elevation at a world point — exposed to the physics facade. */
  groundHeightAt(x: number, y: number): number {
    return this.ground(x, y).height;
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
  simulate(snap: VehicleSnapshot, input: CarInput, surface: SurfaceGrip, dt: number): void {
    if (!(dt > 0)) return;
    this.acc += Math.min(dt, 0.25);
    if (this.acc > 0.25) this.acc = 0.25;
    let guard = 0;
    while (this.acc >= VEHICLE_STEP && guard++ < 12) {
      this.acc -= VEHICLE_STEP;
      this.step(snap, input, surface, VEHICLE_STEP);
    }
  }

  private localVelocity(snap: VehicleSnapshot): { u: number; v: number } {
    const c = Math.cos(snap.heading);
    const s = Math.sin(snap.heading);
    return { u: snap.vx * c + snap.vy * s, v: -snap.vx * s + snap.vy * c };
  }

  private step(snap: VehicleSnapshot, rawInput: CarInput, surface: SurfaceGrip, dt: number): void {
    this.prevPose = this.currPose ? { ...this.currPose } : { ...snap };
    this.applySurface(surface);
    const s = this.settings;
    const mass = s.mass;
    const { u: u0, v: v0 } = this.localVelocity(snap);
    const speed = Math.hypot(u0, v0);

    // --- 1..2: input snapshot and local/slide velocities -----------------
    const burnout =
      clamp01(rawInput.burnout ?? 0) > 0
        ? clamp01(rawInput.burnout ?? 0)
        : rawInput.throttle > 0.5 && rawInput.brake > 0.5 && speed < 10 / 3.6
          ? 1
          : 0;
    // Pressing forward while reversing must brake first; forward drive is only
    // engaged once the car has almost stopped rolling backwards.
    const forwardBrake = rawInput.throttle > 0.05 && u0 < -0.8;
    const wantsReverse = !forwardBrake && rawInput.brake > 0.05 && rawInput.throttle < 0.05 && u0 <= 1.0;
    const rawThrottle = forwardBrake ? 0 : wantsReverse ? -rawInput.brake : clamp01(rawInput.throttle);
    const rawBrake = forwardBrake ? clamp01(rawInput.throttle) : burnout > 0 || wantsReverse ? 0 : clamp01(rawInput.brake);
    const ramps = assistsEnabled
      ? applyPedalRamps(rawThrottle, rawBrake, speed, this.assists.driftIntent, dt, this)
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
      assistsEnabled && throttle < -0.3 && u0 < -2 && Math.abs(rawInput.steer) > 0.5;

    const slideAngle = Math.atan2(Math.abs(v0), Math.abs(u0));
    const rearLocalX = s.axles[s.axles.length - 1].position;
    const rearU = u0;
    const rearV = v0 + snap.yawRate * rearLocalX;
    const rearSlideAngle = Math.atan2(Math.abs(rearV), Math.abs(rearU));
    const slideRate = (slideAngle - this.assists.previousSlideAngle) / dt;

    // --- 3..4: assist intentions and steering ---------------------------
    const minTurnRadius = s.turningCircle * 0.5;
    const lateralPeak = this.wheels.length ? this.wheels[0].wheel.lateralPeak : 1.05;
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
        forwardSpeed: u0,
        lateralSpeed: v0,
        yawRate: snap.yawRate,
        speedSquared: speed * speed,
        minTurnRadius,
        lateralPeakGrip: lateralPeak,
        rollGrip,
        drivenSlip: this.drivenSlip(),
        dt,
      },
      s.assists,
    );
    this.lastAssist = assistOut;
    snap.steer = lerp(snap.steer, assistOut.steer, 1 - Math.exp(-16 * dt));

    // Ackermann: steer angle for every wheel around the shared turn centre.
    for (const w of this.wheels) {
      w.steerAngle = this.ackermann(w, assistOut.steer, minTurnRadius);
    }

    // --- 5: wheel contacts, spring/damper, anti-roll ---------------------
    const centerGround = this.ground(snap.x, snap.y);
    const wheelbase = s.axles[0].position - s.axles[s.axles.length - 1].position;
    const cosH = Math.cos(snap.heading);
    const sinH = Math.sin(snap.heading);

    for (const w of this.wheels) {
      const wx = snap.x + cosH * w.localX - sinH * w.localY;
      const wy = snap.y + sinH * w.localX + cosH * w.localY;
      const gh = this.ground(wx, wy);
      w.worldX = wx;
      w.worldY = wy;
      w.groundSample = gh;

      // Ray from the suspension mount down to the terrain. Pitch/roll tilt
      // the mount, so each corner sees a different spring length.
      const mountZ =
        snap.z + w.axle.mountHeight + snap.pitch * w.localX + snap.roll * w.localY;
      const springLength = Math.max(0, mountZ - gh.height - w.axle.wheelRadius);
      w.compression = clamp(w.axle.suspensionTravel - springLength, 0, w.axle.suspensionTravel);
      const mountVz = snap.vz + snap.pitchRate * w.localX + snap.rollRate * w.localY;
      // Speed is taken from the contact point, never from spring length change:
      // a teleport or lift must not produce a huge damper impulse.
      const compressionSpeed = -mountVz;
      w.grounded = w.compression > 1e-4;
      w.suspensionForce = w.grounded
        ? Math.max(0, w.axle.springRate * w.compression + w.axle.damperRate * compressionSpeed)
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
      travelSpeed: u0,
      speedForward: u0,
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

    for (let a = 0; a < s.axles.length; a++) {
      const axle = s.axles[a];
      const axleWheels = this.wheels.filter((w) => w.axleIndex === a);
      const isRearAxle = axle.position < 0;
      let driveShare = axle.driveShare / totalDriveShare;
      if (burnoutToRear > 0) {
        driveShare = isRearAxle ? lerp(0.5, 0.7, burnoutToRear) : lerp(0.5, 0.3, burnoutToRear);
      }
      let axleTorque = driveOut.torque * driveShare;
      if (isRearAxle) axleTorque *= assistOut.driftDrive;
      axleTorque *= lerp(1, assistOut.tractionScale, s.assists.traction);

      const [leftT, rightT] = splitAxleTorque(
        axleTorque,
        axle.limitedSlip,
        axleWheels[0]?.wheel.shownAngularVelocity ?? 0,
        axleWheels[1]?.wheel.shownAngularVelocity ?? 0,
        axleWheels.some((w) => w.wheel.hasOwnSpin),
      );
      const brakeTorque = s.maxBrakeTorque * brake * axle.brakeShare;
      const handbrakeTorque = s.maxHandbrakeTorque * assistOut.handbrake * axle.handbrakeShare;
      const wheelAssists = {
        antiLock: assistOut.antiLock,
        corneringBrakes: isRearAxle ? assistOut.corneringBrakes : 0,
        driftGrip: isRearAxle ? assistOut.driftGrip : 0,
      };
      const spinBrake =
        assistOut.tractionBrakeLevel * s.assists.traction * brakeTorque * 0.35;

      for (let i = 0; i < axleWheels.length; i++) {
        const w = axleWheels[i];
        const pointU = u0 - snap.yawRate * w.localY;
        const pointV = v0 + snap.yawRate * w.localX;
        const forwardSpeed = pointU * Math.cos(w.steerAngle) + pointV * Math.sin(w.steerAngle);
        const sideSpeed = -pointU * Math.sin(w.steerAngle) + pointV * Math.cos(w.steerAngle);
        const normal: Vec3 = { x: 0, y: 0, z: 1 };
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
            drivelineInertia: driveOut.inertia * (bothSpinning(axleWheels) ? 0.5 : 0.25),
            spinBrake,
            grounded: w.grounded,
            assists: wheelAssists,
            dt,
          },
        );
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
        yawTorque += w.localX * fyCar - w.localY * fxCar;
        // Tire forces act at the contact point below the centre of mass, so
        // they create the real weight transfer (squat/dive/roll), not just yaw.
        const contactH = Math.max(0.01, snap.z + s.com.z - w.groundSample.height);
        pitchTire += contactH * fxCar;
        rollTire += contactH * fyCar;
      }
      if (reverseSpin && isRearAxle) {
        // Reversing rotates the car opposite to the steering input.
        yawTorque += -Math.sign(rawInput.steer) * s.mass * 0.5 * Math.abs(u0);
      }
    }

    // --- 8: vertical body dynamics: heave, pitch and roll ---------------
    let fz = 0;
    let pitchTorque = 0;
    let rollTorque = 0;
    let groundedCount = 0;
    for (const w of this.wheels) {
      if (!w.grounded) continue;
      fz += w.suspensionForce;
      pitchTorque += w.suspensionForce * w.localX;
      rollTorque += w.suspensionForce * w.localY;
      groundedCount++;
    }
    snap.vz += ((fz - mass * GRAVITY) / mass) * dt;
    snap.vz *= Math.exp(-0.02 * dt);
    snap.z += snap.vz * dt;

    pitchTorque += pitchTire;
    rollTorque += rollTire;
    const bodyLength = wheelbase + 1.8;
    const inertiaPitch = (mass * (bodyLength * bodyLength + 1.44)) / 12;
    const inertiaRoll = (mass * (track * track + 1.44)) / 12;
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
    const dragMag = 0.5 * AIR_DENSITY * s.dragArea * speed;
    fx -= dragMag * snap.vx;
    fy -= dragMag * snap.vy;

    snap.vx += (fx / mass) * dt;
    snap.vy += (fy / mass) * dt;
    // A real car's yaw inertia is closer to a full body length than to the
    // axle spacing; using the wheelbase alone makes the tail step out far too
    // easily under trail braking.
    const inertiaZ = (mass * (bodyLength * bodyLength + track * track)) / 12;
    this.lastYawTorque = yawTorque;
    snap.yawRate += (yawTorque / Math.max(1, inertiaZ)) * dt;
    // Straight-running stability: with little steer demand the loaded front
    // axle would otherwise keep adding yaw moment after a disturbance (e.g.
    // trail braking) and the car would spin by itself.
    const steerDemand = Math.abs(assistOut.steer);
    const stabilityDamping = !assistsEnabled
      ? 0
      : rawInput.handbrake || powerSlide > 0 || reverseSpin
        ? 0.08
        : 0.8 + 3.2 * clamp01(1 - steerDemand * 4);
    snap.yawRate *= Math.exp(-stabilityDamping * dt);
    // The rigid body in the spec cannot yaw faster than the tires can supply
    // centripetal force (v^2/R <= mu*g). Enforce the same bound here so trail
    // braking cannot spin the car beyond the grip limit.
    // No artificial yaw limit in clean-physics mode.
    const yawCap = 6;
    snap.yawRate = clamp(snap.yawRate, -yawCap, yawCap);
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

  private ackermann(w: WheelEntry, steer: number, minTurnRadius: number): number {
    if (Math.abs(steer) < 1e-4) return 0;
    const offset = w.axle.position - this.settings.turnCenter;
    if (Math.abs(offset) < 1e-4) return 0;
    const turnRadius = minTurnRadius / Math.abs(steer);
    const halfTrack = w.axle.trackWidth * 0.5;
    const inner = Math.atan2(offset, turnRadius - halfTrack);
    const outer = Math.atan2(offset, turnRadius + halfTrack);
    return steer > 0 ? (w.side > 0 ? inner : outer) : w.side > 0 ? -inner : -outer;
  }

  private drivenSlip(): number {
    let slip = 0;
    let count = 0;
    for (const w of this.wheels) {
      if (w.axle.driveShare <= 0) continue;
      slip += w.wheel.slipRatio;
      count++;
    }
    return count ? slip / count : 0;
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
