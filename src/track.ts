import { clamp, fbm, makeRng, pick, randRange, TAU, wrapAngle } from './math';

export type SurfaceKind = 'gravel' | 'tarmac';
export type DrivingSurface = SurfaceKind | 'grass' | 'forest';

export interface TrackSample {
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  /** Unit vector pointing to the right of the driving direction. */
  nx: number;
  ny: number;
  /** Half width of the drivable road, metres. */
  halfWidth: number;
  /** Distance from the start along the centreline. */
  s: number;
  /** Signed curvature, 1/m. Positive turns right on screen. */
  curvature: number;
  surface: SurfaceKind;
  /** Elevation, metres. */
  z: number;
  /** DEM height under this sample when the stage was first built (author offset base). */
  demZ?: number;
}

export interface PaceNote {
  s: number;
  dir: -1 | 1;
  severity: number;
  radius: number;
  lengthM: number;
  cornerIndex: number;
}

export interface SurfaceRun {
  from: number;
  to: number;
  surface: SurfaceKind;
}

export interface Tree {
  x: number;
  y: number;
  r: number;
  tone: number;
  kind: 0 | 1;
}

export interface Prop {
  x: number;
  y: number;
  s: number;
  kind: 'rock' | 'bush' | 'pole' | 'house' | 'spectator' | 'car';
  size: number;
  seed: number;
  /** Facing direction in radians, for cars/houses/spectators. */
  heading?: number;
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
}

/** Build inputs kept on the terrain so a patch can be rebuilt on its own. */
export interface TerrainEditBase {
  seed: number;
  /** Distance to the road for every cell (metres). */
  dist: Float32Array;
  /** Road elevation of the nearest road sample for every cell. */
  roadZ: Float32Array;
  /** Half width of the road at the nearest road sample for every cell. */
  roadW: Float32Array;
  /** Base height of a cell where the DEM has no sample (as computed by buildTerrain). */
  fallback: Float64Array;
}

export interface Terrain {
  /** World-space min corner (metres). */
  x0: number;
  y0: number;
  /** Cell size in metres. */
  cell: number;
  cols: number;
  rows: number;
  /** Row-major heights [row * cols + col], metres. */
  heights: Float32Array;
  /** Inputs used by refreshTerrainRegion; set by buildTerrain. */
  edit?: TerrainEditBase;
  /** Author's height offsets at terrain vertices: [world x, world y, delta]. */
  offsets?: Array<[number, number, number]>;
  /** Locally refined height patches (2–10 m cells) over the coarse 10 m grid. */
  patches?: TerrainPatch[];
}

/** A locally refined, axis-aligned patch of the heightfield. */
export interface TerrainPatch {
  x0: number;
  y0: number;
  cell: number;
  cols: number;
  rows: number;
  heights: number[];
}

export interface Track {
  /** The seed the player asked for; stable identity for records and the URL. */
  seed: number;
  /** Seed actually used for generation (grows by 7919 on self-intersection retries). */
  genSeed: number;
  /** Set for stages drawn by hand in the editor; used for storage and the URL. */
  customId?: string;
  name: string;
  samples: TrackSample[];
  length: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  notes: PaceNote[];
  checkpoints: number[];
  surfaceRuns: SurfaceRun[];
  props: Prop[];
  trees: Tree[];
  treeGrid: Map<string, Tree[]>;
  treeCell: number;
  terrain: Terrain;
  startS: number;
  finishS: number;
}

const SAMPLE_STEP = 3;
const TARGET_LENGTH = 6900;
const ORBIT_RADIUS = 1500;

const NAME_A = [
  'Северный','Сосновый','Лесной','Каменистый','Забытый','Тихий','Горный','Озёрный','Быстрый','Лисий','Дальний','Старый',
];
const NAME_B = [
  'лог','бор','перевал','разъезд','хребет','спуск','каньон','перелесок','брод','подъём','просёлок','излом',
];

interface Section {
  length: number;
  turn: number;
}

/** Radius above which a bend counts as a straight (flat-out, long gentle curve). */
const STRAIGHT_RADIUS = 300;
/** Straight budget; smoothing transitions add a few metres, keeping straights <= ~300 m. */
const MAX_STRAIGHT = 265;

function buildSections(rng: () => number): Section[] {
  const sections: Section[] = [{ length: 160, turn: 0 }];
  let total = 160;
  let drift = 0;
  let lastDir: -1 | 1 = rng() < 0.5 ? -1 : 1;
  let straightRun = 160;
  let hasTightHairpin = false;
  let lastSectionRadius = Infinity;

  const chooseDir = (forceOpposite = false): -1 | 1 => {
    let dir: -1 | 1;
    if (Math.abs(drift) > 1.1) {
      dir = drift > 0 ? -1 : 1;
    } else if (rng() < 0.58) {
      dir = lastDir === 1 ? -1 : 1;
    } else {
      dir = lastDir;
    }
    // Two tight hairpins in the same direction would close into a full loop
    // that overlaps itself, so the second one must turn the other way.
    if (forceOpposite && dir === lastDir) dir = lastDir === 1 ? -1 : 1;
    lastDir = dir;
    return dir;
  };

  while (total < TARGET_LENGTH - 330) {
    let roll = rng();
    // There must always be a real corner before the straight budget runs out.
    if (straightRun >= 225 && roll < 0.2) roll = 0.5;
    let length: number;
    let turn: number;
    let radius = Infinity;

    if (roll < 0.2) {
      // Straight or barely bending: capped as part of the 300 m straight budget.
      length = Math.min(randRange(rng, 55, 170), MAX_STRAIGHT - straightRun);
      if (length < 30) length = 30;
      turn = randRange(rng, -0.05, 0.05);
    } else if (roll < 0.42) {
      // Fast flowing bend (category 1–2). Radius stays well under 300 m even
      // after the orbit correction nudges the heading.
      radius = randRange(rng, 120, 170);
      turn = randRange(rng, 0.36, 0.62);
      length = radius * turn;
    } else if (roll < 0.62) {
      // Medium-fast corner (category 2–3).
      radius = randRange(rng, 110, 165);
      turn = randRange(rng, 0.42, 0.8);
      length = radius * turn;
    } else if (roll < 0.78) {
      // Medium corner (category 4–5).
      radius = randRange(rng, 66, 102);
      turn = randRange(rng, 0.55, 1.05);
      length = radius * turn;
    } else if (roll < 0.89) {
      // Slow corner (category 5–7).
      radius = randRange(rng, 36, 62);
      turn = randRange(rng, 0.72, 1.3);
      length = radius * turn;
    } else if (roll < 0.955) {
      // Hairpin (category 8).
      radius = randRange(rng, 18, 25);
      turn = randRange(rng, 1.8, 2.7);
      length = radius * turn;
    } else {
      // Tight hairpin (category 9): radius 9–13 m, impossible to take flat out.
      // Long enough (>= 9 samples) that smoothing keeps the peak curvature.
      radius = randRange(rng, 9.5, 12.5);
      turn = randRange(rng, 2.8, 3.2);
      length = radius * turn;
      hasTightHairpin = true;
    }

    const dir = chooseDir((radius < 16 && lastSectionRadius < 45) || (lastSectionRadius < 16 && radius < 45));
    const signedTurn = Math.abs(turn) * dir;
    sections.push({ length, turn: signedTurn });
    drift += signedTurn * 0.55;
    drift *= 0.8;
    total += length;
    if (radius >= STRAIGHT_RADIUS) straightRun += length;
    else if (Math.abs(signedTurn) > 1e-4) straightRun = 0;
    lastSectionRadius = radius;
  }

  // Guarantee at least one proper 9th-category hairpin per generated stage.
  if (!hasTightHairpin) {
    const radius = randRange(rng, 9.5, 12.5);
    const turn = randRange(rng, 2.8, 3.2);
    const length = radius * turn;
    const dir = chooseDir(lastSectionRadius < 45);
    sections.push({ length, turn: turn * dir });
    total += length;
    straightRun = 0;
    lastSectionRadius = radius;
  }

  // Finish straight: if the last section was straight, put a real corner in
  // first so the finish straight is not glued to it beyond the 300 m budget.
  if (straightRun > 150) {
    const radius = randRange(rng, 150, 200);
    const turn = randRange(rng, 0.5, 0.8);
    const length = radius * turn;
    const dir = chooseDir();
    sections.push({ length, turn: turn * dir });
    total += length;
    straightRun = 0;
    lastSectionRadius = radius;
  }
  let finalLen = clamp(TARGET_LENGTH - total, 90, 260);
  if (straightRun + finalLen > MAX_STRAIGHT) finalLen = Math.max(45, MAX_STRAIGHT - straightRun);
  sections.push({ length: finalLen, turn: 0 });
  return sections;
}

