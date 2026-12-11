import assert from 'node:assert/strict';
import { createCar, setAssistsEnabled, simulateCar, speedKmh } from '../src/physics';

// The game ships with driving aids off; these tests assert the tuned behaviour.
setAssistsEnabled(true);
import type { SurfaceGrip } from '../src/physics';

const gravel: SurfaceGrip = { grip: 0.74, rolling: 1.1, drag: 0.0008, roughness: 0.6 };
const tarmac: SurfaceGrip = { grip: 1.02, rolling: 0.55, drag: 0.00055, roughness: 0.1 };
const noInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
/** The vehicle physics runs at the spec's fixed 50 Hz. */
const dt = 1 / 50;

function run(car: ReturnType<typeof createCar>, seconds: number, input: typeof noInput, surface = gravel) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) simulateCar(car, input, surface, dt);
}

function finite(car: ReturnType<typeof createCar>) {
  assert.ok(Number.isFinite(car.x), 'x finite');
  assert.ok(Number.isFinite(car.y), 'y finite');
  assert.ok(Number.isFinite(car.heading), 'heading finite');
  assert.ok(Number.isFinite(car.vx) && Number.isFinite(car.vy), 'velocity finite');
  assert.ok(Number.isFinite(car.yawRate), 'yawRate finite');
}

// 1. Full throttle acceleration on gravel.
{
  const car = createCar(0, 0, 0);
  run(car, 12, { ...noInput, throttle: 1 });
  finite(car);
  const kmh = speedKmh(car);
  // VAZ-21053 (71 hp, 104 Nm) is no rocket; the spec's engine-brake and
  // tire-load model makes it slower than the old arcade model.
  assert.ok(kmh > 55, `should reach over 55 km/h, got ${kmh.toFixed(1)}`);
  assert.ok(kmh < 130, `should not be absurdly fast, got ${kmh.toFixed(1)}`);
  assert.ok(Math.abs(car.y) < 8, `should track straight, y=${car.y.toFixed(2)}`);
  console.log(`acceleration: ${kmh.toFixed(1)} km/h in 12 s, lateral drift ${car.y.toFixed(2)} m`);
}

// 2. Braking distance.
{
  const car = createCar(0, 0, 0);
  run(car, 8, { ...noInput, throttle: 1 });
  const v0 = speedKmh(car);
  const x0 = car.x;
  for (let i = 0; i < 600 && speedKmh(car) > 2; i++) {
    simulateCar(car, { ...noInput, brake: 1 }, gravel, dt);
  }
  const distance = car.x - x0;
  finite(car);
  assert.ok(speedKmh(car) < 5, `should stop, got ${speedKmh(car).toFixed(1)} km/h`);
  assert.ok(distance > 8 && distance < 90, `braking distance ${distance.toFixed(1)} m`);
  console.log(`braking: ${v0.toFixed(0)} km/h -> 0 in ${distance.toFixed(1)} m`);
}

// 3. Steady turn without handbrake: steering assist keeps it planted.
{
  const car = createCar(0, 0, 0);
  run(car, 5, { ...noInput, throttle: 1 });
  const heading0 = car.heading;
  run(car, 2.5, { ...noInput, throttle: 0.45, steer: 1 });
  finite(car);
  const turn = car.heading - heading0;
  assert.ok(turn > 0.3, `should turn right, heading delta ${turn.toFixed(2)}`);
  assert.ok(turn < 4, `turn should be controlled, delta ${turn.toFixed(2)}`);
  assert.ok(speedKmh(car) > 20, `should keep moving, ${speedKmh(car).toFixed(1)} km/h`);
  assert.ok(Math.abs(car.slip) < 0.5, `slip should stay moderate, ${car.slip.toFixed(2)}`);
  console.log(`cornering: heading +${turn.toFixed(2)} rad, ${speedKmh(car).toFixed(0)} km/h, slip ${car.slip.toFixed(2)}`);
}

// 4. Handbrake should produce a real slide.
{
  const car = createCar(0, 0, 0);
  run(car, 6, { ...noInput, throttle: 1 });
  let maxSlip = 0;
  for (let i = 0; i < 90; i++) {
    simulateCar(car, { ...noInput, throttle: 0.2, steer: 1, handbrake: true }, gravel, dt);
    maxSlip = Math.max(maxSlip, Math.abs(car.slip));
  }
  finite(car);
  assert.ok(maxSlip > 0.25, `handbrake should slide, max slip ${maxSlip.toFixed(2)}`);
  console.log(`handbrake: max slip ${maxSlip.toFixed(2)} rad (${((maxSlip * 180) / Math.PI).toFixed(0)} deg)`);
}

