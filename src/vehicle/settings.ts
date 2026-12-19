/**
 * Vehicle configuration for the raycast car model.
 *
 * Coordinate convention used inside `src/vehicle/*` is the game's convention:
 *   x = forward, y = right, z = up, heading 0 points along +x.
 *
 * The source spec uses x = right, y = up, z = forward. Where a formula from
 * the spec is quoted, the mapping is (right, up, forward) -> (y, z, x).
 */
import type { CarSpec } from '../physics';
import type { CarModel } from '../carModel';
import { Curve, clamp, curveFromPoints } from './mathx';

export interface TireSettings {
  /** Longitudinal grip curve over slip ratio 0..1. */
  longitudinal: Curve;
  /** Lateral grip curve over slip angle in radians (0..~1.6). */
  lateral: Curve;
  longitudinalRelaxationLength: number;
  lateralRelaxationLength: number;
  rollingResistance: number;
}

export interface AxleSettings {
  /** Forward offset from the centre of mass; positive = front. */
  position: number;
  trackWidth: number;
  /** Height of the suspension mount above the ground reference. */
  mountHeight: number;
  wheelRadius: number;
  wheelMass: number;
  suspensionTravel: number;
  springRate: number;
  damperRate: number;
  antiRollRate: number;
  /** 0 = not driven, 1 = driven (split between wheels). */
  driveShare: number;
  /** 0 = open, 0.5 = limited slip. */
  limitedSlip: number;
  /** open / lsd / welded. */
  diffType: 'open' | 'lsd' | 'welded';
  /** Brake torque share on this axle. */
  brakeShare: number;
  /** Handbrake torque share on this axle. */
  handbrakeShare: number;
  tire: TireSettings;
}

export interface EngineSettings {
  maxTorque: number;
  torqueCurve: Curve;
  idleRpm: number;
  maxRpm: number;
  engineBrakeTorque: number;
  /** Normalised engine-braking curve from car.json. */
  engineBrakeCurve: Curve;
  /** Drivetrain efficiency (fraction of torque reaching the wheels). */
  efficiency: number;
  inertia: number;
}

export interface GearboxSettings {
  ratios: number[];
  reverseRatio: number;
  finalDriveRatio: number;
  shiftUpRpm: number;
  shiftDownRpm: number;
  shiftDelay: number;
  /** km/h, 0 = no limit. */
  speedLimit: number;
}

export interface AssistSettings {
  steering: number;
  traction: number;
  drift: number;
  brakes: number;
}

/** Rigid-body rotational inertia about the centre of mass, kg·m². */
export interface BodyInertia {
  yaw: number;
  pitch: number;
  roll: number;
}

export interface VehicleSettings {
  mass: number;
  /** Centre of mass relative to the car origin: forward/right/up, metres. */
  com: { x: number; y: number; z: number };
  /** Yaw / pitch / roll inertia; can be overridden per car in car.json. */
  bodyInertia: BodyInertia;
  /** Full-lock turning circle diameter, metres. */
  turningCircle: number;
  /** Forward offset of the turn centre from the CoM (negative = behind). */
  turnCenter: number;
  maxBrakeTorque: number;
  maxHandbrakeTorque: number;
  /** 0 = no artificial speed limit. */
  speedLimit: number;
  dragArea: number;
  axles: AxleSettings[];
  engine: EngineSettings;
  gearbox: GearboxSettings;
  assists: AssistSettings;
}

/** Grip curve for a road tire: peak 1.0 at 15% slip, 0.7 when spinning. */
function defaultLongitudinal(): Curve {
  return new Curve([
    [0, 0, 6.6667],
    [0.15, 1.0],
    [1, 0.7, 0.005827],
  ]);
}

/** Grip curve for a road tire: peak 1.05 at ~6 degrees, 0.75 at 90 degrees. */
function defaultLateral(): Curve {
  // Input is the normalised slip angle alpha / (pi/2).
  return new Curve([
    [0, 0, 15.75],
    [0.0667, 1.05],
    [0.2, 1.0, 0],
    [1, 0.75],
  ]);
}

