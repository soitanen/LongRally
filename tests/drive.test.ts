import assert from 'node:assert/strict';
import { createCar, setAssistsEnabled, simulateCar, speedKmh, speedOf } from '../src/physics';

setAssistsEnabled(true);
import { generateTrack, queryTrack, sampleAtS, surfaceAt, surfaceParams, terrainHeightAt, type Track } from '../src/track';
import { setGroundQuery } from '../src/physics';
import { clamp, wrapAngle } from '../src/math';

/**
 * A very simple centreline-following driver. It proves that every generated
 * stage is physically drivable end to end with the current car model.
 */
function driveStage(track: Track, seed: number): { time: number; topSpeed: number; offRoadTime: number } {
  const spawn = sampleAtS(track, Math.max(2, track.startS - 6));
  const car = createCar(spawn.x, spawn.y, Math.atan2(spawn.dirY, spawn.dirX));
  let hint = 0;
  let offRoadTime = 0;
  let topSpeed = 0;
  let time = 0;
  const dt = 1 / 120;
  let finished = false;

  for (let step = 0; step < 120 * 600; step++) {
    const q = queryTrack(track, car.x, car.y, hint);
    hint = q.index;
    const info = surfaceAt(track, q);
    if (!info.onRoad) offRoadTime += dt;
    if (q.s >= track.finishS) {
      finished = true;
      break;
    }

    const speed = speedOf(car);
    topSpeed = Math.max(topSpeed, speed);
    const look = 8 + clamp(speed * 0.65, 0, 26);
    const target = sampleAtS(track, q.s + look);
    const desired = Math.atan2(target.y - car.y, target.x - car.x);
    const err = wrapAngle(desired - car.heading);
    const steer = clamp(err * 2.6, -1, 1);

    // Speed for the tightest corner within the braking horizon.
    const horizon = 45 + speed * 2.4;
    let maxK = 0.002;
    for (let d = 0; d <= horizon; d += 6) {
      const sample = sampleAtS(track, q.s + d);
      maxK = Math.max(maxK, Math.abs(sample.curvature));
    }
    const grip = surfaceParams(info.surface).grip;
    const cornerSpeed = Math.sqrt((grip * 9.81 * 0.62) / maxK);
    // Category-9 hairpins (R ~ 10 m) are slower than 9 m/s.
    const targetSpeed = clamp(cornerSpeed, 5, 41);
    const throttle = speed < targetSpeed ? clamp((targetSpeed - speed) / 5, 0.25, 1) : 0;
    const brake = speed > targetSpeed + 2.5 ? clamp((speed - targetSpeed) / 6, 0.2, 1) : 0;

    simulateCar(car, { throttle, brake, steer, handbrake: false }, surfaceParams(info.surface), dt);
    time += dt;
  }

  assert.ok(finished, `seed ${seed}: driver did not reach the finish (s=${track.samples[hint].s.toFixed(0)})`);
  assert.ok(offRoadTime < 16, `seed ${seed}: driver spent ${offRoadTime.toFixed(1)} s off road`);
  return { time, topSpeed, offRoadTime };
}

const seeds = [1, 2, 3, 42, 123, 2026];
for (const seed of seeds) {
  const track = generateTrack(seed);
  // Drive on the real heightmap, like applyTrack() does in the game.
  const d = 1.0;
  setGroundQuery((x, y) => ({
    height: terrainHeightAt(track.terrain, x, y),
    gx: (terrainHeightAt(track.terrain, x + d, y) - terrainHeightAt(track.terrain, x - d, y)) / (2 * d),
    gy: (terrainHeightAt(track.terrain, x, y + d) - terrainHeightAt(track.terrain, x, y - d)) / (2 * d),
  }));
  const run = driveStage(track, seed);
  console.log(
    `seed ${seed}: stage driven in ${Math.floor(run.time / 60)}:${String(Math.round(run.time % 60)).padStart(2, '0')}, ` +
      `avg ${((track.length / run.time) * 3.6).toFixed(0)} km/h, top ${(run.topSpeed * 3.6).toFixed(0)} km/h, ` +
      `off-road ${run.offRoadTime.toFixed(1)} s`,
  );
  assert.ok(run.time > 120 && run.time < 600, `seed ${seed}: implausible stage time ${run.time.toFixed(0)} s`);
  assert.ok(run.topSpeed > 25, `seed ${seed}: driver never got up to speed`);
  assert.ok(speedKmh(createCar(0, 0, 0)) === 0);
}

console.log('drive tests passed');
