import assert from 'node:assert/strict';
import { Curve, ScaledCurve } from '../src/vehicle/mathx';
import { defaultTire, settingsFromCarSpec } from '../src/vehicle/settings';
import { TireWheel } from '../src/vehicle/tire';
import { VAZ_21053, createCar, debugVehicle, setAssistsEnabled, simulateCar, type SurfaceGrip } from '../src/physics';

const asphalt: SurfaceGrip = { grip: 1, rolling: 0, rollingResistance: 0, drag: 0, roughness: 0 };
const gravel: SurfaceGrip = { grip: 0.74, rolling: 1, rollingResistance: 0.015, drag: 0, roughness: 0 };
const dt = 1 / 50;

// Scaled curves must report the scaled peak as well as scaled samples.
{
  const curve = new Curve([[0, 0, 6.6667], [0.15, 1], [1, 0.7, 0.005827]]);
  const scaled = new ScaledCurve(curve, 0.74);
  assert.ok(Math.abs(scaled.peakValue() - 0.74) < 1e-9);
}

// Every wheel receives its own ground material, and peak torque/steering
// properties follow that wheel's material rather than a vehicle-wide average.
{
  setAssistsEnabled(false);
  const car = createCar(0, 0, 0);
  simulateCar(
    car,
    { throttle: 0, brake: 0, steer: 0, handbrake: false },
    asphalt,
    dt,
    {},
    (x) => (x >= 0 ? gravel : asphalt),
  );
  const vehicle = debugVehicle(car) as any;
  const wheelEntries = vehicle.wheels as Array<{ worldX: number; wheel: TireWheel }>;
  assert.equal(wheelEntries.length, 4);
  const gravelWheels = wheelEntries.filter((w) => w.wheel.surfaceGrip === gravel.grip);
  const asphaltWheels = wheelEntries.filter((w) => w.wheel.surfaceGrip === asphalt.grip);
  assert.equal(gravelWheels.length, 2, 'front pair should sample gravel');
  assert.equal(asphaltWheels.length, 2, 'rear pair should sample asphalt');
  for (const entry of gravelWheels) {
    assert.ok(Math.abs(entry.wheel.lateralPeak - defaultTire().lateral.peakValue() * gravel.grip) < 1e-9);
    assert.equal(entry.wheel.surfaceRollingResistance, gravel.rollingResistance);
  }
}

// Differential strength and CoM geometry are kept from the car config.
{
  const tuned = settingsFromCarSpec({
    ...VAZ_21053,
    differential: { front: 'lsd', rear: 'lsd', lsdStrength: 0.25 },
  });
  assert.equal(tuned.axles[0].limitedSlip, 0.25);
  assert.equal(tuned.axles[1].limitedSlip, 0.25);
  assert.ok(tuned.com.x < 0, 'the axle midpoint is negative for a front-positive/rear-negative coordinate system');
}

// ABS must use the gravel-scaled peak: it may not authorize more brake
// torque than that wheel's actual tire peak.
{
  setAssistsEnabled(true);
  const car = createCar(0, 0, 0);
  for (let i = 0; i < 600; i++) {
    simulateCar(car, { throttle: 1, brake: 0, steer: 0, handbrake: false }, gravel, dt);
  }
  let worstBrakeShare = 0;
  for (let i = 0; i < 300 && Math.hypot(car.vx, car.vy) > 0.5; i++) {
    simulateCar(car, { throttle: 0, brake: 1, steer: 0, handbrake: false }, gravel, dt);
    const vehicle = debugVehicle(car) as any;
    for (const entry of vehicle.wheels as Array<{ grounded: boolean; load: number; wheel: TireWheel }>) {
      if (!entry.grounded || entry.load <= 0) continue;
      worstBrakeShare = Math.max(worstBrakeShare, entry.wheel.appliedBrake / entry.wheel.peakTorque(entry.load));
    }
  }
  assert.ok(worstBrakeShare <= 1.00001, `ABS brake torque exceeds tire peak: ${worstBrakeShare}`);
  setAssistsEnabled(false);
}

// Rolling tires share their longitudinal/lateral budget through the friction
// circle even when ABS is not active.
{
  const wheel = new TireWheel(defaultTire(), 0.3, 20);
  const force = wheel.simulate({
    forwardSpeed: 8,
    sideSpeed: 2.5,
    load: 3000,
    suspensionForce: 3000,
    normal: { x: 0, y: 0, z: 1 },
    driveShare: 1,
    driveTorque: 500,
    brakeTorque: 0,
    handbrakeTorque: 0,
    drivelineInertia: 0,
    spinBrake: 0,
    grounded: true,
    assists: { antiLock: 0, corneringBrakes: 0, driftGrip: 0, driftIntent: 0 },
    dt,
  });
  const combined = Math.hypot(
    wheel.longitudinalGrip / wheel.settings.longitudinal.peakValue(),
    wheel.lateralGrip / wheel.lateralPeak,
  );
  assert.ok(combined <= 1.00001, `friction-circle share should be <= 1, got ${combined}`);
  assert.ok(Number.isFinite(force.longitudinal) && Number.isFinite(force.lateral));
}

console.log('per-wheel surfaces and tire-model regression tests passed');