export interface RawTrack {
  samples: TrackSample[];
  surfaceRuns: SurfaceRun[];
  length: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface CustomTrackPoint {
  /** Position in satellite-image pixels. */
  x: number;
  y: number;
  /** Material of the section that starts at this point. */
  surface: SurfaceKind;
  /** Optional road elevation in metres (editor). */
  z?: number;
  /** Optional road full width in metres for section starting at this point. */
  width?: number;
}

export interface TerrainPaintPoint {
  /** Position in satellite-image pixels (same space as track points). */
  x: number;
  y: number;
  /** Elevation delta/height in metres. */
  z: number;
  /** Brush radius in metres. */
  r: number;
}

export interface CustomPathInput {
  points: CustomTrackPoint[];
  /** Metres per image pixel (set by calibrating the satellite shot). */
  scale: number;
  /** Base half width of the road, metres. */
  halfWidth: number;
}

function buildPath(seed: number): RawTrack {
  const rng = makeRng(seed);
  const sections = buildSections(rng);

  // Target curvature per sample, then softly rounded so corners flow.
  const target: number[] = [];
  for (const section of sections) {
    const n = Math.max(1, Math.round(section.length / SAMPLE_STEP));
    const k = section.turn / (n * SAMPLE_STEP);
    for (let i = 0; i < n; i++) target.push(k);
  }

  const smooth: number[] = new Array(target.length).fill(0);
  const window = 4;
  for (let i = 0; i < target.length; i++) {
    let sum = 0;
    let count = 0;
    for (let j = -window; j <= window; j++) {
      const idx = i + j;
      if (idx >= 0 && idx < target.length) {
        sum += target[idx];
        count++;
      }
    }
    smooth[i] = sum / count;
  }

  const samples: TrackSample[] = [];
  let x = ORBIT_RADIUS;
  let y = 0;
  let heading = -Math.PI / 2;
  let s = 0;
  const widthPhase = rng() * TAU;
  const widthPhase2 = rng() * TAU;

  for (let i = 0; i < smooth.length; i++) {
    const k = smooth[i];
    heading += k * SAMPLE_STEP;

    // Gently keep the stage orbiting a big open loop so it never folds on itself.
    const desired = Math.atan2(y, x) - Math.PI / 2;
    const err = wrapAngle(desired - heading);
    // Gentle orbit bias keeps the stage from folding; smaller gain means it
    // distorts the designed corner curvatures less.
    heading += clamp(err, -0.55, 0.55) * 0.01;

    const dirX = Math.cos(heading);
    const dirY = Math.sin(heading);
    const halfWidth =
      3.75 +
      0.38 * Math.sin(s * 0.0062 + widthPhase) +
      0.18 * Math.sin(s * 0.019 + widthPhase2);

    samples.push({
      x,
      y,
      dirX,
      dirY,
      nx: -dirY,
      ny: dirX,
      halfWidth,
      s,
      curvature: k,
      surface: 'gravel',
      z: 0,
    });

    x += dirX * SAMPLE_STEP;
    y += dirY * SAMPLE_STEP;
    s += SAMPLE_STEP;
  }

  // Recompute curvature from the integrated heading so it matches the drawn line.
  for (let i = 1; i < samples.length - 1; i++) {
    const a = samples[i - 1];
    const b = samples[i + 1];
    samples[i].curvature = wrapAngle(Math.atan2(b.dirY, b.dirX) - Math.atan2(a.dirY, a.dirX)) / (2 * SAMPLE_STEP);
  }
  if (samples.length > 1) {
    samples[0].curvature = samples[1].curvature;
    samples[samples.length - 1].curvature = samples[samples.length - 2].curvature;
  }

  // Procedural elevation profile (metres): rolling hills, slope-limited.
  const zPhase = randRange(rng, 0, TAU);
  const zPhase2 = randRange(rng, 0, TAU);
  let z = 0;
  for (let i = 0; i < samples.length; i++) {
    const ss = samples[i].s;
    const target =
      Math.sin(ss * 0.0018 + zPhase) * 14 +
      Math.sin(ss * 0.0042 + zPhase2) * 5 +
      Math.sin(ss * 0.0007 + zPhase * 0.4) * 18;
    const dz = clamp(target - z, -1.0, 1.0);
    z += dz * 0.12;
    samples[i].z = z;
  }
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 1; i < samples.length - 1; i++) {
      samples[i].z = (samples[i - 1].z + samples[i].z * 2 + samples[i + 1].z) / 4;
    }
  }
  for (let i = 0; i < samples.length; i++) {
    const d = Math.min(samples[i].s, s - samples[i].s);
    const k = clamp(d / 90, 0, 1);
    samples[i].z = samples[i].z * (0.2 + 0.8 * k);
  }

  // Alternate gravel and tarmac sections.
  let cursor = 0;
  let surface: SurfaceKind = 'gravel';
  while (cursor < samples.length) {
    const runM = surface === 'gravel' ? randRange(rng, 260, 760) : randRange(rng, 190, 480);
    const count = Math.max(1, Math.round(runM / SAMPLE_STEP));
    const end = Math.min(samples.length, cursor + count);
    for (let i = cursor; i < end; i++) samples[i].surface = surface;
    cursor = end;
    if (rng() < 0.72) surface = surface === 'gravel' ? 'tarmac' : 'gravel';
  }

  // Lightly widen tarmac and narrow the tightest gravel bends.
  for (const sample of samples) {
    const k = Math.abs(sample.curvature);
    const tighten = clamp(k * 30, 0, 0.55);
    sample.halfWidth = clamp(sample.halfWidth - tighten, 3.1, 4.7);
  }

  const surfaceRuns: SurfaceRun[] = [];
  for (let i = 0; i < samples.length; i++) {
    const kind = samples[i].surface;
    const last = surfaceRuns[surfaceRuns.length - 1];
    if (!last || last.surface !== kind) surfaceRuns.push({ from: i, to: i + 1, surface: kind });
    else last.to = i + 1;
  }

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const sample of samples) {
    x0 = Math.min(x0, sample.x);
    y0 = Math.min(y0, sample.y);
    x1 = Math.max(x1, sample.x);
    y1 = Math.max(y1, sample.y);
  }
  const margin = 260;
  return {
    samples,
    surfaceRuns,
    length: s,
    bbox: { x0: x0 - margin, y0: y0 - margin, x1: x1 + margin, y1: y1 + margin },
  };
}

/**
 * Build a smooth stage from points traced over a satellite image.
 * Points and scale are in image space; the returned samples are world metres.
 */
