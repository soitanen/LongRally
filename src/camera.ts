import { clamp, damp } from './math';
import type { CarState } from './physics';

export interface Camera {
  /** Focus point on ground (world). */
  x: number;
  y: number;
  /** Focus ground elevation (metres). */
  z: number;
  /** Legacy 2D zoom kept for HUD/minimap compatibility (pixels per metre). */
  zoom: number;
  baseZoom: number;
  shake: number;
  shakeTime: number;
  /** Direction the camera looks along (world radians, 0 = +x). */
  viewHeading: number;
  /** Active camera preset: 0 chase, 1 far/high, 2 hood, 3 dashcam. */
  mode: number;
  /** Individual field of view (degrees) for each preset. */
  fovs: number[];
  /** Post-stage replay camera override (world metres, three.js coordinates). */
  replay?: { pos: { x: number; y: number; z: number }; look: { x: number; y: number; z: number } } | null;
  /** Chase-cam parameters (metres / radians). */
  distance: number;
  height: number;
  pitch: number;
  /** Look-ahead distance along movement direction. */
  lookAhead: number;
}

export function createCamera(x: number, y: number, baseZoom: number): Camera {
  return {
    x, y, z: 0,
    zoom: baseZoom,
    baseZoom,
    shake: 0,
    shakeTime: 0,
    viewHeading: 0,
    mode: 0,
    fovs: [60, 60, 75, 85],
    replay: null,
    distance: 16,
    height: 8.5,
    pitch: 0.52,
    lookAhead: 10,
  };
}

export function setViewportHeight(camera: Camera, height: number): void {
  // Kept for minimap scale.
  camera.baseZoom = clamp(height / 92, 6.8, 11.8);
}

function normalizeAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function desiredViewHeading(car: CarState): number {
  // Always chase the car's nose, not its velocity vector. Following velocity
  // makes the camera swing around during a slide or a reversal, which reads as
  // the camera driving backwards even though the car is moving forward.
  return car.heading;
}

export function updateCamera(camera: Camera, car: CarState, speed: number, dt: number, focusZ = 0): void {
  // Chase camera follows direction of movement (so slip is visible).
  const target = desiredViewHeading(car);
  const diff = normalizeAngle(target - camera.viewHeading);
  const follow = speed < 1.4 ? 8 : 5.5;
  camera.viewHeading = normalizeAngle(camera.viewHeading + diff * clamp(follow * dt, 0, 1));

  // Focus point: slightly ahead of car for readability.
  const cos = Math.cos(camera.viewHeading);
  const sin = Math.sin(camera.viewHeading);
  const look = clamp(speed * 0.35, 0, 12);
  camera.lookAhead = damp(camera.lookAhead, 7 + look, 3, dt);
  camera.x = damp(camera.x, car.x + cos * look * 0.6, 5.5, dt);
  camera.y = damp(camera.y, car.y + sin * look * 0.6, 5.5, dt);
  camera.z = damp(camera.z, focusZ, 6, dt);

  // Slight speed effects (kept subtle for prototype).
  camera.distance = damp(camera.distance, 15.5 + clamp(speed * 0.02, 0, 1.2), 2.0, dt);
  camera.height = damp(camera.height, 8.2 + clamp(speed * 0.015, 0, 1.2), 2.0, dt);
  camera.pitch = damp(camera.pitch, 0.50 - clamp(speed * 0.0012, 0, 0.05), 1.5, dt);

  const speedZoom = camera.baseZoom * clamp(1.03 - speed * 0.0065, 0.7, 1.05);
  camera.zoom = damp(camera.zoom, speedZoom, 2.2, dt);

  camera.shakeTime += dt;
  camera.shake = damp(camera.shake, clamp(speed / 38, 0, 1), 6, dt);
}

export function snapCamera(camera: Camera, x: number, y: number, heading = 0, z = 0): void {
  camera.x = x;
  camera.y = y;
  camera.z = z;
  camera.viewHeading = heading;
  camera.lookAhead = 10;
}