export function defaultTire(rollingResistance = 0.012): TireSettings {
  return {
    longitudinal: defaultLongitudinal(),
    lateral: defaultLateral(),
    longitudinalRelaxationLength: 0.01,
    lateralRelaxationLength: 0.007,
    rollingResistance,
  };
}

/**
 * Build vehicle settings from the existing car spec, optionally enriched by
 * the visual model's wheel/dimension data. Surface grip is applied at runtime
 * (it scales the tire curve peaks), so settings are surface independent.
 */
export function settingsFromCarSpec(spec: CarSpec, model?: CarModel | undefined): VehicleSettings {
  const mass = Math.max(500, spec.mass);
  const wheelbase = Math.max(1.5, spec.wheelbase);
  const frontAxle = spec.frontAxle;
  const rearAxle = spec.rearAxle;
  const tireRadius = Math.max(0.2, spec.tireRadius);

  const trackWidth = model?.wheels?.yOffset
    ? Math.max(1.2, model.wheels.yOffset * 2)
    : model?.dimensions?.width
      ? Math.max(1.2, model.dimensions.width * 0.86)
      : 1.48;
  const mountHeight = model?.dimensions?.rideHeight
    ? Math.max(0.4, 0.45 + model.dimensions.rideHeight * 0.6)
    : 0.67;
  const suspensionTravel = 0.4;
  const springRate = (mass / 4) * (2 * 9.81) / (suspensionTravel * 0.567);
  const damperRate = springRate / 20;

  const frontPosition = frontAxle;
  const rearPosition = -rearAxle;
  // The spec puts the turn centre on the rear axle, not between axles.
  const turnCenter = rearPosition;
  // maxSteer is the full-lock angle of the inner front wheel; the outer wheel
  // gets the smaller Ackermann angle. Convert it to the turn radius of the
  // turn-centre line (rear axle) used by the steering model.
  const lockSteer = clamp(spec.maxSteer, 0.1, 1.4);
  const lockTurnRadius = wheelbase / Math.tan(lockSteer) + trackWidth * 0.5;
  // Default rigid-body inertia (uniform box approximation). Each car can
  // override it in car.json; real cars are not uniform boxes, so tuned values
  // are expected for the handling to feel right.
  const bodyLength = Math.max(wheelbase + 0.8, model?.dimensions?.length ?? wheelbase + 1.8);
  const bodyWidth = Math.max(1.4, model?.dimensions?.width ?? trackWidth * 1.12);
  const bodyHeight = Math.max(1.1, model?.dimensions?.height ?? 1.45);
  const bodyInertia: BodyInertia = {
    yaw: (mass * (bodyLength * bodyLength + bodyWidth * bodyWidth)) / 12,
    pitch: (mass * (bodyLength * bodyLength + bodyHeight * bodyHeight)) / 12,
    roll: (mass * (bodyWidth * bodyWidth + bodyHeight * bodyHeight)) / 12,
  };
  // Controller turning circle at the turn-centre line (smaller than the
  // data-sheet outer-wheel circle). Explicit vehicle.turningCircle overrides it.
  const turningCircle = clamp(2 * lockTurnRadius, 6, 20);

  const torquePoints = spec.torqueCurve.slice().sort((a, b) => a[0] - b[0]);
  const maxTorque = Math.max(1, ...torquePoints.map((p) => p[1]));
  // Normalise over the whole measured curve, not just the redline: several
  // cars have torque samples past redline and collapsing them onto t=1 kills
  // the top end of the curve.
  const curveMaxRpm = Math.max(spec.redlineRpm, torquePoints[torquePoints.length - 1][0]);
  // Peak *power* is torque * rpm, not the torque peak. Upshifts must happen
  // above it to stay in the engine's pulling range, but below the limiter band.
  let peakPowerRpm = spec.idleRpm;
  let peakPower = -1;
  for (const [rpm, torque] of torquePoints) {
    const power = rpm * torque;
    if (power > peakPower) {
      peakPower = power;
      peakPowerRpm = rpm;
    }
  }
  const shiftUpRpm = Math.min(
    spec.redlineRpm - 300,
    Math.max(spec.redlineRpm * 0.88, peakPowerRpm * 1.03),
  );
  const ebPoints = spec.engineBraking.slice().sort((a, b) => a[0] - b[0]);
  const engineBrakeTorque = Math.max(1, ...ebPoints.map((p) => p[1]));
  const engineBrakeCurve = curveFromPoints(
    ebPoints.map(([rpm, tq]) => [
      clamp((rpm - spec.idleRpm) / Math.max(1, curveMaxRpm - spec.idleRpm), 0, 1),
      // Scale the measured curve to the reference car's transmission losses;
      // the raw VAZ braking curve is far stronger than the spec's.
      tq * 0.45 / engineBrakeTorque,
    ] as [number, number]),
  );

  const tire = defaultTire();
  // Slider values from the HUD, when present, override each assist's default
  // strength. The vehicle model only reads `settings.assists`, so this is the
  // single place where UI strengths reach the physics.
  const assistDefaults: AssistSettings = {
    steering: 1,
    traction: 0.3,
    drift: 0.7,
    // Full ABS: a partially applied ABS leaves brake torque above the tire's
    // peak, which locks the axle and kills its lateral grip.
    brakes: 1,
  };
  const diffConfig = (spec as CarSpec).differential ?? {};
  const lsdStrength = clamp(Number(diffConfig.lsdStrength ?? 0.5), 0, 1);
  const axleDiff = (position: number): { type: AxleSettings['diffType']; strength: number } => {
    const raw = position > 0 ? diffConfig.front : diffConfig.rear;
    const type = raw === 'lsd' || raw === 'welded' ? raw : 'open';
    return { type, strength: type === 'open' ? 0 : type === 'welded' ? 1 : lsdStrength };
  };
  const makeAxle = (position: number, driveShare: number, brakeShare: number, handbrakeShare: number): AxleSettings => ({
    ...((() => {
      const d = axleDiff(position);
      return { diffType: d.type, limitedSlip: d.strength };
    })()),
    position,
    trackWidth,
    mountHeight,
    wheelRadius: model?.wheels?.radius ?? tireRadius,
    wheelMass: 20,
    suspensionTravel,
    springRate,
    damperRate,
    antiRollRate: 0,
    driveShare,
    brakeShare,
    handbrakeShare,
    tire: { ...tire },
  });

  // drivetrain from car.json: rwd / fwd / awd (default rwd).
  const dt = (spec as CarSpec & { drivetrain?: string }).drivetrain ?? 'rwd';
  const fwd = dt === 'fwd';
  const awd = dt === 'awd';
  const frontDrive = fwd || awd ? (awd ? 0.5 : 1) : 0;
  const rearDrive = !fwd || awd ? (awd ? 0.5 : 1) : 0;

  return {
    mass,
    // Axle coordinates are +front / -rear; default CoM is the axle midpoint.
    // car.json can move it via weightDistributionFront / comHeight, which
    // changes the static front/rear weight split.
    com: { x: (frontAxle - rearAxle) / 2, y: 0, z: 0.45 },
    bodyInertia,
    turningCircle,
    turnCenter,
    maxBrakeTorque: (spec.brakeForce * tireRadius) / 2,
    // The reference car uses 8000 Nm handbrake vs 4000 Nm foot brake. The
    // stronger handbrake is what actually locks the rear axle for a drift.
    maxHandbrakeTorque: (spec.brakeForce * tireRadius) / 2 * 2,
    speedLimit: 0,
    // Tuned so the VAZ tops out at ~145 km/h in 4th on clean tarmac.
    dragArea: 0.44 + 0.20 * ((model?.dimensions?.width ?? 1.7) / 1.7),
    axles: [
      // Brake torque is split by axle load: this car is front-heavy, and the
      // rear axle unloads further under braking. Giving the rear half of the
      // torque locks it long before the front.
      makeAxle(frontPosition, frontDrive, 1, 0),
      makeAxle(rearPosition, rearDrive, 0.22, 1),
    ],
    engine: {
      maxTorque,
      // The spec's torque curve is evaluated over normalised rpm 0..1.
      torqueCurve: curveFromPoints(
        torquePoints.map(([rpm, tq]) => [
          clamp((rpm - spec.idleRpm) / Math.max(1, curveMaxRpm - spec.idleRpm), 0, 1),
          tq / maxTorque,
        ] as [number, number]),
      ),
      idleRpm: spec.idleRpm,
      maxRpm: spec.redlineRpm,
      engineBrakeTorque,
      engineBrakeCurve,
      efficiency: spec.efficiency,
      inertia: 0.2,
    },
    gearbox: {
      ratios: spec.gears.slice(),
      reverseRatio: spec.reverseRatio,
      finalDriveRatio: spec.finalDrive,
      shiftUpRpm,
      shiftDownRpm: Math.max(spec.idleRpm + 400, spec.redlineRpm * 0.42),
      shiftDelay: 0.4,
      speedLimit: 0,
    },
    assists: {
      ...assistDefaults,
      ...((spec as CarSpec & { assistStrengths?: Partial<AssistSettings> }).assistStrengths ?? {}),
    },
  };
}