export function buildCustomRaw(input: CustomPathInput): RawTrack | null {
  const scale = input.scale;
  if (!Number.isFinite(scale) || scale <= 0) return null;

  const clean: CustomTrackPoint[] = [];
  for (const point of input.points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const last = clean[clean.length - 1];
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.5) continue;
    clean.push({
      x: point.x,
      y: point.y,
      surface: point.surface === 'tarmac' ? 'tarmac' : 'gravel',
      z: Number.isFinite(point.z) ? Number(point.z) : 0,
      width: Number.isFinite(point.width) ? Number(point.width) : undefined,
    });
  }
  const n = clean.length;
  if (n < 2) return null;

  // Reflected phantom points keep the spline tangent natural at both ends.
  const at = (i: number): { x: number; y: number } => {
    if (i < 0) return { x: 2 * clean[0].x - clean[1].x, y: 2 * clean[0].y - clean[1].y };
    if (i >= n) return { x: 2 * clean[n - 1].x - clean[n - 2].x, y: 2 * clean[n - 1].y - clean[n - 2].y };
    return clean[i];
  };

  // Dense centripetal Catmull-Rom sampling, tagged by source section.
  const denseX: number[] = [];
  const denseY: number[] = [];
  const denseSeg: number[] = [];
  const alpha = 0.5;

  for (let i = 0; i < n - 1; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const d01 = Math.max(1e-4, Math.hypot(p1.x - p0.x, p1.y - p0.y) ** alpha);
    const d12 = Math.max(1e-4, Math.hypot(p2.x - p1.x, p2.y - p1.y) ** alpha);
    const d23 = Math.max(1e-4, Math.hypot(p3.x - p2.x, p3.y - p2.y) ** alpha);
    const t0 = 0;
    const t1 = t0 + d01;
    const t2 = t1 + d12;
    const t3 = t2 + d23;
    const segmentPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const steps = clamp(Math.ceil((segmentPx * scale) / 1.5), 4, 180);

    for (let j = 0; j < steps; j++) {
      const t = t1 + ((t2 - t1) * j) / steps;
      const a1x = ((t1 - t) * p0.x + (t - t0) * p1.x) / (t1 - t0);
      const a1y = ((t1 - t) * p0.y + (t - t0) * p1.y) / (t1 - t0);
      const a2x = ((t2 - t) * p1.x + (t - t1) * p2.x) / (t2 - t1);
      const a2y = ((t2 - t) * p1.y + (t - t1) * p2.y) / (t2 - t1);
      const a3x = ((t3 - t) * p2.x + (t - t2) * p3.x) / (t3 - t2);
      const a3y = ((t3 - t) * p2.y + (t - t2) * p3.y) / (t3 - t2);
      const b1x = ((t2 - t) * a1x + (t - t0) * a2x) / (t2 - t0);
      const b1y = ((t2 - t) * a1y + (t - t0) * a2y) / (t2 - t0);
      const b2x = ((t3 - t) * a2x + (t - t1) * a3x) / (t3 - t1);
      const b2y = ((t3 - t) * a2y + (t - t1) * a3y) / (t3 - t1);
      denseX.push(((t2 - t) * b1x + (t - t1) * b2x) / (t2 - t1));
      denseY.push(((t2 - t) * b1y + (t - t1) * b2y) / (t2 - t1));
      denseSeg.push(i);
    }
  }
  denseX.push(clean[n - 1].x);
  denseY.push(clean[n - 1].y);
  denseSeg.push(n - 2);

  // Resample at the same ~3 m spacing the rest of the game uses.
  const cumulative: number[] = [0];
  for (let i = 1; i < denseX.length; i++) {
    cumulative.push(
      cumulative[i - 1] + Math.hypot(denseX[i] - denseX[i - 1], denseY[i] - denseY[i - 1]) * scale,
    );
  }
  const total = cumulative[cumulative.length - 1];
  if (!Number.isFinite(total) || total < 40 || total > 30000) return null;

  const count = Math.max(2, Math.round(total / SAMPLE_STEP) + 1);
  const step = total / (count - 1);
  const px = new Array<number>(count);
  const py = new Array<number>(count);
  const surfaceOf = new Array<SurfaceKind>(count);
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    const target = i === count - 1 ? total : i * step;
    while (cursor < denseX.length - 2 && cumulative[cursor + 1] < target) cursor++;
    const span = cumulative[cursor + 1] - cumulative[cursor];
    const f = span > 1e-9 ? clamp((target - cumulative[cursor]) / span, 0, 1) : 0;
    px[i] = denseX[cursor] + (denseX[cursor + 1] - denseX[cursor]) * f;
    py[i] = denseY[cursor] + (denseY[cursor + 1] - denseY[cursor]) * f;
    surfaceOf[i] = clean[clamp(denseSeg[cursor], 0, n - 2)].surface;
  }

  // Interpolate road elevation from control points (z in metres).
  const denseZ: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const z1 = Number.isFinite(clean[i].z) ? Number(clean[i].z) : 0;
    const z2 = Number.isFinite(clean[i + 1].z) ? Number(clean[i + 1].z) : z1;
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const d01 = Math.max(1e-4, Math.hypot(p1.x - p0.x, p1.y - p0.y) ** 0.5);
    const d12 = Math.max(1e-4, Math.hypot(p2.x - p1.x, p2.y - p1.y) ** 0.5);
    const d23 = Math.max(1e-4, Math.hypot(p3.x - p2.x, p3.y - p2.y) ** 0.5);
    const t0 = 0, t1 = t0 + d01, t2 = t1 + d12, t3 = t2 + d23;
    const segmentPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const steps = clamp(Math.ceil((segmentPx * scale) / 1.5), 4, 180);
    for (let j = 0; j < steps; j++) {
      const tt = j / steps;
      denseZ.push(z1 + (z2 - z1) * tt);
    }
  }
  denseZ.push(Number.isFinite(clean[n - 1].z) ? Number(clean[n - 1].z) : 0);
  const pz = new Array<number>(count).fill(0);
  {
    let cursorZ = 0;
    for (let i = 0; i < count; i++) {
      const target = i === count - 1 ? total : i * step;
      while (cursorZ < denseX.length - 2 && cumulative[cursorZ + 1] < target) cursorZ++;
      const span = cumulative[cursorZ + 1] - cumulative[cursorZ];
      const f = span > 1e-9 ? clamp((target - cumulative[cursorZ]) / span, 0, 1) : 0;
      const zA = denseZ[cursorZ] ?? 0;
      const zB = denseZ[cursorZ + 1] ?? zA;
      pz[i] = zA + (zB - zA) * f;
    }
  }

  const rawHeadings = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(count - 1, i + 1);
    const dx = px[b] - px[a];
    const dy = py[b] - py[a];
    rawHeadings[i] = Math.abs(dx) + Math.abs(dy) > 1e-9 ? Math.atan2(dy, dx) : 0;
  }
  const headings = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    let sx = 0;
    let sy = 0;
    for (let j = -2; j <= 2; j++) {
      const h = rawHeadings[clamp(i + j, 0, count - 1)];
      sx += Math.cos(h);
      sy += Math.sin(h);
    }
    headings[i] = Math.atan2(sy, sx);
  }
  const rawCurvature = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(count - 1, i + 1);
    const denom = Math.max(1e-6, (b - a) * step);
    rawCurvature[i] = wrapAngle(headings[b] - headings[a]) / denom;
  }
  const curvature = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    let weightSum = 0;
    for (let j = -3; j <= 3; j++) {
      const weight = 1 / (1 + Math.abs(j));
      sum += rawCurvature[clamp(i + j, 0, count - 1)] * weight;
      weightSum += weight;
    }
    curvature[i] = sum / weightSum;
  }

  const baseHalfDefault = clamp(input.halfWidth, 2.4, 6.2);
  // Per-point width (full width metres) mapped to dense samples by nearest control segment.
  const pointHalf = clean.map((p) => clamp(((Number.isFinite(p.width) ? Number(p.width) : baseHalfDefault * 2) / 2), 2.0, 8.0));
  const denseHalf: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const d01 = Math.max(1e-4, Math.hypot(p1.x - p0.x, p1.y - p0.y) ** 0.5);
    const d12 = Math.max(1e-4, Math.hypot(p2.x - p1.x, p2.y - p1.y) ** 0.5);
    const d23 = Math.max(1e-4, Math.hypot(p3.x - p2.x, p3.y - p2.y) ** 0.5);
    const t0 = 0, t1 = t0 + d01, t2 = t1 + d12, t3 = t2 + d23;
    const segmentPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const steps = clamp(Math.ceil((segmentPx * scale) / 1.5), 4, 180);
    const h1 = pointHalf[i] ?? baseHalfDefault;
    const h2 = pointHalf[i + 1] ?? h1;
    for (let j = 0; j < steps; j++) {
      const tt = j / steps;
      denseHalf.push(h1 + (h2 - h1) * tt);
    }
  }
  denseHalf.push(pointHalf[n - 1] ?? baseHalfDefault);
  const pHalf = new Array<number>(count).fill(baseHalfDefault);
  {
    let cursorH = 0;
    for (let i = 0; i < count; i++) {
      const target = i === count - 1 ? total : i * step;
      while (cursorH < denseX.length - 2 && cumulative[cursorH + 1] < target) cursorH++;
      const span = cumulative[cursorH + 1] - cumulative[cursorH];
      const f = span > 1e-9 ? clamp((target - cumulative[cursorH]) / span, 0, 1) : 0;
      const hA = denseHalf[cursorH] ?? baseHalfDefault;
      const hB = denseHalf[cursorH + 1] ?? hA;
      pHalf[i] = hA + (hB - hA) * f;
    }
  }

  const samples: TrackSample[] = [];
  for (let i = 0; i < count; i++) {
    const k = curvature[i];
    const heading = headings[i];
    const baseHalf = clamp(pHalf[i] ?? baseHalfDefault, 2.0, 8.0);
    const halfWidth = clamp(baseHalf - clamp(Math.abs(k) * 30, 0, 0.8), 2.0, baseHalf);
    samples.push({
      x: px[i] * scale,
      y: py[i] * scale,
      dirX: Math.cos(heading),
      dirY: Math.sin(heading),
      nx: -Math.sin(heading),
      ny: Math.cos(heading),
      halfWidth,
      s: i * step,
      curvature: k,
      surface: surfaceOf[i],
      z: pz[i] ?? 0,
    });
  }

  const surfaceRuns: SurfaceRun[] = [];
  for (let i = 0; i < samples.length; i++) {
    const kind = samples[i].surface;
    const last = surfaceRuns[surfaceRuns.length - 1];
    if (!last || last.surface !== kind) surfaceRuns.push({ from: i, to: i + 1, surface: kind });
    else last.to = i + 1;
  }

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const sample of samples) {
    x0 = Math.min(x0, sample.x);
    y0 = Math.min(y0, sample.y);
    x1 = Math.max(x1, sample.x);
    y1 = Math.max(y1, sample.y);
  }
  const margin = 260;
  return {
    samples,
    surfaceRuns,
    length: total,
    bbox: { x0: x0 - margin, y0: y0 - margin, x1: x1 + margin, y1: y1 + margin },
  };
}

/**
 * True when two non-neighbouring parts of the centreline come closer than
 * their road widths allow (crossing, loop or overlapping arms).
 * Samples along one tight hairpin stay at least ~2R apart, so the short
 * neighbour window only skips points on the same stretch of road.
 */
