import assert from 'node:assert/strict';
import { createCar, debugVehicle, getActiveCarSpec, setActiveCar, setAssistsEnabled, simulateCar, speedKmh } from '../src/physics';
import { settingsFromCarSpec } from '../src/vehicle/settings';
import { Vehicle } from '../src/vehicle/vehicle';

// Measurement runs use the tuned assist configuration.
setAssistsEnabled(true);
import type { CarInput, SurfaceGrip } from '../src/physics';

/**
 * The five measurement runs prescribed by Vehicle Fundamentals v1.5.0
 * (/together/measuring/). All use the fixed 50 Hz vehicle step.
 */
const gravel: SurfaceGrip = { grip: 0.74, rolling: 1.1, drag: 0.0008, roughness: 0.6 };
const tarmac: SurfaceGrip = { grip: 1.02, rolling: 0.55, drag: 0.00055, roughness: 0.1 };
const dt = 1 / 50;
const idle: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const input = (patch: Partial<CarInput>): CarInput => ({ ...idle, ...patch });

function step(car: ReturnType<typeof createCar>, value: CarInput, surface = tarmac): void {
  simulateCar(car, value, surface, dt);
}

// 1. 0 -> 100 km/h: time, wheel slip at launch, shift points.
{
  const car = createCar(0, 0, 0);
  let t = 0;
  let launchSlip = 0;
  let shifts: number[] = [];
  let gear = car.gear;
  let reached = -1;
  while (t < 90 && reached < 0) {
    step(car, input({ throttle: 1 }));
    t += dt;
    if (t < 1) launchSlip = Math.max(launchSlip, Math.abs(car.slip));
    if (car.gear !== gear) {
      shifts.push(t);
      gear = car.gear;
    }
    if (speedKmh(car) >= 100) reached = t;
  }
  assert.ok(reached > 0, 'car must reach 100 km/h');
  // Spec lower bound: v / (mu * g * 0.5) ~ 5.7 s at mu = 1.
  assert.ok(reached > 5.7, `0-100 too fast: ${reached.toFixed(1)} s`);
  assert.ok(reached < 60, `0-100 too slow: ${reached.toFixed(1)} s`);
  console.log(
    `0-100: ${reached.toFixed(1)} s, launch slip ${launchSlip.toFixed(2)} rad, shifts @ ${shifts.map((s) => s.toFixed(1)).join(', ')} s`,
  );
}

// 2. Top speed: balance of wheel torque, drag and rolling resistance.
{
  const car = createCar(0, 0, 0);
  for (let i = 0; i < 3000; i++) step(car, input({ throttle: 1 }));
  const top = speedKmh(car);
  const before = top;
  for (let i = 0; i < 250; i++) step(car, input({ throttle: 1 }));
  const after = speedKmh(car);
  assert.ok(top > 90 && top < 160, `top speed ${top.toFixed(1)} km/h`);
  assert.ok(Math.abs(after - before) < 8, `top speed should settle, ${before.toFixed(1)} -> ${after.toFixed(1)}`);
  console.log(`top speed: ${after.toFixed(1)} km/h in gear ${car.gear} @ ${car.rpm.toFixed(0)} rpm`);
}

// 3. 100 -> 0 km/h braking distance. Spec ideal: v^2/(2*mu*g).
{
  const car = createCar(0, 0, 0);
  while (speedKmh(car) < 100) step(car, input({ throttle: 1 }));
  const x0 = car.x;
  let distance = 0;
  let t = 0;
  while (speedKmh(car) > 1 && t < 30) {
    step(car, input({ brake: 1 }));
    t += dt;
    distance = car.x - x0;
  }
  assert.ok(distance > 20 && distance < 100, `100-0 distance ${distance.toFixed(1)} m`);
  console.log(`100-0: ${distance.toFixed(1)} m in ${t.toFixed(1)} s`);
}

// 4. Sustained circle: peak lateral acceleration and slip angles.
{
  const car = createCar(0, 0, 0);
  while (speedKmh(car) < 60) step(car, input({ throttle: 1 }));
  let maxG = 0;
  let maxSlip = 0;
  let heading = car.heading;
  for (let i = 0; i < 400; i++) {
    const throttle = speedKmh(car) < 60 ? 0.4 : 0.15;
    step(car, input({ throttle, steer: 1 }));
    const speed = Math.hypot(car.vx, car.vy);
    if (Math.abs(car.yawRate) > 0.01) maxG = Math.max(maxG, (speed * Math.abs(car.yawRate)) / 9.81);
    maxSlip = Math.max(maxSlip, Math.abs(car.slip));
    heading = car.heading;
  }
  assert.ok(Number.isFinite(heading), 'heading finite');
  assert.ok(maxG > 0.35 && maxG < 1.3, `lateral g ${maxG.toFixed(2)}`);
  assert.ok(maxSlip < 0.5, `slip angle ${maxSlip.toFixed(2)} rad`);
  console.log(`circle: ${maxG.toFixed(2)} g peak, ${((maxSlip * 180) / Math.PI).toFixed(0)} deg slip`);
}