/** Settings JSON loader used by car.json's optional `vehicle` block. */
export function mergeVehicleSettings(base: VehicleSettings, raw: any): VehicleSettings {
  if (!raw || typeof raw !== 'object') return base;
  const num = (v: any, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const hasNum = (v: any) => v !== undefined && v !== null && Number.isFinite(Number(v));
  const frontX = Math.max(...base.axles.map((a) => a.position));
  const rearX = Math.min(...base.axles.map((a) => a.position));
  const axleSpan = Math.max(0.5, frontX - rearX);
  const com = { ...base.com };
  if (raw.com && typeof raw.com === 'object') {
    if (hasNum(raw.com.x)) com.x = Number(raw.com.x);
    if (hasNum(raw.com.y)) com.y = Number(raw.com.y);
    if (hasNum(raw.com.z)) com.z = Number(raw.com.z);
  }
  // Front static weight share is easier to reason about than a raw CoM offset.
  if (hasNum(raw.weightDistributionFront)) {
    const frontShare = clamp(Number(raw.weightDistributionFront), 0.2, 0.8);
    com.x = rearX + frontShare * axleSpan;
  }
  if (hasNum(raw.comHeight)) com.z = Math.max(0.2, Number(raw.comHeight));
  const inertiaRaw = raw.inertia && typeof raw.inertia === 'object' ? raw.inertia : null;
  const bodyInertia = inertiaRaw
    ? {
        yaw: Math.max(100, num(inertiaRaw.yaw, base.bodyInertia.yaw)),
        pitch: Math.max(100, num(inertiaRaw.pitch, base.bodyInertia.pitch)),
        roll: Math.max(50, num(inertiaRaw.roll, base.bodyInertia.roll)),
      }
    : base.bodyInertia;
  const out: VehicleSettings = {
    ...base,
    mass: num(raw.mass, base.mass),
    com,
    bodyInertia,
    turningCircle: num(raw.turningCircle, base.turningCircle),
    turnCenter: num(raw.turnCenter, base.turnCenter),
    maxBrakeTorque: num(raw.maxBrakeTorque, base.maxBrakeTorque),
    maxHandbrakeTorque: num(raw.maxHandbrakeTorque, base.maxHandbrakeTorque),
    speedLimit: num(raw.speedLimit, base.speedLimit),
    dragArea: num(raw.dragArea, base.dragArea),
    assists: { ...base.assists, ...(raw.assists ?? {}) },
    engine: { ...base.engine, ...(raw.engine ?? {}) },
    gearbox: { ...base.gearbox, ...(raw.gearbox ?? {}), speedLimit: num(raw.speedLimit, num(raw.gearbox?.speedLimit, base.gearbox.speedLimit)) },
    axles: base.axles.map((axle, i) => {
      const a = Array.isArray(raw.axles) ? raw.axles[i] : undefined;
      return a ? { ...axle, ...a } : axle;
    }),
  };
  return out;
}