export function hasSelfIntersection(samples: TrackSample[]): boolean {
  const MIN_INDEX_GAP = 8; // 24 m of arc: same stretch / adjacent hairpin samples
  const cell = 16;
  const grid = new Map<string, number[]>();
  const key = (cx: number, cy: number) => `${cx},${cy}`;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const k = key(Math.floor(s.x / cell), Math.floor(s.y / cell));
    const arr = grid.get(k);
    if (arr) arr.push(i);
    else grid.set(k, [i]);
  }
  for (let i = MIN_INDEX_GAP; i < samples.length; i++) {
    const a = samples[i];
    const cx = Math.floor(a.x / cell);
    const cy = Math.floor(a.y / cell);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const arr = grid.get(key(cx + ox, cy + oy));
        if (!arr) continue;
        for (const j of arr) {
          if (j > i - MIN_INDEX_GAP) continue;
          const b = samples[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const clearance = a.halfWidth + b.halfWidth + 1.5;
          if (dx * dx + dy * dy < clearance * clearance) return true;
        }
      }
    }
  }
  return false;
}

/** True when the stage folds back onto itself or ends where it started. */
function isSane(raw: RawTrack): boolean {
  const { samples, bbox } = raw;
  if (bbox.x1 - bbox.x0 > 7000 || bbox.y1 - bbox.y0 > 7000) return false;
  if (hasSelfIntersection(samples)) return false;

  const start = samples[6];
  const finish = samples[samples.length - 6];
  const gap = Math.hypot(start.x - finish.x, start.y - finish.y);
  if (gap < 180) return false;

  // The finish should point away from the start rather than straight back at it.
  const toStartX = start.x - finish.x;
  const toStartY = start.y - finish.y;
  if (finish.dirX * toStartX + finish.dirY * toStartY > 0) return false;

  return true;
}

export function extractNotes(samples: TrackSample[]): PaceNote[] {
  const notes: PaceNote[] = [];
  // Anything gentler than ~300 m radius is a straight, not a pace note.
  const threshold = 1 / STRAIGHT_RADIUS;
  const minRun = 4;
  const mergeGap = 10;
  let i = 0;

  while (i < samples.length) {
    if (Math.abs(samples[i].curvature) < threshold) {
      i++;
      continue;
    }
    // A run ends when the curvature changes sign: an S-bend must become two
    // separate pace notes, never one note in the first direction.
    const runDir = Math.sign(samples[i].curvature);
    let j = i;
    while (j < samples.length && Math.abs(samples[j].curvature) >= threshold && Math.sign(samples[j].curvature) === runDir) j++;

    let runStart = i;
    let runEnd = j;
    while (runStart < runEnd && Math.abs(samples[runStart].curvature) < threshold * 1.2) runStart++;
    while (runEnd > runStart && Math.abs(samples[runEnd - 1].curvature) < threshold * 1.2) runEnd--;

    if (runEnd - runStart >= minRun) {
      const last = notes[notes.length - 1];
      const startS = samples[runStart].s;
      const mags: number[] = [];
      for (let q = runStart; q < runEnd; q++) mags.push(Math.abs(samples[q].curvature));
      mags.sort((a, b) => a - b);
      // Use a high percentile instead of the average: a fast entry that flows
      // into a tight hairpin must still be called by its tightest part.
      const peak = mags[Math.floor(mags.length * 0.9)] ?? mags[mags.length - 1];
      const radius = 1 / Math.max(0.0005, peak);
      if (last && last.dir === runDir && startS - (last.s + last.lengthM) < mergeGap) {
        // Same corner, continue it if the direction agrees.
        last.radius = Math.min(last.radius, radius);
        last.severity = severityFor(last.radius);
        last.lengthM += (runEnd - runStart) * SAMPLE_STEP;
      } else {
        notes.push({
          s: startS,
          dir: samples[runStart].curvature >= 0 ? 1 : -1,
          severity: severityFor(radius),
          radius,
          lengthM: (runEnd - runStart) * SAMPLE_STEP,
          cornerIndex: notes.length,
        });
      }
    }
    i = Math.max(j, i + 1);
  }

  return notes;
}

function severityFor(radius: number): number {
  // 9 = самый крутой, 1 = самый быстрый (радиус > 200 м)
  // Шкала близка к квадратичной по радиусу (скорость поворота ~ sqrt(R)).
  if (radius < 15) return 9;
  if (radius < 25) return 8;
  if (radius < 35) return 7;
  if (radius < 50) return 6;
  if (radius < 70) return 5;
  if (radius < 95) return 4;
  if (radius < 130) return 3;
  if (radius < 200) return 2;
  return 1;
}

function buildTreeGrid(trees: Tree[], cell: number): Map<string, Tree[]> {
  const grid = new Map<string, Tree[]>();
  for (const tree of trees) {
    const k = `${Math.floor(tree.x / cell)},${Math.floor(tree.y / cell)}`;
    const arr = grid.get(k);
    if (arr) arr.push(tree);
    else grid.set(k, [tree]);
  }
  return grid;
}



export interface DemGrid {
  x0:number; y0:number; cell:number; cols:number; rows:number;
  heights?:number[]; cells?:Array<[number,number,number]>; extra?:Array<[number,number,number,number?]>;
  /** Incremented by the editor when node heights change, to invalidate caches. */
  version?: number;
}
const demCellCache = new WeakMap<DemGrid, { version: number; vals: Float64Array; any: boolean }>();

function demHeightAt(grid: DemGrid, x:number, y:number): number | null {
  const fx = (x - grid.x0) / grid.cell;
  const fy = (y - grid.y0) / grid.cell;
  const c0 = Math.floor(fx), r0 = Math.floor(fy);
  const tx = clamp(fx - c0, 0, 1), ty = clamp(fy - r0, 0, 1);
  const c1 = clamp(c0 + 1, 0, grid.cols - 1), r1 = clamp(r0 + 1, 0, grid.rows - 1);
  const cc0 = clamp(c0, 0, grid.cols - 1), rr0 = clamp(r0, 0, grid.rows - 1);

  if (grid.cells) {
    let cached = demCellCache.get(grid);
    if (!cached || cached.version !== (grid.version ?? 0)) {
      // Dense copy of the sparse cells (NaN = no sample). It is refilled far
      // faster than a Map is rebuilt when the version changes on every drag
      // frame, and Float64 keeps the exact height values.
      const size = grid.cols * grid.rows;
      const vals = cached && cached.vals.length === size ? cached.vals : new Float64Array(size);
      vals.fill(NaN);
      let any = false;
      for (const [c, r, h] of grid.cells) {
        if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) continue;
        vals[r * grid.cols + c] = h;
        any = true;
      }
      if (any) {
        // Nearest-sample fill (multi-source BFS): cells without a sample take
        // the value of the nearest sampled cell. The DEM then defines one
        // continuous surface over the whole terrain instead of stopping at the
        // last sampled cell, which used to leave a cliff where the sampler
        // (editor corridor) ended.
        const queue = new Int32Array(size);
        let head = 0;
        let tail = 0;
        for (let i = 0; i < size; i++) if (vals[i] === vals[i]) queue[tail++] = i;
        while (head < tail) {
          const i = queue[head++];
          const r = Math.floor(i / grid.cols);
          const c = i - r * grid.cols;
          const v = vals[i];
          if (c > 0 && vals[i - 1] !== vals[i - 1]) { vals[i - 1] = v; queue[tail++] = i - 1; }
          if (c < grid.cols - 1 && vals[i + 1] !== vals[i + 1]) { vals[i + 1] = v; queue[tail++] = i + 1; }
          if (r > 0 && vals[i - grid.cols] !== vals[i - grid.cols]) { vals[i - grid.cols] = v; queue[tail++] = i - grid.cols; }
          if (r < grid.rows - 1 && vals[i + grid.cols] !== vals[i + grid.cols]) { vals[i + grid.cols] = v; queue[tail++] = i + grid.cols; }
        }
      }
      cached = { version: grid.version ?? 0, vals, any };
      demCellCache.set(grid, cached);
    }
    if (!cached.any) return null;
    const vals = cached.vals;
    const i00 = vals[rr0 * grid.cols + cc0];
    const i10 = vals[rr0 * grid.cols + c1];
    const i01 = vals[r1 * grid.cols + cc0];
    const i11 = vals[r1 * grid.cols + c1];
    const aa = i00 + (i10 - i00) * tx;
    const bb = i01 + (i11 - i01) * tx;
    return aa + (bb - aa) * ty;
  }

  const heights = grid.heights ?? [];
  const i00 = heights[rr0*grid.cols+cc0] ?? 0;
  const i10 = heights[rr0*grid.cols+c1] ?? 0;
  const i01 = heights[r1*grid.cols+cc0] ?? 0;
  const i11 = heights[r1*grid.cols+c1] ?? 0;
  const aa = i00 + (i10-i00)*tx; const bb = i01 + (i11-i01)*tx; return aa + (bb-aa)*ty;
}
/**
 * Terrarium tiles occasionally contain single bad pixels (voids / spot values)
 * hundreds of metres away from their neighbours. Replace such outliers with
 * the median of the surrounding 3x3 cells before the heightmap is built.
 */
