import assert from 'node:assert/strict';
import { createCar, debugVehicle, getActiveCarSpec, resetCar, setAssistsEnabled, simulateCar, speedKmh, wheelLoads } from '../src/physics';
import type { SurfaceGrip } from '../src/physics';

/** Production default: every driving aid and the yaw stabiliser is off. */
setAssistsEnabled(false);

const gravel: SurfaceGrip = { grip: 0.74, rolling: 1.1, drag: 0.0008, roughness: 0.6 };
const tarmac: SurfaceGrip = { grip: 1.02, rolling: 0.55, drag: 0.00055, roughness: 0.1 };
const noInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const dt = 1 / 50;

function run(car: ReturnType<typeof createCar>, seconds: number, input: typeof noInput, surface = gravel) {
  for (let i = 0; i < Math.round(seconds / dt); i++) simulateCar(car, input, surface, dt);
}

// Acceleration and finite vertical state without any assists.
{
  const car = createCar(0, 0, 0);
  run(car, 12, { ...noInput, throttle: 1 }, tarmac);
  assert.ok(speedKmh(car) > 60, `clean accel ${speedKmh(car).toFixed(1)} km/h`);
  for (const v of [car.z, car.vz, car.pitch, car.roll, car.yawRate, car.gLong, car.gLat]) {
    assert.ok(Number.isFinite(v), 'finite state');
  }
  console.log(`clean accel: ${speedKmh(car).toFixed(1)} km/h, z ${car.z.toFixed(3)}, pitch ${car.pitch.toFixed(3)}`);
}

// Braking to a stop on tarmac.
{
  const car = createCar(0, 0, 0);
  run(car, 8, { ...noInput, throttle: 1 }, tarmac);
  for (let i = 0; i < 600 && speedKmh(car) > 1; i++) simulateCar(car, { ...noInput, brake: 1 }, tarmac, dt);
  assert.ok(speedKmh(car) < 5, `clean braking ${speedKmh(car).toFixed(1)} km/h`);
  console.log(`clean braking: stopped at ${speedKmh(car).toFixed(1)} km/h`);
}

// Reset restores pose and all new vertical channels.
{
  const car = createCar(0, 0, 0);
  run(car, 2, { ...noInput, throttle: 1 });
  resetCar(car, 5, 3, 0.5);
  assert.equal(car.x, 5);
  assert.equal(car.y, 3);
  assert.equal(car.vz, 0);
  assert.equal(car.pitch, 0);
  assert.equal(car.roll, 0);
  console.log('clean reset: ok');
}

// Surface transitions must update grip AND rolling resistance.
{
  const car = createCar(0, 0, 0);
  run(car, 3, { ...noInput, throttle: 1 }, gravel);
  const g0 = speedKmh(car);
  run(car, 3, { ...noInput, throttle: 1 }, tarmac);
  const t0 = speedKmh(car);
  assert.ok(t0 > g0, `surface change ${g0.toFixed(1)} -> ${t0.toFixed(1)}`);
  console.log(`clean surfaces: gravel ${g0.toFixed(1)} -> tarmac ${t0.toFixed(1)} km/h`);
}

// Random-input soak with no assists must not produce NaN.
{
  const car = createCar(0, 0, 0);
  let seed = 42;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 3600; i++) {
    simulateCar(
      car,
      { throttle: rnd() < 0.7 ? rnd() : 0, brake: rnd() < 0.12 ? 1 : 0, steer: (rnd() - 0.5) * 2, handbrake: rnd() < 0.05 },
      gravel,
      dt,
    );
  }
  assert.ok(Number.isFinite(car.x) && Number.isFinite(car.z) && Number.isFinite(car.yawRate));
  assert.ok(speedKmh(car) < 250, `clean soak ${speedKmh(car).toFixed(1)} km/h`);
  console.log(`clean soak: ${speedKmh(car).toFixed(1)} km/h after 2 min`);
}

