import { clamp, fbm, makeRng, smoothstep } from './math';
import type { Camera } from './camera';
import type { CarState } from './physics';
import type { DrivingSurface, Prop, Track, TrackQuery, Tree } from './track';
import { indexAtS, terrainHeightAt, treesInRect } from './track';
import type { CarModel, ModelPart, Vec3 as ModelVec3 } from './carModel';
import { resolveModelColor } from './carModel';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  grow: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
}

interface Mark {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dark: boolean;
}

interface GhostPose {
  x: number;
  y: number;
  heading: number;
}

export interface RenderTrafficCar {
  x: number;
  y: number;
  z: number;
  heading: number;
  steer: number;
  brake: number;
  color: string;
  name: string;
  model?: CarModel;
}

export interface RenderScene {
  car: CarState;
  camera: Camera;
  centerIndex: number;
  surface: DrivingSurface;
  onRoad: boolean;
  throttle: number;
  brake: number;
  handbrake: boolean;
  ghost: GhostPose | null;
  traffic?: RenderTrafficCar[];
  time: number;
  carModel?: CarModel;
}

interface Vec3 { x: number; y: number; z: number; }
interface Proj { x: number; y: number; scale: number; z: number; }

export class Renderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private track: Track | null = null;
  private treeBuf: Tree[] = [];
  private particles: Particle[] = [];
  private marks: Mark[] = [];
  private lastWheels: { x: number; y: number }[] | null = null;
  private emitTimer = 0;
  private width = 1;
  private height = 1;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.ctx = ctx;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  setTrack(track: Track): void {
    this.track = track;
    this.marks.length = 0;
    this.particles.length = 0;
    this.lastWheels = null;
  }

  resetEffects(): void {
    this.marks.length = 0;
    this.particles.length = 0;
    this.lastWheels = null;
  }

  resize(): void {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.max(1, Math.floor(this.width * this.dpr));
    this.canvas.height = Math.max(1, Math.floor(this.height * this.dpr));
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  }

  update(dt: number, car: CarState, query: TrackQuery, surface: DrivingSurface, onRoad: boolean): void {
    const surfaceColor = dustColor(surface);
    const speed = Math.hypot(car.vx, car.vy);
    const sliding = car.slide > 0.14 && speed > 3;

    const cos = Math.cos(car.heading);
    const sin = Math.sin(car.heading);
    const wheels = [-0.92, 0.92].map((side) => ({
      x: car.x + cos * -1.2 + -sin * side * 0.95,
      y: car.y + sin * -1.2 + cos * side * 0.95,
    }));

    // Dust / smoke.
    const dusty = surface === 'gravel' || surface === 'grass' || surface === 'forest';
    const shouldEmit = speed > 2.5 && (dusty ? speed > 4 : sliding);
    if (shouldEmit) {
      this.emitTimer += dt * (sliding ? 32 : 10) * clamp(speed / 12, 0.25, 1.6);
      while (this.emitTimer > 1) {
        this.emitTimer -= 1;
        const wheel = wheels[Math.random() < 0.5 ? 0 : 1];
        const spread = 0.6;
        const p: Particle = {
          x: wheel.x + (Math.random() - 0.5) * spread,
          y: wheel.y + (Math.random() - 0.5) * spread,
          vx: car.vx * 0.22 + (Math.random() - 0.5) * 3.2,
          vy: car.vy * 0.22 + (Math.random() - 0.5) * 3.2,
          life: 0.55 + Math.random() * 0.8,
          maxLife: 1.35,
          size: 0.45 + Math.random() * 0.7,
          grow: 1.35 + Math.random() * 1.1,
          r: surfaceColor.r + (Math.random() - 0.5) * 18,
          g: surfaceColor.g + (Math.random() - 0.5) * 18,
          b: surfaceColor.b + (Math.random() - 0.5) * 18,
          alpha: 0.24 + Math.random() * 0.16,
        };
        this.particles.push(p);
      }
      if (this.particles.length > 420) this.particles.splice(0, this.particles.length - 420);
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= Math.exp(-dt * 1.7);
      p.vy *= Math.exp(-dt * 1.7);
      p.size += p.grow * dt;
    }

    // Tyre marks.
    if (sliding && speed > 4 && (surface === 'tarmac' || surface === 'gravel')) {
      if (!this.lastWheels) this.lastWheels = wheels.map((w) => ({ x: w.x, y: w.y }));
      const dark = surface === 'tarmac';
      wheels.forEach((wheel, i) => {
        const last = this.lastWheels![i];
        const dx = wheel.x - last.x;
        const dy = wheel.y - last.y;
        if (dx * dx + dy * dy > 0.35 * 0.35) {
          this.marks.push({ x1: last.x, y1: last.y, x2: wheel.x, y2: wheel.y, dark });
          last.x = wheel.x;
          last.y = wheel.y;
          if (this.marks.length > 1400) this.marks.shift();
        }
      });
    } else if (!sliding) {
      if (this.lastWheels) {
        this.lastWheels[0].x = wheels[0].x;
        this.lastWheels[0].y = wheels[0].y;
        this.lastWheels[1].x = wheels[1].x;
        this.lastWheels[1].y = wheels[1].y;
      }
    }
  }

  draw(scene: RenderScene): void {
    const { ctx, width, height, dpr } = this;
    const { car, camera, centerIndex, ghost, time } = scene;
    const track = this.track;
    if (!track) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawSky(width, height);

    const cam = this.makeCameraFrame(camera, width, height, scene);

    // 3D terrain mesh (replaces flat ground).
    this.drawTerrain3D(ctx, track, cam);

    // Road (far -> near)
    this.drawRoad3D(ctx, track, centerIndex, cam);

    // Marks on road
    this.drawMarks3D(ctx, cam, track);

    // World objects (trees/props) sorted far->near
    this.drawObjects3D(ctx, track, centerIndex, cam);

    // Particles
    this.drawParticles3D(ctx, cam, track);

    // Traffic cars (other rally cars). No collision with player.
    if (scene.traffic) {
      for (const t of scene.traffic) {
        this.drawCar3D(ctx, cam, t.x, t.y, t.z, t.heading, t.steer, t.brake, false, time, t.color, t.name, t.model);
      }
    }

    // Ghost car
    if (ghost) {
      const gz = terrainHeightAt(track.terrain, ghost.x, ghost.y);
      this.drawCar3D(ctx, cam, ghost.x, ghost.y, gz, ghost.heading, car.steer, scene.brake, true, time);
    }

    // Player car
    const carZ = terrainHeightAt(track.terrain, car.x, car.y);
    this.drawCar3D(ctx, cam, car.x, car.y, carZ, car.heading, car.steer, scene.brake, false, time, undefined, undefined, scene.carModel);

    // Subtle vignette
    const grad = ctx.createRadialGradient(width / 2, height * 0.55, Math.min(width, height) * 0.2, width / 2, height * 0.55, Math.max(width, height) * 0.75);
    grad.addColorStop(0, 'rgba(10,14,8,0)');
    grad.addColorStop(1, 'rgba(8,11,7,0.28)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  private makeCameraFrame(camera: Camera, width: number, height: number, scene: RenderScene) {
    const yaw = camera.viewHeading;
    const pitch = camera.pitch;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // Camera position behind focus point.
    const shakeAmp = camera.shake * (scene.onRoad ? 0.08 : 0.35);
    const shakeX = Math.sin(scene.time * 41.3) * shakeAmp * 0.3;
    const shakeY = Math.cos(scene.time * 37.1) * shakeAmp * 0.3;

    const focusZ = camera.z ?? 0;
    const camX = camera.x - cosY * camera.distance + shakeX;
    const camY = camera.y - sinY * camera.distance + shakeY;
    const camZ = focusZ + camera.height;

    // Look target slightly ahead of focus point on ground.
    const targetX = camera.x + cosY * camera.lookAhead;
    const targetY = camera.y + sinY * camera.lookAhead;
    const targetZ = focusZ + 0.8;

    // Basis (forward points from camera to target).
    let fx = targetX - camX;
    let fy = targetY - camY;
    let fz = targetZ - camZ;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;

    // Right vector on ground plane perpendicular to forward yaw.
    let rx = -sinY;
    let ry = cosY;
    let rz = 0;
    // Re-orthonormalize right against forward.
    const rdot = rx * fx + ry * fy + rz * fz;
    rx -= fx * rdot; ry -= fy * rdot; rz -= fz * rdot;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; ry /= rl; rz /= rl;

    // Up = forward x right (keeps +Z as world up)
    let ux = fy * rz - fz * ry;
    let uy = fz * rx - fx * rz;
    let uz = fx * ry - fy * rx;
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;

    const focal = Math.min(width, height) * 0.95;
    const horizonY = height * 0.40;

    const project = (wx: number, wy: number, wz: number): Proj | null => {
      const dx = wx - camX;
      const dy = wy - camY;
      const dz = wz - camZ;
      // camera space
      const cxv = dx * rx + dy * ry + dz * rz;
      const cyv = dx * ux + dy * uy + dz * uz;
      let czv = dx * fx + dy * fy + dz * fz;
      if (czv <= 0.05) return null;
      // Clamp to near plane to avoid holes when a quad crosses camera near plane.
      if (czv < 0.35) czv = 0.35;
      const scale = focal / czv;
      return {
        x: width * 0.5 + cxv * scale,
        y: horizonY - cyv * scale,
        scale,
        z: czv,
      };
    };

    return { camX, camY, camZ, fx, fy, fz, rx, ry, rz, ux, uy, uz, focal, horizonY, width, height, project, yaw, pitch };
  }

  private drawSky(width: number, height: number): void {
    const { ctx } = this;
    const horizonY = height * 0.40;
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY + 10);
    sky.addColorStop(0, '#7eaad6');
    sky.addColorStop(0.6, '#c7dced');
    sky.addColorStop(1, '#dbe7d4');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, horizonY + 2);

    // distant hills silhouette near horizon
    ctx.fillStyle = '#93a784';
    ctx.beginPath();
    ctx.moveTo(0, horizonY + 2);
    ctx.lineTo(0, horizonY - 10);
    ctx.quadraticCurveTo(width * 0.18, horizonY - 40, width * 0.35, horizonY - 8);
    ctx.quadraticCurveTo(width * 0.55, horizonY - 42, width * 0.72, horizonY - 10);
    ctx.quadraticCurveTo(width * 0.86, horizonY - 30, width, horizonY - 6);
    ctx.lineTo(width, horizonY + 2);
    ctx.closePath();
    ctx.fill();
  }

  private drawGround(ctx: CanvasRenderingContext2D, cam: ReturnType<Renderer['makeCameraFrame']>, width: number, height: number): void {
    const horizonY = cam.horizonY ?? height * 0.40;
    // Ground from horizon down.
    const ground = ctx.createLinearGradient(0, horizonY, 0, height);
    ground.addColorStop(0, '#93a06a');
    ground.addColorStop(0.18, '#768554');
    ground.addColorStop(0.55, '#657248');
    ground.addColorStop(1, '#58633f');
    ctx.fillStyle = ground;
    ctx.fillRect(0, horizonY, width, height - horizonY);

    // subtle perspective bands for depth (anchored to horizon)
    ctx.globalAlpha = 0.07;
    for (let i = 0; i < 18; i++) {
      const t = i / 18;
      const y = horizonY + (height - horizonY) * Math.pow(t, 1.7);
      ctx.fillStyle = i % 2 === 0 ? '#dce8c8' : '#2e3a1e';
      ctx.fillRect(0, y, width, Math.max(1, (1 - t) * 9));
    }
    ctx.globalAlpha = 1;
  }

  private drawTerrain3D(ctx: CanvasRenderingContext2D, track: Track, cam: ReturnType<Renderer['makeCameraFrame']>): void {
    const t = track.terrain;
    // Project a grid of terrain quads around camera. Step in world metres.
    const step = t.cell; // 10m
    const rangeAhead = 260;
    const rangeBack = 40;
    const rangeSide = 170;
    const cos = Math.cos(cam.yaw);
    const sin = Math.sin(cam.yaw);
    const cx = cam.camX;
    const cy = cam.camY;
    // bounds in local camera-aligned box, then sample world points by iterating world grid in bbox
    const minX = cx - cos * rangeBack - Math.abs(sin) * rangeSide - cos * 0;
    // easier: iterate over terrain grid cells within radius bbox around camera
    const minWx = cx - rangeAhead;
    const maxWx = cx + rangeAhead;
    const minWy = cy - rangeAhead;
    const maxWy = cy + rangeAhead;
    const c0 = Math.max(0, Math.floor((minWx - t.x0) / t.cell));
    const c1 = Math.min(t.cols - 2, Math.ceil((maxWx - t.x0) / t.cell));
    const r0 = Math.max(0, Math.floor((minWy - t.y0) / t.cell));
    const r1 = Math.min(t.rows - 2, Math.ceil((maxWy - t.y0) / t.cell));

    type Quad = { z: number; p1: Proj; p2: Proj; p3: Proj; p4: Proj; color: string };
    const quads: Quad[] = [];

    for (let r = r1; r >= r0; r--) {
      for (let c = c0; c <= c1; c++) {
        const x = t.x0 + c * step;
        const y = t.y0 + r * step;
        // quick reject by distance
        const dx = (x + step * 0.5) - cx;
        const dy = (y + step * 0.5) - cy;
        const dist2 = dx * dx + dy * dy;
        if (dist2 > (rangeAhead + 30) * (rangeAhead + 30)) continue;
        // keep mostly in front / around camera
        const forward = dx * cos + dy * sin;
        if (forward < -rangeBack) continue;

        const z00 = t.heights[r * t.cols + c];
        const z10 = t.heights[r * t.cols + (c + 1)];
        const z01 = t.heights[(r + 1) * t.cols + c];
        const z11 = t.heights[(r + 1) * t.cols + (c + 1)];

        const p1 = cam.project(x, y, z00);
        const p2 = cam.project(x + step, y, z10);
        const p3 = cam.project(x + step, y + step, z11);
        const p4 = cam.project(x, y + step, z01);
        if (!p1 || !p2 || !p3 || !p4) continue;

        // backface/degenerate guard
        const area = (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
        if (Math.abs(area) < 0.2) continue;

        const avgZ = (p1.z + p2.z + p3.z + p4.z) * 0.25;
        // color by elevation + slope
        const ez = (z00 + z10 + z01 + z11) * 0.25;
        const slope = Math.abs(z10 - z00) + Math.abs(z01 - z00);
        const shade = clamp(0.92 - slope * 0.08 + ez * 0.003, 0.72, 1.08);
        const g = Math.round(clamp(118 * shade, 55, 165));
        const rr = Math.round(clamp(96 * shade, 45, 145));
        const bb = Math.round(clamp(62 * shade, 30, 100));
        // slight checker to show relief
        const checker = ((r + c) & 1) === 0 ? 4 : -4;
        const color = `rgb(${clamp(rr + checker,0,255)},${clamp(g + checker,0,255)},${clamp(bb + checker,0,255)})`;
        quads.push({ z: avgZ, p1, p2, p3, p4, color });
      }
    }

    quads.sort((a, b) => b.z - a.z);
    for (const q of quads) {
      ctx.fillStyle = q.color;
      ctx.beginPath();
      ctx.moveTo(q.p1.x, q.p1.y);
      ctx.lineTo(q.p2.x, q.p2.y);
      ctx.lineTo(q.p3.x, q.p3.y);
      ctx.lineTo(q.p4.x, q.p4.y);
      ctx.closePath();
      ctx.fill();
    }
  }

  private drawRoad3D(ctx: CanvasRenderingContext2D, track: Track, centerIndex: number, cam: ReturnType<Renderer['makeCameraFrame']>): void {
    const n = track.samples.length;
    const from = Math.max(0, centerIndex - 60);
    const to = Math.min(n - 1, centerIndex + 220);
    if (to <= from) return;

    // Draw far -> near as quads between samples.
    for (let i = to - 1; i >= from; i--) {
      const a = track.samples[i];
      const b = track.samples[i + 1];
      if (!b) continue;
      const surface = a.surface;
      const wa = a.halfWidth;
      const wb = b.halfWidth;
      const shoulderA = wa + 2.2;
      const shoulderB = wb + 2.2;
      const az = a.z ?? 0;
      const bz = b.z ?? 0;
      const aOuterL = terrainHeightAt(track.terrain, a.x + a.nx * shoulderA, a.y + a.ny * shoulderA) - 0.03;
      const aOuterR = terrainHeightAt(track.terrain, a.x - a.nx * shoulderA, a.y - a.ny * shoulderA) - 0.03;
      const bOuterL = terrainHeightAt(track.terrain, b.x + b.nx * shoulderB, b.y + b.ny * shoulderB) - 0.03;
      const bOuterR = terrainHeightAt(track.terrain, b.x - b.nx * shoulderB, b.y - b.ny * shoulderB) - 0.03;

      // soft shoulder blended into terrain (hides holes/gaps on slopes)
      this.drawRoadQuad(ctx, cam, a, b, shoulderA, shoulderB, surface === 'tarmac' ? '#6f6a5a' : '#7f7155', 0, [aOuterL, aOuterR, 0, 0], [bOuterL, bOuterR, 0, 0]);
      // road
      this.drawRoadQuad(ctx, cam, a, b, wa, wb, surface === 'tarmac' ? '#5a5854' : '#a48f6d', 0.02);
      // center-ish tint / wheel rut hint
      if (surface === 'gravel') {
        this.drawRoadQuad(ctx, cam, a, b, wa * 0.35, wb * 0.35, '#b8a480', 0.03);
      } else {
        this.drawRoadQuad(ctx, cam, a, b, wa * 0.85, wb * 0.85, '#64625d', 0.025);
      }
    }

    // edge lines
    ctx.lineWidth = 1.5;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      let started = false;
      for (let i = from; i <= to; i++) {
        const s = track.samples[i];
        const p = cam.project(s.x + s.nx * s.halfWidth * side, s.y + s.ny * s.halfWidth * side, (s.z ?? 0) + 0.03);
        if (!p) { started = false; continue; }
        if (!started) { ctx.moveTo(p.x, p.y); started = true; }
        else ctx.lineTo(p.x, p.y);
      }
      ctx.strokeStyle = 'rgba(245,238,220,0.35)';
      ctx.stroke();
    }

    // start/finish/checkpoints
    this.drawGate3D(ctx, cam, track, track.startS, centerIndex, 'start');
    this.drawGate3D(ctx, cam, track, track.finishS, centerIndex, 'finish');
    for (const cp of track.checkpoints) this.drawGate3D(ctx, cam, track, cp, centerIndex, 'cp');
  }

  private drawRoadQuad(
    ctx: CanvasRenderingContext2D,
    cam: ReturnType<Renderer['makeCameraFrame']>,
    a: Track['samples'][number],
    b: Track['samples'][number],
    wa: number,
    wb: number,
    color: string,
    z: number,
    zAOverride?: [number, number, number, number],
    zBOverride?: [number, number, number, number],
  ): void {
    const za = (a.z ?? 0) + z;
    const zb = (b.z ?? 0) + z;
    const p1 = cam.project(a.x + a.nx * wa, a.y + a.ny * wa, zAOverride ? zAOverride[0] : za);
    const p2 = cam.project(b.x + b.nx * wb, b.y + b.ny * wb, zBOverride ? zBOverride[0] : zb);
    const p3 = cam.project(b.x - b.nx * wb, b.y - b.ny * wb, zBOverride ? zBOverride[1] : zb);
    const p4 = cam.project(a.x - a.nx * wa, a.y - a.ny * wa, zAOverride ? zAOverride[1] : za);
    if (!p1 || !p2 || !p3 || !p4) return;
    // backface/degenerate guard
    const area = (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
    if (Math.abs(area) < 0.01) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.lineTo(p4.x, p4.y);
    ctx.closePath();
    ctx.fill();
  }

  private drawGate3D(ctx: CanvasRenderingContext2D, cam: ReturnType<Renderer['makeCameraFrame']>, track: Track, s: number, centerIndex: number, kind: 'start' | 'finish' | 'cp'): void {
    const carS = track.samples[centerIndex]?.s ?? 0;
    if (Math.abs(s - carS) > 260) return;
    const idx = indexAtS(track, s);
    const sm = track.samples[idx];
    const w = sm.halfWidth + 1.2;
    const h = kind === 'cp' ? 3.2 : 4.2;
    const color = kind === 'start' ? '#7dff8a' : kind === 'finish' ? '#ff6b57' : '#ffd166';

    const lx = sm.x + sm.nx * w;
    const ly = sm.y + sm.ny * w;
    const rx = sm.x - sm.nx * w;
    const ry = sm.y - sm.ny * w;
    const z0 = sm.z ?? 0;
    const lb = cam.project(lx, ly, z0);
    const lt = cam.project(lx, ly, z0 + h);
    const rb = cam.project(rx, ry, z0);
    const rt = cam.project(rx, ry, z0 + h);
    if (!lb || !lt || !rb || !rt) return;

    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, lt.scale * 0.08);
    ctx.beginPath(); ctx.moveTo(lb.x, lb.y); ctx.lineTo(lt.x, lt.y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(rb.x, rb.y); ctx.lineTo(rt.x, rt.y); ctx.stroke();
    ctx.lineWidth = Math.max(1.5, lt.scale * 0.06);
    ctx.beginPath(); ctx.moveTo(lt.x, lt.y); ctx.lineTo(rt.x, rt.y); ctx.stroke();

    // small banner for start/finish
    if (kind !== 'cp') {
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.18;
      ctx.beginPath(); ctx.moveTo(lb.x, lb.y); ctx.lineTo(lt.x, lt.y); ctx.lineTo(rt.x, rt.y); ctx.lineTo(rb.x, rb.y); ctx.closePath(); ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  private drawMarks3D(ctx: CanvasRenderingContext2D, cam: ReturnType<Renderer['makeCameraFrame']>, track: Track): void {
    if (!this.marks.length) return;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    for (const mark of this.marks) {
      const a = cam.project(mark.x1, mark.y1, terrainHeightAt(track.terrain, mark.x1, mark.y1) + 0.03);
      const b = cam.project(mark.x2, mark.y2, terrainHeightAt(track.terrain, mark.x2, mark.y2) + 0.03);
      if (!a || !b) continue;
      const alpha = clamp(0.35 * (1 - (a.z / 220)), 0.03, 0.35);
      ctx.strokeStyle = mark.dark ? `rgba(20,20,20,${alpha})` : `rgba(70,55,35,${alpha * 0.8})`;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  private drawObjects3D(ctx: CanvasRenderingContext2D, track: Track, centerIndex: number, cam: ReturnType<Renderer['makeCameraFrame']>): void {
    const carS = track.samples[centerIndex]?.s ?? 0;
    const items: Array<{ z: number; draw: () => void }> = [];

    // collect nearby trees via spatial query around camera focus and a bit ahead
    const aheadX = cam.camX + Math.cos(cam.yaw) * 80;
    const aheadY = cam.camY + Math.sin(cam.yaw) * 80;
    const minX = Math.min(cam.camX, aheadX) - 90;
    const maxX = Math.max(cam.camX, aheadX) + 90;
    const minY = Math.min(cam.camY, aheadY) - 90;
    const maxY = Math.max(cam.camY, aheadY) + 90;
    treesInRect(track, minX, minY, maxX, maxY, this.treeBuf);
    for (const tree of this.treeBuf) {
      const tz = terrainHeightAt(track.terrain, tree.x, tree.y);
      const p = cam.project(tree.x, tree.y, tz);
      if (!p || p.z > 260) continue;
      // only draw if roughly in front/around view
      if (p.x < -120 || p.x > cam.width + 120 || p.y < -200 || p.y > cam.height + 120) continue;
      items.push({ z: p.z, draw: () => this.drawTree3D(ctx, cam, tree, tz) });
    }

    for (const prop of track.props) {
      if (Math.abs(prop.s - carS) > 260) continue;
      const pz = terrainHeightAt(track.terrain, prop.x, prop.y);
      const p = cam.project(prop.x, prop.y, pz);
      if (!p || p.z > 260) continue;
      items.push({ z: p.z, draw: () => this.drawProp3D(ctx, cam, prop, pz) });
    }

    items.sort((a, b) => b.z - a.z);
    for (const it of items) it.draw();
  }

  private drawTree3D(ctx: CanvasRenderingContext2D, cam: ReturnType<Renderer['makeCameraFrame']>, tree: Tree, z = 0): void {
    const base = cam.project(tree.x, tree.y, z);
    if (!base) return;
    const h = tree.r * (1.8 + (tree.kind === 1 ? 0.8 : 0.2));
    const top = cam.project(tree.x, tree.y, z + h);
    const mid = cam.project(tree.x, tree.y, z + h * 0.45);
    if (!top || !mid) return;
    const w = Math.max(2, tree.r * base.scale * 0.9);
    const trunkW = Math.max(1, w * 0.18);

    // trunk
    ctx.strokeStyle = '#5a412b';
    ctx.lineWidth = trunkW;
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(mid.x, mid.y);
    ctx.stroke();

    const foliage = tree.kind === 1 ? '#2f5a34' : '#5f7f3a';
    const foliage2 = tree.kind === 1 ? '#3f7244' : '#7a9a4e';

    // simple cone/tree blob
    ctx.fillStyle = foliage;
    ctx.beginPath();
    ctx.moveTo(top.x, top.y);
    ctx.lineTo(base.x + w, mid.y + w * 0.15);
    ctx.lineTo(base.x - w, mid.y + w * 0.15);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = foliage2;
    ctx.beginPath();
    ctx.ellipse(top.x - w * 0.15, top.y + (base.y - top.y) * 0.35, w * 0.55, w * 0.45, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawProp3D(ctx: CanvasRenderingContext2D, cam: ReturnType<Renderer['makeCameraFrame']>, prop: Prop, z = 0): void {
    const base = cam.project(prop.x, prop.y, z);
    if (!base) return;
    if (prop.kind === 'rock') {
      const h = prop.size * 0.7;
      const top = cam.project(prop.x, prop.y, z + h);
      if (!top) return;
      const w = Math.max(2, prop.size * base.scale * 0.8);
      ctx.fillStyle = '#8a8478';
      ctx.beginPath();
      ctx.moveTo(base.x - w, base.y);
      ctx.lineTo(base.x - w * 0.4, top.y);
      ctx.lineTo(base.x + w * 0.5, top.y + w * 0.1);
      ctx.lineTo(base.x + w, base.y);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#6f6a60';
      ctx.beginPath();
      ctx.moveTo(base.x + w * 0.05, base.y);
      ctx.lineTo(base.x - w * 0.1, top.y + w * 0.05);
      ctx.lineTo(base.x + w * 0.5, top.y + w * 0.1);
      ctx.lineTo(base.x + w, base.y);
      ctx.closePath();
      ctx.fill();
    } else if (prop.kind === 'bush') {
      const h = prop.size * 0.8;
      const top = cam.project(prop.x, prop.y, z + h);
      if (!top) return;
      const w = Math.max(2, prop.size * base.scale * 0.9);
      ctx.fillStyle = '#567a3b';
      ctx.beginPath();
      ctx.ellipse(base.x, (base.y + top.y) * 0.55, w, w * 0.7, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const top = cam.project(prop.x, prop.y, z + 1.2);
      if (!top) return;
      ctx.strokeStyle = '#d9d3bf';
      ctx.lineWidth = Math.max(1, base.scale * 0.06);
      ctx.beginPath(); ctx.moveTo(base.x, base.y); ctx.lineTo(top.x, top.y); ctx.stroke();
    }
  }

  private drawParticles3D(ctx: CanvasRenderingContext2D, cam: ReturnType<Renderer['makeCameraFrame']>, track: Track): void {
    for (const p of this.particles) {
      const pr = cam.project(p.x, p.y, terrainHeightAt(track.terrain, p.x, p.y) + 0.25);
      if (!pr) continue;
      const t = clamp(p.life / p.maxLife, 0, 1);
      const size = Math.max(1, p.size * pr.scale * 0.25);
      ctx.fillStyle = `rgba(${p.r},${p.g},${p.b},${p.alpha * t})`;
      ctx.beginPath();
      ctx.arc(pr.x, pr.y, size, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawCar3D(
    ctx: CanvasRenderingContext2D,
    cam: ReturnType<Renderer['makeCameraFrame']>,
    x: number,
    y: number,
    z: number,
    heading: number,
    steer: number,
    brake: number,
    ghost: boolean,
    time: number,
    bodyColorOverride?: string,
    label?: string,
    model?: CarModel,
  ): void {
    const base: Vec3 = { x, y, z };
    const yaw = heading;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);

    const localToWorld = (lx: number, ly: number, lz: number): Vec3 => ({
      x: base.x + lx * cos - ly * sin,
      y: base.y + lx * sin + ly * cos,
      z: base.z + lz,
    });

    const drawBox = (cxL: number, cyL: number, czL: number, sx: number, sy: number, sz: number, color: string, topColor?: string) => {
      // 8 corners
      const corners: Vec3[] = [];
      for (const dx of [-sx / 2, sx / 2]) {
        for (const dy of [-sy / 2, sy / 2]) {
          for (const dz of [0, sz]) {
            corners.push(localToWorld(cxL + dx, cyL + dy, czL + dz));
          }
        }
      }
      const pts = corners.map((c) => cam.project(c.x, c.y, c.z));
      if (pts.some((p) => !p)) return;
      const p = pts as Proj[];
      // faces by indices (box corner order from loops: (-x,-y,0),(-x,-y,sz),(-x,y,0),(-x,y,sz),(x,-y,0),(x,-y,sz),(x,y,0),(x,y,sz))
      const faces: number[][] = [
        [0, 4, 6, 2], // bottom
        [1, 5, 7, 3], // top
        [0, 1, 5, 4], // side -y
        [2, 3, 7, 6], // side +y
        [0, 1, 3, 2], // rear -x
        [4, 5, 7, 6], // front +x
      ];
      // painter: draw far faces first by avg z
      const faceData = faces.map((idxs) => {
        const zz = idxs.reduce((acc, i) => acc + p[i].z, 0) / idxs.length;
        return { idxs, zz };
      }).sort((a, b) => b.zz - a.zz);

      for (const f of faceData) {
        const poly = f.idxs.map((i) => p[i]);
        ctx.beginPath();
        ctx.moveTo(poly[0].x, poly[0].y);
        for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
        ctx.closePath();
        ctx.fillStyle = (topColor && f === faceData[faceData.length - 1]) ? topColor : color;
        // simple shading by face normal-ish using index
        ctx.fill();
        ctx.strokeStyle = ghost ? 'rgba(200,240,255,0.18)' : 'rgba(0,0,0,0.18)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };

    const bodyColor = ghost ? 'rgba(160,220,235,0.45)' : (bodyColorOverride ?? '#d85a3a');
    const cabinColor = ghost ? 'rgba(120,170,190,0.45)' : (bodyColorOverride ? '#9fb7c9' : '#7fb6d6');
    const dark = ghost ? 'rgba(60,80,90,0.45)' : '#2a2f33';

    // shadow
    if (!ghost) {
      const s1 = cam.project(x - 1.0, y - 0.8, z + 0.02);
      const s2 = cam.project(x + 1.2, y - 0.8, z + 0.02);
      const s3 = cam.project(x + 1.2, y + 0.8, z + 0.02);
      const s4 = cam.project(x - 1.0, y + 0.8, z + 0.02);
      if (s1 && s2 && s3 && s4) {
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y); ctx.lineTo(s2.x, s2.y); ctx.lineTo(s3.x, s3.y); ctx.lineTo(s4.x, s4.y); ctx.closePath();
        ctx.fill();
      }
    }

    const drawPoly = (ptsWorld: Vec3[], color: string) => {
      if (ptsWorld.length < 3) return;
      const pts = ptsWorld.map((p0) => cam.project(p0.x, p0.y, p0.z));
      if (pts.some((p0) => !p0)) return;
      const pp = pts as Proj[];
      ctx.beginPath();
      ctx.moveTo(pp[0].x, pp[0].y);
      for (let i = 1; i < pp.length; i++) ctx.lineTo(pp[i].x, pp[i].y);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = ghost ? 'rgba(200,240,255,0.16)' : 'rgba(0,0,0,0.18)';
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    const drawCylinder = (cxL:number, cyL:number, czL:number, radius:number, length:number, axis:'x'|'y'|'z', segments:number, color:string, steerAng=0) => {
      const segs = Math.max(6, Math.min(16, Math.floor(segments || 8)));
      const half = length/2;
      const ringA: Vec3[] = [];
      const ringB: Vec3[] = [];
      for (let i=0;i<segs;i++){
        const ang=(i/segs)*Math.PI*2;
        const r1=Math.cos(ang)*radius;
        const r2=Math.sin(ang)*radius;
        let pA:Vec3, pB:Vec3;
        if (axis === 'y') {
          const caa=Math.cos(steerAng), saa=Math.sin(steerAng);
          const ax1=r1*caa-(-half)*saa, ay1=r1*saa+(-half)*caa;
          const ax2=r1*caa-(half)*saa,  ay2=r1*saa+(half)*caa;
          pA = localToWorld(cxL+ax1, cyL+ay1, czL+radius+r2);
          pB = localToWorld(cxL+ax2, cyL+ay2, czL+radius+r2);
        } else if (axis === 'x') {
          pA = localToWorld(cxL-half, cyL+r1, czL+radius+r2);
          pB = localToWorld(cxL+half, cyL+r1, czL+radius+r2);
        } else {
          pA = localToWorld(cxL+r1, cyL+r2, czL);
          pB = localToWorld(cxL+r1, cyL+r2, czL+length);
        }
        ringA.push(pA); ringB.push(pB);
      }
      const faces: Vec3[][] = [];
      for (let i=0;i<segs;i++){ const j=(i+1)%segs; faces.push([ringA[i],ringB[i],ringB[j],ringA[j]]); }
      faces.push([...ringA].reverse());
      faces.push([...ringB]);
      const projFaces = faces.map((poly)=>{
        const pts=poly.map(pt=>cam.project(pt.x,pt.y,pt.z));
        if (pts.some(p0=>!p0)) return null;
        const pp=pts as Proj[];
        return {p:pp, zz:pp.reduce((acc,v)=>acc+v.z,0)/pp.length};
      }).filter(Boolean) as Array<{p:Proj[];zz:number}>;
      projFaces.sort((a,b)=>b.zz-a.zz);
      for (const f of projFaces){ ctx.beginPath(); ctx.moveTo(f.p[0].x,f.p[0].y); for(let i=1;i<f.p.length;i++) ctx.lineTo(f.p[i].x,f.p[i].y); ctx.closePath(); ctx.fillStyle=color; ctx.fill(); ctx.strokeStyle=ghost?'rgba(200,240,255,0.12)':'rgba(0,0,0,0.2)'; ctx.lineWidth=1; ctx.stroke(); }
    };

    const drawWedge = (cxL:number,cyL:number,czL:number,sx:number,sy:number,sz:number,taper:any,color:string,topColor?:string) => {
      const ptsL = [
        {x:cxL-sx/2,y:cyL-sy/2,z:czL}, {x:cxL-sx/2,y:cyL-sy/2,z:czL+sz},
        {x:cxL-sx/2,y:cyL+sy/2,z:czL}, {x:cxL-sx/2,y:cyL+sy/2,z:czL+sz},
        {x:cxL+sx/2,y:cyL-sy/2,z:czL}, {x:cxL+sx/2,y:cyL-sy/2,z:czL+sz},
        {x:cxL+sx/2,y:cyL+sy/2,z:czL}, {x:cxL+sx/2,y:cyL+sy/2,z:czL+sz},
      ];
      const amt = Math.max(0, Math.min(0.95, Number(taper?.amount ?? 0.4)));
      const axis = taper?.axis === 'y' ? 'y' : 'x';
      const side = taper?.side ?? 'top';
      const mod = (p0:any) => {
        const o = { ...p0 };
        if (axis === 'x' && side === 'top') {
          if (o.z > czL + sz*0.5 && o.x > cxL) {
            const t = (o.x - (cxL - sx/2)) / sx;
            o.z = czL + sz * (1 - t * amt);
          }
        } else if (axis === 'y' && side === 'top') {
          if (o.z > czL + sz*0.5) { const t=Math.abs(o.y-cyL)/(sy/2||1); o.z = czL + sz*(1 - t*amt); }
        } else if (axis === 'x' && side === 'bottom') {
          if (o.z < czL + sz*0.5 && o.x > cxL) { const t=(o.x-(cxL-sx/2))/sx; o.z = czL + sz*t*amt; }
        }
        return localToWorld(o.x,o.y,o.z);
      };
      const corners = ptsL.map(mod);
      const pts = corners.map((c) => cam.project(c.x, c.y, c.z));
      if (pts.some((p0) => !p0)) return;
      const pp = pts as Proj[];
      const faces: number[][] = [[0,4,6,2],[1,3,7,5],[0,1,5,4],[2,6,7,3],[0,2,3,1],[4,5,7,6]];
      const faceData = faces.map((idxs, faceIndex) => ({ idxs, zz: idxs.reduce((acc,i)=>acc+pp[i].z,0)/idxs.length, faceIndex })).sort((a,b)=>b.zz-a.zz);
      for (const f of faceData) {
        const poly = f.idxs.map((i)=>pp[i]);
        ctx.beginPath(); ctx.moveTo(poly[0].x,poly[0].y); for(let i=1;i<poly.length;i++) ctx.lineTo(poly[i].x,poly[i].y); ctx.closePath();
        ctx.fillStyle = (topColor && f.faceIndex===1) ? topColor : color;
        ctx.fill(); ctx.strokeStyle = ghost ? 'rgba(200,240,255,0.18)' : 'rgba(0,0,0,0.18)'; ctx.lineWidth=1; ctx.stroke();
      }
    };

    const carModel = model;
    if (carModel && carModel.parts && carModel.parts.length) {
      // wheels from model.wheels if present
      const mw = carModel.wheels;
      if (mw) {
        const wr = Number(mw.radius ?? carModel.wheelRadius ?? 0.30);
        const ww = Number(mw.width ?? carModel.wheelWidth ?? 0.24);
        const frontX = Number(mw.frontAxleX ?? ((carModel.wheelBase ?? 2.5) / 2));
        const rearX = Number(mw.rearAxleX ?? -((carModel.wheelBase ?? 2.5) / 2));
        const yOff = Number(mw.yOffset ?? (((carModel.width ?? 1.7) / 2) - ww * 0.1));
        const segs = Number(mw.segments ?? 10);
        const wColor = resolveModelColor(carModel, mw.color ?? 'wheel', dark);
        const wheelDefs = [
          { x: frontX, y: -yOff, steer: true },
          { x: frontX, y: yOff, steer: true },
          { x: rearX, y: -yOff, steer: false },
          { x: rearX, y: yOff, steer: false },
        ];
        for (const w of wheelDefs) drawCylinder(w.x, w.y, 0, wr, ww, 'y', segs, wColor, w.steer ? steer*0.6 : 0);
      }
      // model parts
      for (const part of carModel.parts) {
        const col = resolveModelColor(carModel, (part as any).color, bodyColor);
        if (part.type === 'box') {
          drawBox(part.center.x, part.center.y, part.center.z, part.size.x, part.size.y, part.size.z, col, (part as any).topColor ? resolveModelColor(carModel, (part as any).topColor, col) : undefined);
        } else if (part.type === 'cylinder') {
          drawCylinder(part.center.x, part.center.y, part.center.z, part.radius, part.length, (part.axis ?? 'y') as any, part.segments ?? 8, col, 0);
        } else if (part.type === 'wedge') {
          drawWedge(part.center.x, part.center.y, part.center.z, part.size.x, part.size.y, part.size.z, (part as any).taper, col, (part as any).topColor ? resolveModelColor(carModel, (part as any).topColor, col) : undefined);
        } else if (part.type === 'quad') {
          drawPoly((part as any).points.map((pt:any)=>localToWorld(pt.x,pt.y,pt.z)), col);
        } else if (part.type === 'tri') {
          drawPoly((part as any).points.map((pt:any)=>localToWorld(pt.x,pt.y,pt.z)), col);
        }
      }
      // lights (still simple markers)
    } else {
    // wheels (cylinders) - fallback uses model dimensions when available
    const wheelRadius = Number(carModel?.wheels?.radius ?? carModel?.wheelRadius ?? 0.29);
    const wheelWidth = Number(carModel?.wheels?.width ?? carModel?.wheelWidth ?? 0.28);
    const frontAxle = Number(carModel?.wheels?.frontAxleX ?? ((carModel?.wheelBase ?? 2.5) / 2));
    const rearAxle = Number(carModel?.wheels?.rearAxleX ?? -((carModel?.wheelBase ?? 2.5) / 2));
    const yOff = Number(carModel?.wheels?.yOffset ?? (((carModel?.width ?? 1.72) / 2) - 0.08));
    const axles = [rearAxle, frontAxle];
    const sides = [-yOff, yOff];
    for (const ax of axles) {
      for (const side of sides) {
        const a = ax > 0 ? steer * 0.6 : 0;
        const segs = 10;
        const half = wheelWidth / 2;
        const ringA: Vec3[] = [];
        const ringB: Vec3[] = [];
        for (let i = 0; i < segs; i++) {
          const ang = (i / segs) * Math.PI * 2;
          const rr = Math.cos(ang) * wheelRadius;
          const rz = Math.sin(ang) * wheelRadius;
          const caa = Math.cos(a), saa = Math.sin(a);
          const lx1 = rr * caa - (-half) * saa;
          const ly1 = rr * saa + (-half) * caa;
          const lx2 = rr * caa - (half) * saa;
          const ly2 = rr * saa + (half) * caa;
          ringA.push(localToWorld(ax + lx1, side + ly1, wheelRadius + rz));
          ringB.push(localToWorld(ax + lx2, side + ly2, wheelRadius + rz));
        }
        const faces: Vec3[][] = [];
        for (let i = 0; i < segs; i++) { const j = (i + 1) % segs; faces.push([ringA[i], ringB[i], ringB[j], ringA[j]]); }
        faces.push([...ringA].reverse());
        faces.push([...ringB]);
        const projFaces = faces.map((poly) => {
          const pts = poly.map((pt) => cam.project(pt.x, pt.y, pt.z));
          if (pts.some((p0) => !p0)) return null;
          const pp = pts as Proj[];
          return { p: pp, zz: pp.reduce((acc, v) => acc + v.z, 0) / pp.length };
        }).filter(Boolean) as Array<{ p: Proj[]; zz: number }>;
        projFaces.sort((a, b) => b.zz - a.zz);
        for (const f of projFaces) {
          ctx.beginPath();
          ctx.moveTo(f.p[0].x, f.p[0].y);
          for (let i = 1; i < f.p.length; i++) ctx.lineTo(f.p[i].x, f.p[i].y);
          ctx.closePath();
          ctx.fillStyle = dark;
          ctx.fill();
          ctx.strokeStyle = ghost ? 'rgba(200,240,255,0.12)' : 'rgba(0,0,0,0.22)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }

    // body
    const bodyL = Number(carModel?.length ?? 4.1);
    const bodyW = Number(carModel?.width ?? 1.72) * 0.9;
    const bodyH = 0.62;
    const bodyZ = Number(carModel?.rideHeight ?? 0.22) + 0.10;
    drawBox(-0.1, 0, bodyZ, bodyL * 0.9, bodyW, bodyH, bodyColor, bodyColor);
    // cabin
    const cabinH = Math.max(0.55, Number(carModel?.height ?? 1.45) - bodyZ - bodyH + 0.15);
    drawBox(-0.25, 0, bodyZ + bodyH - 0.02, bodyL * 0.38, bodyW * 0.82, cabinH, cabinColor, resolveModelColor(carModel,'glass','#9fd0ea'));

    }

    // headlights / taillights
    const hl = (lx:number, ly:number, lz:number, col:string) => {
      const p = cam.project(...(() => { const w=localToWorld(lx,ly,lz); return [w.x,w.y,w.z] as [number,number,number]; })());
      if (!p) return;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(1.5, p.scale * 0.05), 0, Math.PI*2);
      ctx.fill();
    };
    if (!ghost) {
      hl(1.82, -0.45, 0.62, '#ffe9a6');
      hl(1.82, 0.45, 0.62, '#ffe9a6');
      hl(-1.95, -0.5, 0.58, brake > 0.1 ? '#ff4a3a' : '#a83028');
      hl(-1.95, 0.5, 0.58, brake > 0.1 ? '#ff4a3a' : '#a83028');
    }

    if (label) {
      const lp = cam.project(base.x, base.y, base.z + 2.2);
      if (lp) {
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillText(label, lp.x + 1, lp.y + 1);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fillText(label, lp.x, lp.y);
      }
    }
  }
}

function dustColor(surface: DrivingSurface): { r: number; g: number; b: number } {
  switch (surface) {
    case 'gravel':
      return { r: 196, g: 176, b: 140 };
    case 'tarmac':
      return { r: 130, g: 128, b: 124 };
    case 'grass':
      return { r: 150, g: 150, b: 100 };
    default:
      return { r: 120, g: 122, b: 88 };
  }
}