export function sanitizeDemGrid(grid: DemGrid): DemGrid {
  const { cols, rows } = grid;
  if (grid.cells) {
    const map = new Map<number, number>();
    for (const [c, r, h] of grid.cells) map.set(r * cols + c, h);
    const limit = Math.max(20, grid.cell * 0.5);
    for (const [idx, h] of [...map]) {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const neighbours: number[] = [];
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
          const v = map.get(rr * cols + cc);
          if (v !== undefined) neighbours.push(v);
        }
      }
      if (neighbours.length < 3) continue;
      neighbours.sort((a, b) => a - b);
      const median = neighbours[neighbours.length >> 1];
      if (Math.abs(h - median) > limit) map.set(idx, median);
    }
    return { ...grid, cells: [...map].map(([idx, h]) => [idx % cols, Math.floor(idx / cols), h] as [number, number, number]) };
  }
  const out = Array.from(grid.heights ?? []);
  const limit = Math.max(20, grid.cell * 0.5);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const h = out[i];
      if (!Number.isFinite(h)) { out[i] = 0; continue; }
      const neighbours: number[] = [];
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const rr = r + dr;
          const cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
          const v = out[rr * cols + cc];
          if (Number.isFinite(v)) neighbours.push(v);
        }
      }
      if (neighbours.length < 3) continue;
      neighbours.sort((a, b) => a - b);
      const median = neighbours[neighbours.length >> 1];
      if (Math.abs(h - median) > limit) out[i] = median;
    }
  }
  return { ...grid, heights: out };
}

/** Distance (m) over which the terrain blends from the road corridor to the natural surface. */
const ROAD_BLEND = 90;

/**
 * Road elevation for a sample. With a DEM it follows the current DEM height
 * (so editing a DEM node under the road is visible) plus the author's offset
 * from the point's z. Without a DEM the point z is the absolute elevation.
 */
function roadElevation(sm: TrackSample, dem?: DemGrid): number {
  if (!dem) return sm.z;
  const now = demHeightAt(dem, sm.x, sm.y) ?? sm.z;
  if (sm.demZ === undefined) sm.demZ = now;
  return now + (sm.z - sm.demZ);
}

/** Add the author's vertex offsets, exactly at the rendered grid vertices. */
function applyHeightOffsets(
  heights: Float32Array,
  x0: number,
  y0: number,
  cell: number,
  cols: number,
  rows: number,
  offsets: Array<[number, number, number]> | undefined,
  cMin = 0,
  cMax = cols - 1,
  rMin = 0,
  rMax = rows - 1,
): void {
  if (!offsets?.length) return;
  for (const [wx, wy, dz] of offsets) {
    const c = Math.round((wx - x0) / cell);
    const r = Math.round((wy - y0) / cell);
    if (c < cMin || c > cMax || r < rMin || r > rMax || c < 0 || c >= cols || r < 0 || r >= rows) continue;
    heights[r * cols + c] += dz;
  }
}

function buildTerrain(
  raw: RawTrack,
  seed: number,
  paint: Array<{x:number;y:number;z:number;r:number}> = [],
  dem?: DemGrid,
  offsets?: Array<[number, number, number]>,
  patches?: TerrainPatch[],
): Terrain {
  // No median filtering and no smoothing: the editor and the game both use the
  // exact heights the author sees. Bad DEM pixels are corrected by hand.
  const cell = 10; // metres (good balance for ~7km stage)
  const margin = 80;
  const x0 = Math.floor((raw.bbox.x0 - margin) / cell) * cell;
  const y0 = Math.floor((raw.bbox.y0 - margin) / cell) * cell;
  const x1 = Math.ceil((raw.bbox.x1 + margin) / cell) * cell;
  const y1 = Math.ceil((raw.bbox.y1 + margin) / cell) * cell;
  const cols = Math.max(2, Math.round((x1 - x0) / cell) + 1);
  const rows = Math.max(2, Math.round((y1 - y0) / cell) + 1);
  const heights = new Float32Array(cols * rows);
  // Base height of the cells the DEM does not cover; a patch reuses it so it
  // does not have to evaluate fbm again on every drag frame.
  const fallback = new Float64Array(cols * rows);

  // Distance to road + nearest road Z, filled by splatting samples.
  const dist = new Float32Array(cols * rows);
  const roadZ = new Float32Array(cols * rows);
  const roadW = new Float32Array(cols * rows);
  dist.fill(1e9);
  for (let i = 0; i < raw.samples.length; i++) {
    const sm = raw.samples[i];
    const c0 = Math.floor((sm.x - x0) / cell);
    const r0 = Math.floor((sm.y - y0) / cell);
    const rad = 4; // cells
    for (let rr = r0 - rad; rr <= r0 + rad; rr++) {
      for (let cc = c0 - rad; cc <= c0 + rad; cc++) {
        if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
        const wx = x0 + cc * cell;
        const wy = y0 + rr * cell;
        const d = Math.hypot(wx - sm.x, wy - sm.y);
        const idx = rr * cols + cc;
        if (d < dist[idx]) {
          dist[idx] = d;
          // With a DEM the corridor follows the *current* DEM height at the
          // road, not the point's baked z. Otherwise editing a DEM node near
          // the road had no visible effect: the corridor stayed at the old z.
          roadZ[idx] = roadElevation(sm, dem);
          roadW[idx] = sm.halfWidth ?? 4;
        }
      }
    }
  }
  // Fill any untouched cells with the nearest of the same coarse road samples
  // (every 8th). Values must match the brute-force scan exactly, so the fast
  // path is exact: for each bucket of cells only the samples that can beat the
  // sample nearest to the bucket centre are compared (all others are provably
  // farther from every cell of the bucket). The full scan was the largest cost
  // of a rebuild on a long stage.
  {
    const coarse = 8;
    const count = Math.ceil(raw.samples.length / coarse);
    if (count > 0) {
      const sx = new Float64Array(count);
      const sy = new Float64Array(count);
      const sz = new Float64Array(count);
      const sw = new Float64Array(count);
      for (let k = 0, i = 0; i < raw.samples.length; i += coarse, k++) {
        const sm = raw.samples[i];
        sx[k] = sm.x;
        sy[k] = sm.y;
        sz[k] = roadElevation(sm, dem);
        sw[k] = sm.halfWidth ?? 4;
      }
      const bucket = Math.max(cell * 8, 80);
      const bw = Math.max(1, Math.ceil((x1 - x0) / bucket));
      const bh = Math.max(1, Math.ceil((y1 - y0) / bucket));
      // Farthest a cell can be from its bucket centre (at most a half diagonal).
      const halfDiag = bucket * Math.SQRT1_2;
      const candidates: number[] = [];
      for (let br = 0; br < bh; br++) {
        const cy = y0 + (br + 0.5) * bucket;
        const r0 = Math.floor((br * bucket) / cell);
        // Inclusive: a cell exactly on the bucket edge is handled by the
        // lower bucket first and skipped (dist already set) by the next one.
        const r1 = Math.min(rows - 1, Math.floor(((br + 1) * bucket) / cell));
        if (r1 < r0) continue;
        for (let bc = 0; bc < bw; bc++) {
          const cx = x0 + (bc + 0.5) * bucket;
          // Nearest sample to the bucket centre, then every sample within
          // (that distance + two half diagonals): enough to cover any sample
          // that can be nearest to a cell of this bucket.
          let nearSq = Infinity;
          for (let k = 0; k < count; k++) {
            const dx = cx - sx[k];
            const dy = cy - sy[k];
            const d = dx * dx + dy * dy;
            if (d < nearSq) nearSq = d;
          }
          const limit = Math.sqrt(nearSq) + 2 * halfDiag;
          const limitSq = limit * limit;
          candidates.length = 0;
          for (let k = 0; k < count; k++) {
            const dx = cx - sx[k];
            const dy = cy - sy[k];
            if (dx * dx + dy * dy <= limitSq) candidates.push(k);
          }
          if (!candidates.length) continue;
          const c0 = Math.floor((bc * bucket) / cell);
          const c1 = Math.min(cols - 1, Math.floor(((bc + 1) * bucket) / cell));
          if (c1 < c0) continue;
          for (let r = r0; r <= r1; r++) {
            const wy = y0 + r * cell;
            for (let c = c0; c <= c1; c++) {
              const idx = r * cols + c;
              if (dist[idx] < 1e8) continue;
              const wx = x0 + c * cell;
              let best = Infinity;
              let bestK = 0;
              // Candidates are in ascending sample order, so a strict `<`
              // resolves ties exactly like the original sequential scan.
              for (let q = 0; q < candidates.length; q++) {
                const k = candidates[q];
                const dx = wx - sx[k];
                const dy = wy - sy[k];
                const d = dx * dx + dy * dy;
                if (d < best) { best = d; bestK = k; }
              }
              dist[idx] = Math.sqrt(best);
              roadZ[idx] = sz[bestK];
              roadW[idx] = sw[bestK];
            }
          }
        }
      }
    }
  }

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = x0 + c * cell;
      const y = y0 + r * cell;
      const idx = r * cols + c;
      const rz = roadZ[idx];
      const d = dist[idx];
      // Base terrain: DEM (real) when available, otherwise procedural hills.
      let base: number;
      if (dem) {
        const demBase = demHeightAt(dem, x, y);
        if (demBase === null) {
          base = rz + (fbm(x / 260, y / 260, seed + 9001, 4) - 0.5) * 18;
          fallback[idx] = base;
        } else {
          base = demBase;
        }
      } else {
        const hills = (fbm(x / 260, y / 260, seed + 9001, 4) - 0.5) * 18;
        const bumps = (fbm(x / 70, y / 70, seed + 1337, 3) - 0.5) * 4;
        base = rz + hills + bumps;
        fallback[idx] = base;
      }
      // The road is built through the control point heights (rz): a flat
      // corridor around the centreline, then the terrain blends back to the
      // natural surface (DEM, or procedural hills) over ROAD_BLEND metres.
      // The old blend mixed rz into the DEM with a 0.85 cap and flattened the
      // corridor to `base - 0.25`, so the road followed the DEM while the
      // point heights only bulged the terrain 10..150 m away from it.
      const corridor = roadW[idx] + Math.max(6, cell * 1.2);
      const t = clamp((d - corridor) / ROAD_BLEND, 0, 1);
      const blend = t * t * (3 - 2 * t);
      let z = rz + (base - rz) * blend;
      // Roadside ditch just outside the corridor, fading out with the blend.
      z -= 0.45 * clamp((d - corridor) / 12, 0, 1) * (1 - blend);

      // Legacy brush points are ignored: relief is edited by DEM nodes only.
      heights[idx] = z;
    }
  }

  // Manually refined nodes (legacy patches) and the new vertex offsets are
  // applied last so they keep their exact heights.
  applyRefinedNodes(heights, cols, rows, x0, y0, cell, dem?.extra ?? [], 0, cols - 1, 0, rows - 1);
  applyHeightOffsets(heights, x0, y0, cell, cols, rows, offsets);

  return { x0, y0, cell, cols, rows, heights, offsets, patches, edit: { seed, dist, roadZ, roadW, fallback } };
}

