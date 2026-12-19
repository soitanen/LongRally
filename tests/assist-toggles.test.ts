import assert from 'node:assert/strict';
import { assistToggles, createCar, effectiveControls, setAssistsEnabled, simulateCar, type SurfaceGrip } from '../src/physics';

const gravel: SurfaceGrip = { grip: 0.74, rolling: 1.1, rollingResistance: 0.015, drag: 0.0008, roughness: 0.6 };
const dt = 1 / 50;

function reverseDelta(reverseSpin: boolean): number {
  setAssistsEnabled(true);
  assistToggles.reverseSpin = reverseSpin;
  const car = createCar(0, 0, 0);
  for (let i = 0; i < 300; i++) {
    simulateCar(car, { throttle: 0, brake: 1, steer: 0, handbrake: false }, gravel, dt);
  }
  const heading0 = car.heading;
  for (let i = 0; i < 150; i++) {
    simulateCar(car, { throttle: 0, brake: 1, steer: 1, handbrake: false }, gravel, dt);
  }
  return car.heading - heading0;
}

function yawAfterRelease(yawStability: boolean): number {
  setAssistsEnabled(false);
  const car = createCar(0, 0, 0);
  for (let i = 0; i < 300; i++) {
    simulateCar(car, { throttle: 1, brake: 0, steer: 0, handbrake: false }, gravel, dt);
  }
  for (let i = 0; i < 40; i++) {
    simulateCar(car, { throttle: 0, brake: 0, steer: 1, handbrake: false }, gravel, dt);
  }
  const before = car.yawRate;
  setAssistsEnabled(true);
  assistToggles.steering = false;
  assistToggles.traction = false;
  assistToggles.drift = false;
  assistToggles.brakes = false;
  assistToggles.reverseSpin = false;
  assistToggles.yawStability = yawStability;
  for (let i = 0; i < 20; i++) {
    simulateCar(car, { throttle: 0, brake: 0, steer: 0, handbrake: false }, gravel, dt);
  }
  assert.ok(Math.abs(before) > 0.05, 'test setup should leave some yaw rate');
  return car.yawRate;
}

const withReverseSpin = reverseDelta(true);
const withoutReverseSpin = reverseDelta(false);
assert.ok(
  Math.abs(withReverseSpin - withoutReverseSpin) > 0.01,
  `reverse-spin toggle should affect yaw, got ${withReverseSpin} vs ${withoutReverseSpin}`,
);

const withStability = yawAfterRelease(true);
const withoutStability = yawAfterRelease(false);
assert.ok(
  Math.abs(withStability) < Math.abs(withoutStability) * 0.8,
  `yaw damping/cap should reduce yaw, got ${withStability} vs ${withoutStability}`,
);

// Steering assist alone must never cut the throttle while cornering.
function minThrottleInTurn(traction: boolean): number {
  setAssistsEnabled(true);
  assistToggles.steering = true;
  assistToggles.traction = traction;
  assistToggles.drift = false;
  assistToggles.brakes = false;
  assistToggles.reverseSpin = false;
  assistToggles.yawStability = false;
  const car = createCar(0, 0, 0);
  for (let i = 0; i < 400; i++) {
    simulateCar(car, { throttle: 1, brake: 0, steer: 0, handbrake: false }, gravel, dt);
  }
  let minThrottle = 1;
  for (let i = 0; i < 150; i++) {
    simulateCar(car, { throttle: 1, brake: 0, steer: 1, handbrake: false }, gravel, dt);
    minThrottle = Math.min(minThrottle, effectiveControls(car).throttle);
  }
  return minThrottle;
}

const steeringOnlyThrottle = minThrottleInTurn(false);
assert.ok(
  steeringOnlyThrottle > 0.98,
  `steering assist alone should not cut throttle, got ${steeringOnlyThrottle.toFixed(2)}`,
);

// Analog gamepad triggers must pass through immediately, with no keyboard ramp.
{
  setAssistsEnabled(true);
  assistToggles.steering = true;
  assistToggles.traction = true;
  assistToggles.drift = false;
  assistToggles.brakes = false;
  const car = createCar(0, 0, 0);
  simulateCar(car, { throttle: 0.37, brake: 0, steer: 0, handbrake: false, analogThrottle: true }, gravel, dt);
  assert.ok(
    Math.abs(effectiveControls(car).throttle - 0.37) < 0.01,
    `analog throttle should not be ramped, got ${effectiveControls(car).throttle.toFixed(3)}`,
  );
  const brakingCar = createCar(0, 0, 0);
  for (let i = 0; i < 100; i++) {
    simulateCar(brakingCar, { throttle: 1, brake: 0, steer: 0, handbrake: false }, gravel, dt);
  }
  simulateCar(brakingCar, { throttle: 0, brake: 0.42, steer: 0, handbrake: false, analogBrake: true }, gravel, dt);
  assert.ok(
    Math.abs(effectiveControls(brakingCar).brake - 0.42) < 0.01,
    `analog brake should not be ramped, got ${effectiveControls(brakingCar).brake.toFixed(3)}`,
  );
}

// Put the shared toggles back for any later code in this process.
assistToggles.steering = true;
assistToggles.traction = true;
assistToggles.drift = true;
assistToggles.brakes = true;
assistToggles.reverseSpin = true;
assistToggles.yawStability = true;
setAssistsEnabled(false);

console.log('reverse-spin and yaw damping/cap toggles passed');