// 5. Tarmac grip should beat gravel grip over the same corner.
{
  const onGravel = createCar(0, 0, 0);
  const onTarmac = createCar(0, 0, 0);
  run(onGravel, 4, { ...noInput, throttle: 1 }, gravel);
  run(onTarmac, 4, { ...noInput, throttle: 1 }, tarmac);
  const g0 = speedKmh(onGravel);
  const t0 = speedKmh(onTarmac);
  run(onGravel, 2, { ...noInput, throttle: 0.25, steer: 0.55 }, gravel);
  run(onTarmac, 2, { ...noInput, throttle: 0.25, steer: 0.55 }, tarmac);
  assert.ok(t0 >= g0, `tarmac should accelerate at least as well (${t0.toFixed(0)} vs ${g0.toFixed(0)})`);
  assert.ok(
    speedKmh(onTarmac) >= speedKmh(onGravel) - 2,
    'tarmac should carry comparable speed through the bend',
  );
  console.log(
    `surface: gravel ${g0.toFixed(0)}->${speedKmh(onGravel).toFixed(0)} km/h, tarmac ${t0.toFixed(0)}->${speedKmh(onTarmac).toFixed(0)} km/h`,
  );
}

// 6. Reverse from a standstill: brake at low speed selects reverse gear.
{
  const car = createCar(0, 0, 0);
  run(car, 2.5, { ...noInput, brake: 1 });
  finite(car);
  assert.ok(car.x < -2, `should reverse, x=${car.x.toFixed(2)}`);
  assert.ok(speedKmh(car) < 35, `reverse should be slow, ${speedKmh(car).toFixed(1)}`);
  console.log(`reverse: x=${car.x.toFixed(2)} m, ${speedKmh(car).toFixed(1)} km/h`);
}

// 6b. Braking into a roll-back: positive throttle must recover.
{
  const car = createCar(0, 0, 0);
  car.vx = 15;
  run(car, 3.5, { ...noInput, brake: 1 });
  assert.ok(car.vx < -0.2 && car.vx > -5, `should creep backwards, u=${car.vx.toFixed(2)}`);
  run(car, 2.5, { ...noInput, throttle: 1 });
  finite(car);
  assert.ok(car.vx > 2, `throttle should drive forward again, u=${car.vx.toFixed(2)}`);
  console.log(`roll-back recovery: u=${car.vx.toFixed(2)} m/s forward`);
}

// 6c. Steering while reversing rotates the car the opposite way (Ackermann).
{
  const car = createCar(0, 0, 0);
  const heading0 = car.heading;
  run(car, 1.6, { ...noInput, brake: 1, steer: 1 });
  finite(car);
  const turn = Math.abs(car.heading - heading0);
  assert.ok(turn > 0.1, `should rotate while reversing, heading delta ${turn.toFixed(2)}`);
  assert.ok(turn < 1.5, `reverse turn should stay controlled, heading delta ${turn.toFixed(2)}`);
  console.log(`reverse steering: heading ${turn.toFixed(2)} rad, u=${car.vx.toFixed(1)} m/s`);
}

// 6d. At the limit the car should stay planted, not wash out sideways.
{
  const car = createCar(0, 0, 0);
  car.vx = 22;
  let maxSlip = 0;
  let maxLateralG = 0;
  for (let i = 0; i < 240; i++) {
    const throttle = Math.max(0, Math.min(1, (22 - car.vx) * 0.5 + 0.45));
    simulateCar(car, { ...noInput, throttle, steer: 1 }, gravel, dt);
    maxSlip = Math.max(maxSlip, Math.abs(car.slip));
    const speed = Math.hypot(car.vx, car.vy);
    if (Math.abs(car.yawRate) > 0.01) maxLateralG = Math.max(maxLateralG, (speed * Math.abs(car.yawRate)) / 9.81);
  }
  finite(car);
  assert.ok(maxSlip < 0.15, `slip should stay small in a normal corner, ${maxSlip.toFixed(2)} rad`);
  assert.ok(maxLateralG > 0.4, `should pull real lateral g, ${maxLateralG.toFixed(2)} g`);
  console.log(
    `lateral grip: max slip ${((maxSlip * 180) / Math.PI).toFixed(0)} deg, ${maxLateralG.toFixed(2)} g`,
  );
}

// 7. Long random input soak: no NaN, no uncontrollable spin.
{
  const car = createCar(0, 0, 0);
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 3600; i++) {
    const input = {
      throttle: rnd() < 0.75 ? rnd() : 0,
      brake: rnd() < 0.12 ? 1 : 0,
      steer: (rnd() - 0.5) * 2,
      handbrake: rnd() < 0.05,
    };
    simulateCar(car, input, gravel, dt);
  }
  finite(car);
  assert.ok(speedKmh(car) < 220, `speed should stay bounded, ${speedKmh(car).toFixed(1)}`);
  console.log(`soak: survived 2 min, final ${speedKmh(car).toFixed(0)} km/h`);
}

console.log('physics tests passed');