/**
 * Blend refined DEM nodes (the editor's local grid patch) into heights,
 * limited to [cMin..cMax] x [rMin..rMax].
 *
 * The nodes form a fine local grid while the terrain grid is 10 m, so a
 * terrain vertex takes the normalised weighted average of the nodes around
 * it (inverse distance, the nearest node dominates). The old code lerped the
 * nodes one after another with weight 1 - d/r: overlapping nodes cancelled
 * each other and the result depended on where a terrain vertex happened to
 * fall between the patch nodes. The patch now covers the vertices within a
 * node radius fully and fades into the terrain over one terrain cell beyond
 * it, so its edge is not a cliff.
 */
function applyRefinedNodes(
  heights: Float32Array,
  cols: number,
  rows: number,
  x0: number,
  y0: number,
  cell: number,
  nodes: Array<[number, number, number, number?]>,
  cMin: number,
  cMax: number,
  rMin: number,
  rMax: number,
): void {
  if (!nodes.length || cMin > cMax || rMin > rMax) return;
  const w = cMax - cMin + 1;
  const h = rMax - rMin + 1;
  const sumW = new Float32Array(w * h);
  const sumH = new Float32Array(w * h);
  const nearD = new Float32Array(w * h).fill(Infinity);
  const nearR = new Float32Array(w * h);
  let touched = false;
  for (const node of nodes) {
    const [ex, ey, eh] = node;
    const radius = node[3] ?? cell * 2.5;
    if (!(radius > 0)) continue;
    // Blend within the node radius, fade out one terrain cell further.
    const reach = radius + cell;
    const c0 = Math.max(cMin, Math.floor((ex - reach - x0) / cell));
    const c1 = Math.min(cMax, Math.ceil((ex + reach - x0) / cell));
    const r0 = Math.max(rMin, Math.floor((ey - reach - y0) / cell));
    const r1 = Math.min(rMax, Math.ceil((ey + reach - y0) / cell));
    if (c0 > c1 || r0 > r1) continue;
    for (let r = r0; r <= r1; r++) {
      const yy = y0 + r * cell;
      for (let c = c0; c <= c1; c++) {
        const d = Math.hypot(x0 + c * cell - ex, yy - ey);
        if (d >= reach) continue;
        const i = (r - rMin) * w + (c - cMin);
        const dd = d * d + 0.01;
        const wt = 1 / (dd * dd);
        sumW[i] += wt;
        sumH[i] += wt * eh;
        if (d < nearD[i]) { nearD[i] = d; nearR[i] = radius; }
        touched = true;
      }
    }
  }
  if (!touched) return;
  for (let r = rMin; r <= rMax; r++) {
    for (let c = cMin; c <= cMax; c++) {
      const i = (r - rMin) * w + (c - cMin);
      if (!(sumW[i] > 0)) continue;
      const surface = sumH[i] / sumW[i];
      // Full weight inside the nearest node's radius, then a short fade
      // proportional to that radius (at most one terrain cell): a patch node
      // covers its lattice cell and is fully gone by the next lattice point,
      // so a patch does not bleed into the ring of terrain cells around it.
      const fade = clamp(nearR[i] * 0.3, 2, cell);
      const t = clamp((nearD[i] - nearR[i]) / fade, 0, 1);
      const alpha = 1 - t * t * (3 - 2 * t);
      if (alpha <= 0) continue;
      const idx = r * cols + c;
      heights[idx] = heights[idx] * (1 - alpha) + surface * alpha;
    }
  }
}

/**
 * Recompute a rectangle of terrain cells after the DEM was edited in place
 * (a relief node was dragged). It mirrors buildTerrain: base heights are
 * rebuilt from the inputs kept in terrain.edit and every refined node is
 * blended on top again, so the patch matches a full rebuild exactly while
 * touching only the cells around the edit. Used by the editor to update the
 * 3D view while dragging.
 */
export function refreshTerrainRegion(
  terrain: Terrain,
  dem: DemGrid | undefined,
  cMin: number,
  cMax: number,
  rMin: number,
  rMax: number,
): void {
  const edit = terrain.edit;
  if (!edit) return;
  const { x0, y0, cell, cols, rows, heights } = terrain;
  const c0 = Math.max(0, Math.min(cols - 1, cMin));
  const c1 = Math.max(0, Math.min(cols - 1, cMax));
  const r0 = Math.max(0, Math.min(rows - 1, rMin));
  const r1 = Math.max(0, Math.min(rows - 1, rMax));
  if (c0 > c1 || r0 > r1) return;
  const seed = edit.seed;
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const x = x0 + c * cell;
      const y = y0 + r * cell;
      const idx = r * cols + c;
      const rz = edit.roadZ[idx];
      const d = edit.dist[idx];
      // Same base as buildTerrain: DEM sample when present, otherwise the
      // procedural value it stored in `fallback` (same double, same result).
      let base: number;
      if (dem) {
        const demBase = demHeightAt(dem, x, y);
        base = demBase === null ? edit.fallback[idx] : demBase;
      } else {
        base = edit.fallback[idx];
      }
      // Same road corridor as buildTerrain: flat at the road elevation, then
      // blending to the base surface over ROAD_BLEND metres.
      const corridor = edit.roadW[idx] + Math.max(6, cell * 1.2);
      const t = clamp((d - corridor) / ROAD_BLEND, 0, 1);
      const blend = t * t * (3 - 2 * t);
      let z = rz + (base - rz) * blend;
      z -= 0.45 * clamp((d - corridor) / 12, 0, 1) * (1 - blend);
      heights[idx] = z;
    }
  }
  applyRefinedNodes(heights, cols, rows, x0, y0, cell, dem?.extra ?? [], c0, c1, r0, r1);
  applyHeightOffsets(heights, x0, y0, cell, cols, rows, terrain.offsets, c0, c1, r0, r1);
}

/**
 * World-space copy of the editor DEM: node x/y go from pixels to metres.
 * The refined node radius is already in metres (see TerrainDemGrid.extra) and
 * stays as is; a missing radius stays missing so applyRefinedNodes falls back
 * to its default (2.5 terrain cells) instead of blending with radius 0.
 */
