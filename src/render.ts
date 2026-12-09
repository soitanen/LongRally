import { clamp, fbm, makeRng, smoothstep } from './math';
import type { Camera } from './camera';
import type { CarState } from './physics';
import type { DrivingSurface, Prop, Track, TrackQuery, Tree } from './track';
import { indexAtS, treesInRect } from './track';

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
  time: number;
}

const DETAIL_TILE_M = 56;

export class Renderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private track: Track | null = null;
  private terrain: HTMLCanvasElement | null = null;
  private detailTile: HTMLCanvasElement | null = null;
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
    this.terrain = buildTerrain(track);
    this.detailTile = buildDetailTile(track.genSeed);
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
    ctx.fillStyle = '#5c6b3f';
    ctx.fillRect(0, 0, width, height);

    const zoom = camera.zoom;
    const shakeAmp = camera.shake * (scene.onRoad ? 0.12 : 0.5);
    const shakeX = Math.sin(time * 41.3) * shakeAmp + Math.sin(time * 23.7) * shakeAmp * 0.5;
    const shakeY = Math.cos(time * 37.1) * shakeAmp + Math.cos(time * 19.3) * shakeAmp * 0.5;

    // Car is anchored near the bottom of the screen; world rotates so the
    // direction of movement (track) always points UP on screen. The car symbol
    // keeps its own heading, so in a slide it visibly rotates (slip angle).
    const anchorX = width / 2;
    const anchorY = height * 0.72;

    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.scale(zoom, zoom);
    ctx.rotate(-camera.viewHeading - Math.PI / 2);
    ctx.translate(-camera.x + shakeX, -camera.y + shakeY);

    // With camera rotation we need bounds that cover the whole screen.
    const halfDiag = Math.hypot(width, height) / (2 * zoom);
    const viewX0 = camera.x - halfDiag - 4;
    const viewY0 = camera.y - halfDiag - 4;
    const viewX1 = camera.x + halfDiag + 4;
    const viewY1 = camera.y + halfDiag + 4;

    this.drawTerrain(viewX0, viewY0, viewX1, viewY1);
    this.drawTrees(viewX0, viewY0, viewX1, viewY1);
    this.drawProps(track, centerIndex, viewX0, viewY0, viewX1, viewY1);
    this.drawRoad(track, centerIndex);
    this.drawMarks(viewX0, viewY0, viewX1, viewY1);
    this.drawParticles();
    if (ghost) this.drawCarPose(ghost.x, ghost.y, ghost.heading, car.steer, scene.brake, true);
    this.drawCarPose(car.x, car.y, car.heading, car.steer, scene.brake, false);
    this.drawGates(track, centerIndex);

    ctx.restore();

    // Soft vignette.
    const grad = ctx.createRadialGradient(
      width / 2,
      height / 2,
      Math.min(width, height) * 0.32,
      width / 2,
      height / 2,
      Math.max(width, height) * 0.72,
    );
    grad.addColorStop(0, 'rgba(10,14,8,0)');
    grad.addColorStop(1, 'rgba(8,11,7,0.34)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  private drawTerrain(x0: number, y0: number, x1: number, y1: number): void {
    const { ctx } = this;
    const track = this.track!;
    if (this.terrain) {
      const b = track.bbox;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.terrain, b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    }

    if (!this.detailTile) return;
    const size = DETAIL_TILE_M;
    const sx = Math.floor(x0 / size) * size;
    const sy = Math.floor(y0 / size) * size;
    ctx.globalAlpha = 0.5;
    for (let y = sy; y < y1; y += size) {
      for (let x = sx; x < x1; x += size) {
        ctx.drawImage(this.detailTile, x, y, size, size);
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawTrees(x0: number, y0: number, x1: number, y1: number): void {
    const { ctx } = this;
    const track = this.track!;
    treesInRect(track, x0, y0, x1, y1, this.treeBuf);

    // Shadows first so canopies overlap them nicely.
    ctx.fillStyle = 'rgba(20,28,15,0.24)';
    for (const tree of this.treeBuf) {
      ctx.beginPath();
      ctx.ellipse(tree.x + 2.1, tree.y + 2.7, tree.r * 1.02, tree.r * 0.82, 0.35, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const tree of this.treeBuf) {
      const deciduous = tree.kind === 0;
      const r = Math.round(deciduous ? 48 + tree.tone * 38 : 34 + tree.tone * 22);
      const g = Math.round(deciduous ? 82 + tree.tone * 42 : 66 + tree.tone * 30);
      const b = Math.round(deciduous ? 44 + tree.tone * 18 : 44 + tree.tone * 12);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.beginPath();
      ctx.arc(tree.x, tree.y, tree.r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `rgba(${r + 34},${g + 40},${b + 18},0.55)`;
      ctx.beginPath();
      ctx.arc(tree.x - tree.r * 0.28, tree.y - tree.r * 0.3, tree.r * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawProps(track: Track, centerIndex: number, x0: number, y0: number, x1: number, y1: number): void {
    const { ctx } = this;
    const carS = track.samples[centerIndex]?.s ?? 0;
    for (const prop of track.props) {
      if (Math.abs(prop.s - carS) > 340) continue;
      if (prop.x < x0 || prop.x > x1 || prop.y < y0 || prop.y > y1) continue;
      this.drawProp(prop);
    }
  }

  private drawProp(prop: Prop): void {
    const { ctx } = this;
    if (prop.kind === 'rock') {
      const rng = makeRng(Math.floor(prop.seed * 1e9));
      ctx.fillStyle = 'rgba(20,26,18,0.25)';
      ctx.beginPath();
      ctx.ellipse(prop.x + 0.4, prop.y + 0.5, prop.size * 0.9, prop.size * 0.6, 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      const sides = 6;
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        const r = prop.size * (0.7 + rng() * 0.5);
        const px = prop.x + Math.cos(a) * r;
        const py = prop.y + Math.sin(a) * r * 0.8;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = '#8f8a7e';
      ctx.fill();
      ctx.strokeStyle = 'rgba(50,48,42,0.6)';
      ctx.lineWidth = 0.08;
      ctx.stroke();
      return;
    }
    if (prop.kind === 'bush') {
      const r = prop.size * 1.1;
      ctx.fillStyle = 'rgba(22,30,16,0.22)';
      ctx.beginPath();
      ctx.ellipse(prop.x + 0.35, prop.y + 0.45, r, r * 0.8, 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#4d6c33';
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(prop.x + (i - 1) * r * 0.6, prop.y + (i === 1 ? -r * 0.25 : 0), r * (0.7 + i * 0.12), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(128,158,84,0.5)';
      ctx.beginPath();
      ctx.arc(prop.x - r * 0.35, prop.y - r * 0.4, r * 0.45, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    // Marker pole.
    ctx.fillStyle = '#e5e1d4';
    ctx.beginPath();
    ctx.arc(prop.x, prop.y, 0.34, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#c94a34';
    ctx.beginPath();
    ctx.arc(prop.x, prop.y, 0.2, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawRoad(track: Track, centerIndex: number): void {
    const { ctx } = this;
    const n = track.samples.length;
    const from = Math.max(0, centerIndex - 160);
    const to = Math.min(n - 1, centerIndex + 160);
    if (to <= from) return;

    // Shoulders.
    const shoulder = new Path2D();
    this.addRibbon(shoulder, track, from, to, 1.5);
    ctx.fillStyle = 'rgba(96,88,60,0.85)';
    ctx.fill(shoulder);

    // Road surface split by material.
    for (const run of track.surfaceRuns) {
      const a = Math.max(from - 1, run.from);
      const b = Math.min(to + 1, run.to - 1);
      if (b < a || run.to <= from || run.from > to) continue;
      const path = new Path2D();
      this.addRibbon(path, track, a, b, 0);
      ctx.fillStyle = run.surface === 'tarmac' ? '#56544f' : '#a08b6a';
      ctx.fill(path);
      if (run.surface === 'tarmac') {
        const path2 = new Path2D();
        this.addRibbon(path2, track, a, b, -0.32);
        ctx.fillStyle = 'rgba(108,106,100,0.38)';
        ctx.fill(path2);
      }
    }

    // Gravel wheel ruts.
    for (const run of track.surfaceRuns) {
      if (run.surface !== 'gravel') continue;
      const a = Math.max(from, run.from);
      const b = Math.min(to, run.to - 1);
      if (b < a || run.to <= from || run.from > to) continue;
      for (const offset of [-1.02, 1.02]) {
        const path = new Path2D();
        for (let i = a; i <= b; i++) {
          const sample = track.samples[i];
          const px = sample.x + sample.nx * offset;
          const py = sample.y + sample.ny * offset;
          if (i === a) path.moveTo(px, py);
          else path.lineTo(px, py);
        }
        ctx.strokeStyle = 'rgba(62,50,35,0.16)';
        ctx.lineWidth = 0.62;
        ctx.lineCap = 'round';
        ctx.stroke(path);
      }
      // Lighter crown in the middle.
      const crown = new Path2D();
      for (let i = a; i <= b; i++) {
        const sample = track.samples[i];
        if (i === a) crown.moveTo(sample.x, sample.y);
        else crown.lineTo(sample.x, sample.y);
      }
      ctx.strokeStyle = 'rgba(224,203,166,0.12)';
      ctx.lineWidth = 2.2;
      ctx.stroke(crown);
    }

    // Soft dark edges.
    for (const side of [1, -1]) {
      const path = new Path2D();
      for (let i = from; i <= to; i++) {
        const sample = track.samples[i];
        const px = sample.x + sample.nx * sample.halfWidth * side;
        const py = sample.y + sample.ny * sample.halfWidth * side;
        if (i === from) path.moveTo(px, py);
        else path.lineTo(px, py);
      }
      ctx.strokeStyle = 'rgba(40,34,26,0.3)';
      ctx.lineWidth = 0.16;
      ctx.stroke(path);
    }
  }

  private addRibbon(path: Path2D, track: Track, from: number, to: number, extra: number): void {
    for (let i = from; i <= to; i++) {
      const sample = track.samples[i];
      const w = sample.halfWidth + extra;
      if (i === from) path.moveTo(sample.x + sample.nx * w, sample.y + sample.ny * w);
      else path.lineTo(sample.x + sample.nx * w, sample.y + sample.ny * w);
    }
    for (let i = to; i >= from; i--) {
      const sample = track.samples[i];
      const w = sample.halfWidth + extra;
      path.lineTo(sample.x - sample.nx * w, sample.y - sample.ny * w);
    }
    path.closePath();
  }

  private drawMarks(x0: number, y0: number, x1: number, y1: number): void {
    const { ctx } = this;
    if (!this.marks.length) return;
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.34;

    for (const dark of [true, false]) {
      ctx.strokeStyle = dark ? 'rgba(24,24,23,0.5)' : 'rgba(92,74,48,0.36)';
      ctx.beginPath();
      for (const mark of this.marks) {
        if (mark.dark !== dark) continue;
        if (mark.x1 < x0 || mark.x1 > x1 || mark.y1 < y0 || mark.y1 > y1) continue;
        ctx.moveTo(mark.x1, mark.y1);
        ctx.lineTo(mark.x2, mark.y2);
      }
      ctx.stroke();
    }
  }

  private drawParticles(): void {
    const { ctx } = this;
    for (const p of this.particles) {
      const t = clamp(p.life / p.maxLife, 0, 1);
      ctx.fillStyle = `rgba(${p.r},${p.g},${p.b},${p.alpha * t})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawCarPose(
    x: number,
    y: number,
    heading: number,
    steer: number,
    brake: number,
    ghost: boolean,
  ): void {
    const { ctx } = this;
    if (!ghost) {
      ctx.save();
      ctx.translate(x + 0.55, y + 0.75);
      ctx.rotate(heading);
      ctx.fillStyle = 'rgba(12,16,10,0.3)';
      ctx.beginPath();
      ctx.roundRect(-2.05, -0.95, 4.1, 1.9, 0.55);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(heading);
    if (ghost) ctx.globalAlpha = 0.3;

    // Wheels.
    ctx.fillStyle = ghost ? '#0d1418' : '#1b1b1d';
    for (const side of [-1, 1]) {
      for (const axle of [-1.18, 1.18]) {
        ctx.save();
        ctx.translate(axle, side * 0.84);
        if (axle > 0) ctx.rotate(steer * 0.9);
        ctx.fillStyle = ghost ? '#0d1418' : '#171719';
        ctx.beginPath();
        ctx.roundRect(-0.36, -0.17, 0.72, 0.34, 0.1);
        ctx.fill();
        ctx.restore();
      }
    }

    // Body.
    const body = ghost ? '#9fe9ff' : '#e2542f';
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.roundRect(-1.98, -0.9, 3.96, 1.8, 0.44);
    ctx.fill();
    ctx.strokeStyle = ghost ? 'rgba(220,250,255,0.6)' : 'rgba(70,25,14,0.55)';
    ctx.lineWidth = 0.06;
    ctx.stroke();

    if (!ghost) {
      // Bonnet stripe and side accents.
      ctx.fillStyle = 'rgba(250,244,228,0.92)';
      ctx.beginPath();
      ctx.roundRect(0.45, -0.22, 1.5, 0.44, 0.12);
      ctx.fill();
      ctx.fillStyle = 'rgba(250,244,228,0.35)';
      ctx.beginPath();
      ctx.roundRect(-1.75, -0.78, 0.32, 1.56, 0.08);
      ctx.fill();
    }

    // Windows.
    ctx.fillStyle = ghost ? 'rgba(32,54,62,0.45)' : '#26343c';
    ctx.beginPath();
    ctx.moveTo(0.52, -0.66);
    ctx.lineTo(1.02, -0.55);
    ctx.lineTo(1.02, 0.55);
    ctx.lineTo(0.52, 0.66);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = ghost ? 'rgba(32,54,62,0.35)' : '#1d292f';
    ctx.beginPath();
    ctx.moveTo(-1.35, -0.62);
    ctx.lineTo(-0.92, -0.55);
    ctx.lineTo(-0.92, 0.55);
    ctx.lineTo(-1.35, 0.62);
    ctx.closePath();
    ctx.fill();

    if (!ghost) {
      // Roof number plate.
      ctx.fillStyle = 'rgba(245,241,228,0.92)';
      ctx.beginPath();
      ctx.arc(-0.12, 0, 0.37, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#20242a';
      ctx.font = 'bold 0.5px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('7', -0.12, 0.02);
      ctx.textAlign = 'start';
      ctx.textBaseline = 'alphabetic';

      // Lights.
      ctx.fillStyle = 'rgba(255,238,180,0.95)';
      ctx.beginPath();
      ctx.roundRect(1.72, -0.66, 0.16, 0.3, 0.05);
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(1.72, 0.36, 0.16, 0.3, 0.05);
      ctx.fill();

      ctx.fillStyle = brake > 0.1 ? '#ff4030' : '#a8281c';
      ctx.beginPath();
      ctx.roundRect(-1.98, -0.68, 0.12, 0.28, 0.04);
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(-1.98, 0.4, 0.12, 0.28, 0.04);
      ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(230,255,255,0.8)';
      ctx.beginPath();
      ctx.roundRect(-1.98, -0.7, 0.1, 0.26, 0.04);
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(-1.98, 0.44, 0.1, 0.26, 0.04);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawGates(track: Track, centerIndex: number): void {
    const carS = track.samples[centerIndex]?.s ?? 0;
    if (Math.abs(track.startS - carS) < 280) {
      this.drawGate(track, track.startS, 'start');
    }
    if (Math.abs(track.finishS - carS) < 280) {
      this.drawGate(track, track.finishS, 'finish');
    }
    for (const cp of track.checkpoints) {
      if (Math.abs(cp - carS) < 280) this.drawGate(track, cp, 'checkpoint');
    }
  }

  private drawGate(track: Track, s: number, kind: 'start' | 'finish' | 'checkpoint'): void {
    const { ctx } = this;
    const idx = indexAtS(track, s);
    const sample = track.samples[idx];
    const angle = Math.atan2(sample.dirY, sample.dirX);
    const w = sample.halfWidth;

    ctx.save();
    ctx.translate(sample.x, sample.y);
    ctx.rotate(angle);

    const postOffset = w + 1.25;
    const postSize = kind === 'checkpoint' ? 0.32 : 0.55;

    if (kind === 'checkpoint') {
      ctx.fillStyle = 'rgba(232,128,42,0.16)';
      ctx.beginPath();
      ctx.rect(-0.5, -w, 1, w * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(232,128,42,0.5)';
      ctx.setLineDash([0.9, 0.7]);
      ctx.lineWidth = 0.18;
      ctx.beginPath();
      ctx.moveTo(0, -w);
      ctx.lineTo(0, w);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      const cells = 12;
      const cell = (w * 2 + 0.4) / cells;
      for (let i = 0; i < cells; i++) {
        for (let j = 0; j < 2; j++) {
          ctx.fillStyle = (i + j) % 2 === 0 ? 'rgba(245,242,232,0.92)' : 'rgba(30,30,30,0.92)';
          ctx.fillRect(-0.55 + j * 0.55, -w - 0.2 + i * cell, 0.55, cell);
        }
      }
    }

    for (const side of [-1, 1]) {
      const py = side * postOffset;
      ctx.fillStyle = kind === 'checkpoint' ? '#e8802a' : '#f3f0e6';
      ctx.beginPath();
      ctx.arc(0, py, postSize, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = kind === 'checkpoint' ? '#9c5015' : '#cf3f2e';
      ctx.beginPath();
      ctx.arc(0, py, postSize * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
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

function buildTerrain(track: Track): HTMLCanvasElement {
  const b = track.bbox;
  const worldW = b.x1 - b.x0;
  const worldH = b.y1 - b.y0;
  const W = 768;
  const H = Math.max(220, Math.min(1024, Math.round((W * worldH) / worldW)));

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const img = ctx.createImageData(W, H);
  const data = img.data;

  const height = new Float32Array(W * H);
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const wx = b.x0 + ((px + 0.5) / W) * worldW;
      const wy = b.y0 + ((py + 0.5) / H) * worldH;
      height[py * W + px] = fbm(wx / 900, wy / 900, track.genSeed + 5, 3);
    }
  }

  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const i = py * W + px;
      const wx = b.x0 + ((px + 0.5) / W) * worldW;
      const wy = b.y0 + ((py + 0.5) / H) * worldH;

      const dryPatch = fbm(wx / 260, wy / 260, track.genSeed + 12, 2);
      const detail = fbm(wx / 70, wy / 70, track.genSeed + 21, 2);
      const forestMacro = fbm(wx / 640, wy / 640, track.genSeed + 77, 2);
      const treeDensity = fbm(wx / 210, wy / 210, track.genSeed + 31, 3);
      const forest = smoothstep(0.42, 0.62, treeDensity - (forestMacro - 0.5) * 0.28);

      const left = height[py * W + Math.max(0, px - 1)];
      const right = height[py * W + Math.min(W - 1, px + 1)];
      const up = height[Math.max(0, py - 1) * W + px];
      const down = height[Math.min(H - 1, py + 1) * W + px];
      const shade = clamp(0.5 + (left - right) * 5.5 + (up - down) * 4.2, 0, 1);
      const shadeMul = 0.84 + shade * 0.3;

      const dry = smoothstep(0.56, 0.78, dryPatch);
      let cr = 112 + dry * 34 + (detail - 0.5) * 16;
      let cg = 127 + dry * 17 + (detail - 0.5) * 14;
      let cb = 69 + dry * 25 + (detail - 0.5) * 10;

      cr = cr * (1 - forest) + 57 * forest;
      cg = cg * (1 - forest) + 79 * forest;
      cb = cb * (1 - forest) + 47 * forest;

      const idx = i * 4;
      data[idx] = clamp(cr * shadeMul, 0, 255);
      data[idx + 1] = clamp(cg * shadeMul, 0, 255);
      data[idx + 2] = clamp(cb * shadeMul, 0, 255);
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

function buildDetailTile(seed: number): HTMLCanvasElement {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const rng = makeRng(seed ^ 0xa1b2c3d4);

  for (let i = 0; i < 900; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const light = rng() < 0.5;
    ctx.fillStyle = light ? 'rgba(220,220,180,0.035)' : 'rgba(20,26,12,0.05)';
    ctx.fillRect(x, y, 1 + rng() * 1.6, 1 + rng() * 1.6);
  }
  for (let i = 0; i < 70; i++) {
    const x = rng() * size;
    const y = rng() * size;
    ctx.strokeStyle = 'rgba(30,42,18,0.05)';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rng() - 0.5) * 5, y + (rng() - 0.5) * 5);
    ctx.stroke();
  }
  return canvas;
}