// 5. Handbrake drift: real slide, then recoverable with counter-steer.
{
  const car = createCar(0, 0, 0);
  while (speedKmh(car) < 70) step(car, input({ throttle: 1 }), gravel);
  let maxSlip = 0;
  // The rear needs ~1 s of handbrake to lock and swing the tail out.
  for (let i = 0; i < 60; i++) {
    step(car, input({ throttle: 0.2, steer: 1, handbrake: true }), gravel);
    maxSlip = Math.max(maxSlip, Math.abs(car.slip));
  }
  for (let i = 0; i < 100; i++) {
    step(car, input({ throttle: 0.6, steer: -0.5 }), gravel);
    maxSlip = Math.max(maxSlip, Math.abs(car.slip));
  }
  assert.ok(maxSlip > 0.5, `drift slip ${maxSlip.toFixed(2)} rad`);
  assert.ok(Math.abs(car.slip) < 1.6, 'car should not end in a permanent spin');
  console.log(`drift: peak ${((maxSlip * 180) / Math.PI).toFixed(0)} deg, final ${((car.slip * 180) / Math.PI).toFixed(0)} deg`);
}

// 6. Drivetrain and wheel spin: AWD car at full lock must spin driven wheels.
{
  setActiveCar('mitsubishi-evo-x');
  const car = createCar(0, 0, 0);
  let sawSpin = false;
  let maxSlipRatio = 0;
  let maxYaw = 0;
  for (let i = 0; i < 100; i++) {
    step(car, input({ throttle: 1, steer: 1 }), gravel);
    const vehicle = debugVehicle(car);
    const wheels = (vehicle as any)?.wheels ?? [];
    if (wheels.some((w: any) => w.axle.driveShare > 0 && w.wheel.isSpinning)) sawSpin = true;
    for (const w of wheels) {
      if (w.axle.driveShare > 0) maxSlipRatio = Math.max(maxSlipRatio, Math.abs(w.wheel.slipRatio));
    }
    maxYaw = Math.max(maxYaw, Math.abs(car.yawRate));
  }
  assert.ok(sawSpin, 'AWD driven wheels should spin under full throttle');
  assert.ok(maxSlipRatio > 0.2, `wheel slip ratio ${maxSlipRatio.toFixed(2)}`);
  assert.ok(maxYaw > 0.8, `power oversteer yaw ${maxYaw.toFixed(2)} rad/s`);
  console.log(
    `drivetrain: AWD wheel spin ${maxSlipRatio.toFixed(2)} slip ratio, yaw ${maxYaw.toFixed(2)} rad/s`,
  );
  setActiveCar('vaz-21053');
}

// 7. Classic reverse spin: reversing with full lock must allow a 180 turn.
{
  setActiveCar('vaz-21053');
  const car = createCar(0, 0, 0);
  while (speedKmh(car) < 20) step(car, input({ brake: 1 }), gravel);
  const heading0 = car.heading;
  let maxYaw = 0;
  for (let i = 0; i < 175; i++) {
    step(car, input({ brake: 1, steer: 1 }), gravel);
    maxYaw = Math.max(maxYaw, Math.abs(car.yawRate));
  }
  const turned = Math.abs(car.heading - heading0);
  assert.ok(turned > Math.PI * 0.9, `reverse spin ${((turned * 180) / Math.PI).toFixed(0)} deg`);
  assert.ok(maxYaw > 0.8, `reverse spin yaw ${maxYaw.toFixed(2)} rad/s`);
  console.log(
    `reverse spin: ${((turned * 180) / Math.PI).toFixed(0)} deg, peak yaw ${maxYaw.toFixed(2)} rad/s`,
  );
  setActiveCar('vaz-21053');
}

// 8. Suspension and a jump over a crest: spring/damper contact from the
// terrain height, heave/pitch integration, airborne phase and landing.
{
  setActiveCar('mitsubishi-evo-x');
  const ground = (x: number, _y: number) => {
    const q = (x - 30) / 2;
    const h = 0.7 * Math.exp(-q * q);
    return { height: h, gx: -q * h, gy: 0 };
  };
  const vehicle = new Vehicle(settingsFromCarSpec(getActiveCarSpec()), ground);
  const car = createCar(0, 0, 0);
  vehicle.reset(car, 0, 0, 0);
  const surface = { grip: 1.02, rolling: 0.55, drag: 0.00055, roughness: 0.1 };
  let maxAir = 0;
  let maxVz = 0;
  let maxPitch = 0;
  let landed = false;
  for (let i = 0; i < 1500; i++) {
    vehicle.simulate(car, input({ throttle: 1 }), surface, dt);
    const air = car.z - ground(car.x, car.y).height;
    maxAir = Math.max(maxAir, air);
    maxVz = Math.max(maxVz, car.vz);
    maxPitch = Math.max(maxPitch, Math.abs(car.pitch));
    if (maxAir > 0.3 && air < 0.15 && car.x > 35) landed = true;
    assert.ok(Number.isFinite(car.z) && Number.isFinite(car.vz), 'vertical state finite');
  }
  assert.ok(maxAir > 0.3, `car should leave the ground, max air ${maxAir.toFixed(2)} m`);
  assert.ok(maxVz > 0.5, `upward launch speed ${maxVz.toFixed(2)} m/s`);
  assert.ok(maxPitch > 0.02, `pitch should react to the crest, ${maxPitch.toFixed(3)} rad`);
  assert.ok(landed, 'car must land back on the ground');
  console.log(
    `suspension/jump: air ${maxAir.toFixed(2)} m, vz ${maxVz.toFixed(2)} m/s, pitch ${maxPitch.toFixed(2)} rad`,
  );
  setActiveCar('vaz-21053');
}

console.log('vehicle measurement tests passed');