export function scaleTerrainDem(dem: DemGrid, scale: number): DemGrid {
  return {
    ...dem,
    x0: dem.x0 * scale,
    y0: dem.y0 * scale,
    cell: dem.cell * scale,
    extra: (dem.extra ?? []).map(([x, y, h, r]) =>
      r === undefined
        ? ([x * scale, y * scale, h] as [number, number, number])
        : ([x * scale, y * scale, h, r] as [number, number, number, number])),
  };
}

/**
 * Height of the actual rendered terrain surface: the same two triangles that
 * `buildTerrainMesh` uses (a,d,b and b,d,e). Bilinear interpolation looked
 * plausible but did not match the mesh, which made the road hang above the
 * ground or disappear under it and left the car visually half-submerged.
 * Physics, road placement and the editor all go through this one function.
 */
function gridHeight(
  x0: number, y0: number, cell: number, cols: number, rows: number,
  heights: ArrayLike<number>, x: number, y: number,
): number {
  const fx = (x - x0) / cell;
  const fy = (y - y0) / cell;
  const c0 = clamp(Math.floor(fx), 0, cols - 1);
  const r0 = clamp(Math.floor(fy), 0, rows - 1);
  const c1 = clamp(c0 + 1, 0, cols - 1);
  const r1 = clamp(r0 + 1, 0, rows - 1);
  const h00 = heights[r0 * cols + c0] ?? 0;
  if (c1 === c0 || r1 === r0) return h00;
  const h10 = heights[r0 * cols + c1] ?? 0;
  const h01 = heights[r1 * cols + c0] ?? 0;
  const h11 = heights[r1 * cols + c1] ?? 0;
  const tx = clamp(fx - c0, 0, 1);
  const ty = clamp(fy - r0, 0, 1);
  // Triangle (a,d,b): tx + ty <= 1. Triangle (b,d,e): the other half.
  if (tx + ty <= 1) return h00 * (1 - tx - ty) + h10 * tx + h01 * ty;
  return h11 * (tx + ty - 1) + h10 * (1 - ty) + h01 * (1 - tx);
}

export function terrainHeightAt(terrain: Terrain, x: number, y: number): number {
  // Fine patches win over the coarse grid: their vertices are real geometry,
  // not just handles that move the same 10 m vertices again.
  const patches = terrain.patches;
  if (patches) {
    for (let i = patches.length - 1; i >= 0; i--) {
      const p = patches[i];
      const endX = p.x0 + (p.cols - 1) * p.cell;
      const endY = p.y0 + (p.rows - 1) * p.cell;
      if (x >= p.x0 && x <= endX && y >= p.y0 && y <= endY) {
        return gridHeight(p.x0, p.y0, p.cell, p.cols, p.rows, p.heights, x, y);
      }
    }
  }
  return gridHeight(terrain.x0, terrain.y0, terrain.cell, terrain.cols, terrain.rows, terrain.heights, x, y);
}
function pointInPolygon(x: number, y: number, points: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

interface TrackArea { kind: 'forest' | 'field'; points: Array<{ x: number; y: number }> }

function generateTrees(raw: RawTrack, seed: number, areas: TrackArea[] = []): Tree[] {
  const rng = makeRng(seed ^ 0x9e3779b9);
  const { samples, bbox } = raw;
  const trees: Tree[] = [];

  const cell = 24;
  const roadGrid = new Map<string, number[]>();
  for (let i = 0; i < samples.length; i++) {
    const k = `${Math.floor(samples[i].x / cell)},${Math.floor(samples[i].y / cell)}`;
    const arr = roadGrid.get(k);
    if (arr) arr.push(i);
    else roadGrid.set(k, [i]);
  }

  const nearRoad = (x: number, y: number): boolean => {
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const arr = roadGrid.get(`${cx + ox},${cy + oy}`);
        if (!arr) continue;
        for (const idx of arr) {
          const sample = samples[idx];
          const dx = x - sample.x;
          const dy = y - sample.y;
          if (dx * dx + dy * dy < (sample.halfWidth + 5.5) ** 2) return true;
        }
      }
    }
    return false;
  };

  const spacing = 13;
  // Very large hand-drawn worlds should not stall the browser; the forest
  // simply stops growing once the budget is spent.
  const maxTrees = 70000;
  outer: for (let gy = bbox.y0; gy < bbox.y1; gy += spacing) {
    for (let gx = bbox.x0; gx < bbox.x1; gx += spacing) {
      const x = clamp(gx + randRange(rng, -4.5, 4.5), bbox.x0, bbox.x1);
      const y = clamp(gy + randRange(rng, -4.5, 4.5), bbox.y0, bbox.y1);
      const inField = areas.some((a) => a.kind === 'field' && pointInPolygon(x, y, a.points));
      const inForest = areas.some((a) => a.kind === 'forest' && pointInPolygon(x, y, a.points));
      if (inField) continue;
      if (nearRoad(x, y)) continue;
      if (!inForest) {
        const density = fbm(x / 210, y / 210, seed + 31, 4);
        const forest = fbm(x / 640, y / 640, seed + 77, 3);
        const threshold = 0.5 - (forest - 0.5) * 0.42;
        if (density < threshold) continue;
      }
      trees.push({
        x,
        y,
        r: randRange(rng, 2.4, 5.2),
        tone: rng(),
        kind: rng() < 0.22 ? 1 : 0,
      });
      if (trees.length >= maxTrees) break outer;
    }
  }
  return trees;
}

function generateProps(raw: RawTrack, seed: number): Prop[] {
  const rng = makeRng(seed ^ 0x51ed270b);
  const props: Prop[] = [];
  const count = Math.round(raw.length / 14);
  for (let i = 0; i < count; i++) {
    const s = randRange(rng, 10, raw.length - 10);
    const idx = clamp(Math.round(s / SAMPLE_STEP), 0, raw.samples.length - 1);
    const sample = raw.samples[idx];
    const side = rng() < 0.5 ? -1 : 1;
    const offset = sample.halfWidth + randRange(rng, 1.2, 5.5);
    const x = sample.x + sample.nx * offset * side;
    const y = sample.y + sample.ny * offset * side;
    const roll = rng();
    props.push({
      x,
      y,
      s: sample.s,
      kind: roll < 0.38 ? 'rock' : roll < 0.82 ? 'bush' : 'pole',
      size: randRange(rng, 0.35, 1.1),
      seed: rng(),
    });
  }
  return props;
}

/** Put the road surface on top of the final terrain (also for generated tracks). */
export function layRoadOnTerrain(samples: TrackSample[], terrain: Terrain): void {
  for (const sample of samples) {
    sample.z = terrainHeightAt(terrain, sample.x, sample.y) + 0.06;
  }
}

/** Village houses, spectators and parked cars along generated stages. */
function generateSceneryProps(raw: RawTrack, seed: number): Prop[] {
  const rng = makeRng((seed ^ 0x7a11c0de) >>> 0);
  const props: Prop[] = [];
  const place = (s: number, offset: number, kind: Prop['kind'], size: number, facing: 'road' | 'along') => {
    if (raw.length < 30) return;
    const ss = clamp(s, 10, raw.length - 10);
    const sm = raw.samples[clamp(Math.round(ss / SAMPLE_STEP), 0, raw.samples.length - 1)];
    const side = rng() < 0.5 ? -1 : 1;
    const x = sm.x + sm.nx * offset * side;
    const y = sm.y + sm.ny * offset * side;
    const heading = facing === 'road'
      ? Math.atan2(sm.y - y, sm.x - x)
      : Math.atan2(sm.dirY, sm.dirX) + (rng() < 0.5 ? 0 : Math.PI);
    props.push({ x, y, s: ss, kind, size, seed: rng(), heading });
  };

  const houses = clamp(Math.round(raw.length / 650), 2, 14);
  for (let i = 0; i < houses; i++) {
    place(randRange(rng, 20, raw.length - 20), randRange(rng, 18, 55), 'house', randRange(rng, 0.8, 1.3), 'road');
  }

  const crowds = clamp(Math.round(raw.length / 180), 3, 24);
  for (let i = 0; i < crowds; i++) {
    const anchor = randRange(rng, 20, raw.length - 20);
    const count = 2 + Math.floor(rng() * 7);
    for (let j = 0; j < count; j++) {
      place(anchor + randRange(rng, -6, 6), randRange(rng, 5, 13), 'spectator', randRange(rng, 0.8, 1.15), 'road');
    }
  }

  const parked = clamp(Math.round(raw.length / 800), 2, 10);
  for (let i = 0; i < parked; i++) {
    place(randRange(rng, 20, raw.length - 20), randRange(rng, baseHalfWidth(raw) + 3, baseHalfWidth(raw) + 10), 'car', 1, 'along');
  }

  return props;
}

function baseHalfWidth(raw: RawTrack): number {
  const sm = raw.samples[Math.floor(raw.samples.length / 2)];
  return sm?.halfWidth ?? 4;
}

