import { clamp } from './math';
import { Vehicle } from './vehicle/vehicle';
export { setAssistsEnabled, assistsEnabled, assistToggles, assistParams } from './vehicle/assists';
import { mergeVehicleSettings, settingsFromCarSpec, type VehicleSettings } from './vehicle/settings';

export interface CarInput {
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** -1 (left) .. 1 (right) */
  steer: number;
  handbrake: boolean;
  /** Optional: W+S at low speed performs a burnout. */
  burnout?: number;
  /** True when throttle/brake came from an analog gamepad trigger: no pedal ramp. */
  analogThrottle?: boolean;
  analogBrake?: boolean;
}

export interface CarState {
  x: number;
  y: number;
  heading: number;
  vx: number;
  vy: number;
  yawRate: number;
  /** World elevation of the chassis reference point (m). */
  z: number;
  /** Vertical velocity of the chassis (m/s). */
  vz: number;
  /** Body pitch: positive = nose up (rad). */
  pitch: number;
  /** Body roll: positive = right side up (rad). */
  roll: number;
  pitchRate: number;
  rollRate: number;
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
  /** Gameplay surface scalar retained for audio/visual tuning. */
  rolling: number;
  /** Additive tire rolling-resistance coefficient from the fundamentals model. */
  rollingResistance?: number;
  drag: number;
  roughness: number;
}

export interface CarSpec {
  name: string;
  /** Which axle(s) receive drive torque in the vehicle model. */
  drivetrain?: 'rwd' | 'fwd' | 'awd';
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
  /** Optional differential configuration from car.json. */
  differential?: { front?: string; rear?: string; lsdStrength?: number };
  /** Optional Vehicle Fundamentals settings block from car.json. */
  vehicle?: unknown;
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
  drivetrain: 'rwd',
  differential: { front: 'open', rear: 'open' },
  vehicle: {
    weightDistributionFront: 0.54,
    comHeight: 0.52,
    inertia: { yaw: 1700, pitch: 1850, roll: 420 },
  },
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
  drivetrain: 'fwd',
  differential: { front: 'lsd', rear: 'open', lsdStrength: 0.5 },
  vehicle: {
    weightDistributionFront: 0.62,
    comHeight: 0.49,
    inertia: { yaw: 1500, pitch: 1450, roll: 400 },
  },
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
  drivetrain: 'awd',
  differential: { front: 'open', rear: 'lsd', lsdStrength: 0.5 },
  vehicle: {
    weightDistributionFront: 0.57,
    comHeight: 0.52,
    inertia: { yaw: 2800, pitch: 2800, roll: 650 },
  },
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
    z: 0, vz: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0,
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
  car.z = activeGroundZ(x, y);
  car.vz = 0; car.pitch = 0; car.roll = 0; car.pitchRate = 0; car.rollRate = 0;
  car.steer = 0; car.slip = 0; car.slide = 0;
  car.gLong = 0; car.gLat = 0;
  car.rpm = spec.idleRpm;
  car.gear = 1;
  vehicles.get(car)?.reset(car, x, y, heading);
}

export interface SlopeInfo {
  /** Elevation gradient along car forward direction (positive = uphill). */
  gradeForward?: number;
}

/**
 * Vehicles are keyed by CarState so each car (player and AI traffic) keeps its
 * own wheel spin, gearbox and assist state. The underlying spec is stored too:
 * switching cars with setActiveCar must rebuild the vehicle.
 */
const vehicles = new WeakMap<CarState, Vehicle>();
const vehicleSpecs = new WeakMap<CarState, CarSpec>();
/** Ground height under the last constructed/looked-up vehicle. */
let activeGroundZ: (x: number, y: number) => number = () => 0;

export interface GroundQuerySample {
  height: number;
  gx: number;
  gy: number;
}

let worldGround: ((x: number, y: number) => GroundQuerySample) | null = null;

/** Supply the real terrain to the vehicle model (called when a track loads). */
export function setGroundQuery(query: ((x: number, y: number) => GroundQuerySample) | null): void {
  worldGround = query;
  activeGroundZ = query ? (x, y) => query(x, y).height : () => 0;
}

function vehicleFor(car: CarState, spec: CarSpec): Vehicle {
  const cached = vehicles.get(car);
  if (cached && vehicleSpecs.get(car) === spec) return cached;
  const raw = (spec as CarSpec & { vehicle?: unknown }).vehicle;
  const model = (spec as CarSpec & { model?: any }).model;
  let settings: VehicleSettings = settingsFromCarSpec(spec, model);
  if (raw) settings = mergeVehicleSettings(settings, raw);
  const groundState = { value: 0, heading: 0 };
  const v = new Vehicle(settings, (x: number, y: number) => {
    if (worldGround) return worldGround(x, y);
    const along = groundState.value;
    return {
      height: along * (x * Math.cos(groundState.heading) + y * Math.sin(groundState.heading)),
      gx: along * Math.cos(groundState.heading),
      gy: along * Math.sin(groundState.heading),
    };
  }, groundState);
  activeGroundZ = (x, y) => v.groundHeightAt(x, y);
  vehicles.set(car, v);
  vehicleSpecs.set(car, spec);
  return v;
}

/** Advances the car. Physics runs at a fixed 50 Hz inside the vehicle. */
export function simulateCar(
  car: CarState,
  input: CarInput,
  surface: SurfaceGrip,
  dt: number,
  slope: SlopeInfo = {},
  wheelSurfaceQuery?: (x: number, y: number) => SurfaceGrip,
): void {
  if (!(dt > 0)) return;
  const spec = activeSpec;
  const v = vehicleFor(car, spec);
  // The ground query reads these two values during this call.
  v.groundState.value = clamp(slope.gradeForward ?? 0, -0.45, 0.45);
  v.groundState.heading = car.heading;
  v.simulate(car, input, surface, dt, wheelSurfaceQuery);
}

/** Diagnostic access to the vehicle instance backing a car. */
export function debugVehicle(car: CarState): Vehicle | undefined {
  return vehicles.get(car);
}

export interface WheelLoadsInfo {
  /** Car mass in kg. */
  mass: number;
  /** Vertical load on each wheel in kg-force: [front-left, front-right, rear-left, rear-right]. */
  wheels: [number, number, number, number];
}

/** Current load on each wheel for the HUD (kg-force and percent of mass). */
export function wheelLoads(car: CarState): WheelLoadsInfo {
  const v = debugVehicle(car);
  if (!v) {
    const mass = activeSpec.mass;
    const rest = mass / 4;
    return { mass, wheels: [rest, rest, rest, rest] };
  }
  return { mass: v.settings.mass, wheels: v.wheelLoadsKg() };
}

/** Control values after pedal ramps and assists — what the physics actually got. */
export function effectiveControls(car: CarState): {
  steer: number;
  throttle: number;
  brake: number;
  handbrake: number;
} {
  return debugVehicle(car)?.lastEffectiveInput ?? {
    steer: car.steer,
    throttle: 0,
    brake: 0,
    handbrake: 0,
  };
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
