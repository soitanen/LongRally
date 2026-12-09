import { clamp, damp, hypot } from './math';
import type { CarState } from './physics';

export interface Camera {
  x: number;
  y: number;
  zoom: number;
  baseZoom: number;
  shake: number;
  shakeTime: number;
  /** Direction the camera looks along (world radians). Up on screen = this. */
  viewHeading: number;
}

export function createCamera(x: number, y: number, baseZoom: number): Camera {
  return { x, y, zoom: baseZoom, baseZoom, shake: 0, shakeTime: 0, viewHeading: 0 };
}

export function setViewportHeight(camera: Camera, height: number): void {
  // Slightly wider view because car sits low on screen.
  camera.baseZoom = clamp(height / 92, 6.8, 11.8);
}

function normalizeAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function desiredViewHeading(car: CarState): number {
  const speed = hypot(car.vx, car.vy);
  const cos = Math.cos(car.heading);
  const sin = Math.sin(car.heading);
  const forwardSpeed = car.vx * cos + car.vy * sin;
  // Below 5 km/h (1.39 m/s) or while reversing, keep heading so the car
  // doesn't flip and the direction stays stable.
  if (speed < 1.4 || forwardSpeed < 0.6) return car.heading;
  return Math.atan2(car.vy, car.vx);
}

export function updateCamera(camera: Camera, car: CarState, speed: number, dt: number): void {
  // Camera looks along direction of movement (track), not car heading.
  // This makes the car symbol rotate by slip angle during a slide.
  const target = desiredViewHeading(car);
  const diff = normalizeAngle(target - camera.viewHeading);
  // Faster follow when moving, but still smooth.
  const follow = speed < 1.4 ? 10 : 6.5;
  camera.viewHeading = normalizeAngle(camera.viewHeading + diff * clamp(follow * dt, 0, 1));

  const cos = Math.cos(camera.viewHeading);
  const sin = Math.sin(camera.viewHeading);
  const look = clamp(speed * 0.55, 0, 24);
  const lookX = cos * look;
  const lookY = sin * look;

  camera.x = damp(camera.x, car.x + lookX, 5.5, dt);
  camera.y = damp(camera.y, car.y + lookY, 5.5, dt);

  const speedZoom = camera.baseZoom * clamp(1.03 - speed * 0.0065, 0.7, 1.05);
  camera.zoom = damp(camera.zoom, speedZoom, 2.2, dt);

  camera.shakeTime += dt;
  camera.shake = damp(camera.shake, clamp(speed / 38, 0, 1), 6, dt);
}

export function snapCamera(camera: Camera, x: number, y: number, heading = 0): void {
  camera.x = x;
  camera.y = y;
  camera.viewHeading = heading;
}