export function generateTrack(seed: number): Track {
  let raw: RawTrack | null = null;
  let usedSeed = seed;
  for (let attempt = 0; attempt < 160; attempt++) {
    usedSeed = (seed + attempt * 7919) >>> 0;
    const candidate = buildPath(usedSeed);
    if (isSane(candidate)) {
      raw = candidate;
      break;
    }
  }
  if (!raw) {
    usedSeed = seed;
    raw = buildPath(seed);
  }

  const rng = makeRng(usedSeed);
  const trees = generateTrees(raw, usedSeed);
  const treeCell = 64;
  const name = `${pick(rng, NAME_A)} ${pick(rng, NAME_B)}`;
  const length = raw.length;
  const terrain = buildTerrain(raw, usedSeed);
  layRoadOnTerrain(raw.samples, terrain);

  return {
    seed: seed >>> 0,
    genSeed: usedSeed,
    name,
    samples: raw.samples,
    length,
    bbox: raw.bbox,
    notes: extractNotes(raw.samples),
    checkpoints: [length / 3, (length * 2) / 3],
    surfaceRuns: raw.surfaceRuns,
    props: [...generateProps(raw, usedSeed), ...generateSceneryProps(raw, usedSeed)],
    trees,
    treeGrid: buildTreeGrid(trees, treeCell),
    treeCell,
    terrain,
    startS: 10,
    finishS: length - 14,
  };
}

export interface CustomTrackOptions {
  name: string;
  /** Numeric identity used for the URL, records and deterministic scenery. */
  seed: number;
  /** Stable string id used by the editor and the menu. */
  customId: string;
}

/**
 * Points added by hand after "DEM heights" stay at z = 0. The road is built
 * through the control point heights, so on a DEM stage such a point would dig
 * the road down to sea level; a point without a height takes the DEM height
 * under it instead. A real 0 is kept when the DEM is at sea level too.
 */
export function liftUnsetPointHeights<T extends { x: number; y: number; z?: number }>(
  points: T[],
  scale: number,
  dem: DemGrid | undefined,
): T[] {
  if (!dem) return points;
  let out: T[] | null = null;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (Number.isFinite(p.z) && p.z !== 0) continue;
    const h = demHeightAt(dem, p.x * scale, p.y * scale);
    if (h === null || Math.abs(h) < 30) continue;
    if (!out) out = points.slice();
    out[i] = { ...p, z: h };
  }
  return out ?? points;
}

/** Fully playable stage from hand-traced points. Throws when the path is unusable. */
export function generateCustomTrack(
  input: CustomPathInput & {
    terrainPaint?: Array<{x:number;y:number;z:number;r:number}>;
    terrainDem?: DemGrid;
    props?: Array<{x:number;y:number;kind:Prop['kind'];size:number;heading?:number;scaleX?:number;scaleY?:number;scaleZ?:number}>;
    areas?: TrackArea[];
    /** Author's height offsets at terrain vertices: [world x, world y, delta]. */
    terrainOffsets?: Array<[number, number, number]>;
    /** Locally refined height patches (real fine geometry). */
    terrainPatches?: TerrainPatch[];
    /** Reuse a forest from an earlier build of the same geometry (editor). */
    trees?: Tree[];
  },
  options: CustomTrackOptions,
): Track {
  const dem = input.terrainDem ? scaleTerrainDem(input.terrainDem, input.scale) : undefined;
  const raw = buildCustomRaw({ ...input, points: liftUnsetPointHeights(input.points, input.scale, dem) });
  if (!raw) throw new Error('custom-track-invalid');

  const seed = (options.seed >>> 0) || 1;
  const areas = (input.areas ?? []).map((a) => ({
    kind: a.kind,
    points: a.points.map((p) => ({ x: p.x * input.scale, y: p.y * input.scale })),
  }));
  const trees = input.trees ?? generateTrees(raw, seed, areas);
  const treeCell = 64;
  const length = raw.length;
  const startS = Math.max(4, Math.min(10, length * 0.02));
  const finishS = length - Math.max(8, Math.min(14, length * 0.02));
  const paint = (input.terrainPaint ?? []).map(p => ({ x: p.x * input.scale, y: p.y * input.scale, z: p.z, r: p.r * input.scale }));
  const terrain = buildTerrain(raw, seed, paint, dem as any, input.terrainOffsets, input.terrainPatches);
  layRoadOnTerrain(raw.samples, terrain);

  return {
    seed,
    genSeed: seed,
    customId: options.customId,
    name: options.name.trim() || 'Моя трасса',
    samples: raw.samples,
    length,
    bbox: raw.bbox,
    notes: extractNotes(raw.samples),
    checkpoints: [length / 3, (length * 2) / 3],
    surfaceRuns: raw.surfaceRuns,
    props: [
      ...generateProps(raw, seed),
      ...(input.props ?? []).map((p) => ({
        x: p.x * input.scale,
        y: p.y * input.scale,
        s: 0,
        kind: p.kind,
        size: p.size,
        seed: 0.5,
        heading: p.heading ?? 0,
        scaleX: p.scaleX,
        scaleY: p.scaleY,
        scaleZ: p.scaleZ,
      })),
    ],
    trees,
    treeGrid: buildTreeGrid(trees, treeCell),
    treeCell,
    terrain,
    startS,
    finishS,
  };
}

export interface TrackQuery {
  index: number;
  s: number;
  lateral: number;
  distance: number;
  sample: TrackSample;
}

/** Nearest centreline point. `hint` is the previous index for a fast local search. */
export function queryTrack(track: Track, x: number, y: number, hint = -1, hintRadius = 90): TrackQuery {
  const samples = track.samples;
  const n = samples.length;
  let best = Infinity;
  let bestIndex = 0;

  const scan = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const sample = samples[i];
      const dx = x - sample.x;
      const dy = y - sample.y;
      const d = dx * dx + dy * dy;
      if (d < best) {
        best = d;
        bestIndex = i;
      }
    }
  };

  if (hint >= 0) {
    // A smaller local window is useful for wheel material probes; ordinary
    // centreline queries keep the wider default. Distant/off-track queries
    // still fall back to the full search below.
    const radius = Math.max(0, Math.floor(hintRadius));
    scan(Math.max(0, hint - radius), Math.min(n, hint + radius + 1));
    if (best > 70 * 70) scan(0, n);
  } else {
    scan(0, n);
  }

  const sample = samples[bestIndex];
  const dx = x - sample.x;
  const dy = y - sample.y;
  return {
    index: bestIndex,
    s: sample.s,
    lateral: dx * sample.nx + dy * sample.ny,
    distance: Math.sqrt(best),
    sample,
  };
}

const SURFACE_PARAMS = {
  tarmac: { grip: 1.02, rolling: 0.55, rollingResistance: 0, drag: 0.00055, roughness: 0.1, label: 'асфальт' },
  gravel: { grip: 0.74, rolling: 1.1, rollingResistance: 0.015, drag: 0.0008, roughness: 0.6, label: 'гравий' },
  grass: { grip: 0.65, rolling: 4.2, rollingResistance: 0.025, drag: 0.0045, roughness: 1, label: 'обочина' },
  forest: { grip: 0.65, rolling: 9, rollingResistance: 0.04, drag: 0.011, roughness: 1.4, label: 'лес' },
} as const;

export function surfaceParams(surface: DrivingSurface) {
  return SURFACE_PARAMS[surface];
}

export interface SurfaceInfo {
  surface: DrivingSurface;
  onRoad: boolean;
  offset: number;
}

export function surfaceAt(track: Track, query: TrackQuery): SurfaceInfo {
  const sample = query.sample;
  const abs = Math.abs(query.lateral);
  if (abs <= sample.halfWidth) {
    return { surface: sample.surface, onRoad: true, offset: query.lateral };
  }
  if (abs <= sample.halfWidth + 7) {
    return { surface: 'grass', onRoad: false, offset: query.lateral };
  }
  return { surface: 'forest', onRoad: false, offset: query.lateral };
}

/** Visible trees for a world-space rectangle. */
export function treesInRect(track: Track, x0: number, y0: number, x1: number, y1: number, out: Tree[]): Tree[] {
  out.length = 0;
  const cell = track.treeCell;
  const cx0 = Math.floor(x0 / cell);
  const cy0 = Math.floor(y0 / cell);
  const cx1 = Math.floor(x1 / cell);
  const cy1 = Math.floor(y1 / cell);
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const arr = track.treeGrid.get(`${cx},${cy}`);
      if (!arr) continue;
      for (const tree of arr) {
        if (tree.x >= x0 && tree.x <= x1 && tree.y >= y0 && tree.y <= y1) out.push(tree);
      }
    }
  }
  return out;
}

/** Helper for the renderer: index range near a distance along the stage. */
export function indexAtS(track: Track, s: number): number {
  return clamp(Math.round(s / SAMPLE_STEP), 0, track.samples.length - 1);
}

export function sampleAtS(track: Track, s: number): TrackSample {
  return track.samples[indexAtS(track, s)];
}

export { SAMPLE_STEP };