// Forward input while reversing must brake, then engage first gear.
{
  const car = createCar(0, 0, 0);
  run(car, 3, { ...noInput, brake: 1 });
  for (let i = 0; i < 150; i++) simulateCar(car, { ...noInput, throttle: 1 }, gravel, dt);
  const u = car.vx * Math.cos(car.heading) + car.vy * Math.sin(car.heading);
  assert.ok(u > 0, `car should be moving forward after braking, u=${u.toFixed(2)}`);
  assert.ok(car.gear >= 1, `forward gear should be engaged, gear=${car.gear}`);
  console.log(`clean reverse brake: u=${u.toFixed(2)} m/s, gear ${car.gear}`);
}

// Render interpolation must produce a finite pose distinct from the last step.
{
  const { debugVehicle } = await import('../src/physics');
  const car = createCar(0, 0, 0);
  run(car, 0.5, { ...noInput, throttle: 1 });
  const target = { ...car };
  debugVehicle(car)?.interpolateRender(target);
  assert.ok(Number.isFinite(target.x) && Number.isFinite(target.z) && Number.isFinite(target.pitch));
  console.log(`clean interpolation: x=${target.x.toFixed(3)}, z=${target.z.toFixed(3)}`);
}

// Wheel loads: kg-force per wheel [FL, FR, RL, RR], sum ~ car mass at rest,
// braking shifts load onto the front axle.
{
  const car = createCar(0, 0, 0);
  run(car, 2, noInput, tarmac);
  const rest = wheelLoads(car);
  const sum = rest.wheels.reduce((a, b) => a + b, 0);
  assert.ok(rest.wheels.every((w) => w >= 0 && Number.isFinite(w)), `bad wheel loads ${rest.wheels}`);
  assert.ok(Math.abs(sum - rest.mass) / rest.mass < 0.08, `wheel loads sum ${sum} vs mass ${rest.mass}`);
  assert.ok(rest.wheels[0] + rest.wheels[1] > rest.wheels[2] + rest.wheels[3],
    `rest weight should be front-biased: ${rest.wheels}`);
  run(car, 5, { ...noInput, throttle: 1 }, tarmac);
  run(car, 0.25, { ...noInput, brake: 1 }, tarmac);
  const braking = wheelLoads(car);
  const front = braking.wheels[0] + braking.wheels[1];
  const rear = braking.wheels[2] + braking.wheels[3];
  assert.ok(front > rear, `braking should load front axle: front ${front} rear ${rear}`);
  console.log(`clean wheel loads: rest ${rest.wheels.map((w) => w.toFixed(0)).join('/')} kg, front ${front.toFixed(0)} vs rear ${rear.toFixed(0)} kg`);
}

// Airborne aerodynamic drag slows the car even with no wheel contact.
{
  const car = createCar(0, 0, 0);
  car.z = 100;
  car.vx = 30;
  car.vy = 0;
  car.vz = 0;
  run(car, 1, noInput, tarmac);
  assert.ok(car.vx < 29.9 && car.vx > 28.5, `air drag should slow 30 m/s, got ${car.vx}`);
  assert.ok(car.z > 50, 'test car should still be airborne');
  console.log(`clean air drag: 108.0 -> ${(car.vx * 3.6).toFixed(1)} km/h in 1 s airborne`);
}

// maxSteer is the inner front wheel at full lock; Ackermann makes the outer
// wheel turn less, and the same holds symmetrically for left and right turns.
{
  const maxSteer = getActiveCarSpec().maxSteer;
  for (const steer of [1, -1]) {
    const car = createCar(0, 0, 0);
    simulateCar(car, { ...noInput, steer }, tarmac, dt);
    const vehicle = debugVehicle(car) as any;
    const front = vehicle.wheels.filter((w: any) => w.axleIndex === 0);
    const inner = front.find((w: any) => Math.sign(w.side) === Math.sign(steer));
    const outer = front.find((w: any) => Math.sign(w.side) === -Math.sign(steer));
    assert.ok(Math.abs(Math.abs(inner.steerAngle) - maxSteer) < 0.01,
      `inner wheel should reach maxSteer ${maxSteer}, got ${inner.steerAngle}`);
    assert.ok(Math.abs(inner.steerAngle) > Math.abs(outer.steerAngle) + 0.05,
      `Ackermann: inner ${inner.steerAngle} should exceed outer ${outer.steerAngle}`);
  }
  console.log(`clean steering: Ackermann ok, inner ${(maxSteer * 180 / Math.PI).toFixed(1)}° at full lock`);
}

console.log('clean-physics tests passed');
