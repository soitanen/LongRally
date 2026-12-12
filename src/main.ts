import './style.css';
import { GameAudio } from './audio';
import { createCamera, setViewportHeight, snapCamera, updateCamera } from './camera';
import { Hud, type AssistConfigView } from './hud';
import { Input } from './input';
import { clamp, lerp, wrapAngle } from './math';
// terrain height helper

import {
  CAR_DEFS,
  assistParams,
  assistToggles,
  createCar,
  debugVehicle,
  gearAndRpm,
  getActiveCarId,
  getActiveCarSpec,
  getCarDef,
  resetCar,
  setActiveCar,
  setAssistsEnabled,
  setCarDefs,
  setGroundQuery,
  simulateCar,
  speedOf,
  type CarDef,
  type CarInput,
  type CarSpec,
  type CarState,
} from './physics';
import { Renderer, type RenderTrafficCar } from './render3d';
import { normalizeCarModel, type CarModel } from './carModel';
import { clearBest, formatTime, loadBest, saveBest, type BestRecord, type GhostFrame } from './storage';
import {
  generateCustomTrack,
  generateTrack,
  indexAtS,
  queryTrack,
  surfaceAt,
  surfaceParams,
  terrainHeightAt,
  treesInRect,
  type SurfaceInfo,
  type Track,
  type TrackQuery,
  type Tree,
} from './track';
import {
  deleteCustomTrack,
  loadCustomTrack,
  parseTrackFile,
  saveCustomTrack,
  type CustomTrack,
  type CustomTrackMeta,
} from './custom';
import { buildCustomRaw } from './track';

type Phase = 'loading' | 'menu' | 'countdown' | 'running' | 'paused' | 'finished';

const canvas = document.getElementById('world') as HTMLCanvasElement;
const renderer = new Renderer(canvas);
const hud = new Hud();

function applyAssistConfig(config: AssistConfigView): void {
  assistToggles.enabled = config.enabled;
  assistToggles.steering = config.steering;
  assistToggles.traction = config.traction;
  assistToggles.drift = config.drift;
  assistToggles.brakes = config.brakes;
  assistParams.steeringReach = config.reach;
  assistParams.tractionSlipStart = config.slipStart;
  const spec = getActiveCarSpec();
  (spec as any).assistStrengths = config.strengths;
}
hud.hud.addEventListener('assistconfig', (event) => {
  applyAssistConfig((event as CustomEvent<AssistConfigView>).detail);
});
applyAssistConfig(hud.getAssistConfig());
const input = new Input();
const audio = new GameAudio();

let phase: Phase = 'loading';
let track: Track | null = null;
let best: BestRecord | null = null;

const car = createCar(0, 0, 0);
const camera = createCamera(0, 0, 10);
hud.setCameraMode(camera.mode, camera.fovs[camera.mode]);
hud.hud.addEventListener('camerafov', (event) => {
  camera.fovs[camera.mode] = Number((event as CustomEvent<number>).detail);
});
setViewportHeight(camera, window.innerHeight);
window.addEventListener('resize', () => setViewportHeight(camera, window.innerHeight));

interface TrafficCar {
  id: string;
  name: string;
  color: string;
  car: CarState;
  s: number;
  finished: boolean;
  /** Planned start offset relative to player start, seconds (negative = started earlier, ahead). */
  startOffsetSec: number;
  started: boolean;
}
let traffic: TrafficCar[] = [];

const TRAFFIC_COLORS = ['#4aa3ff', '#f0c44a', '#7fd36a', '#d66ad1', '#ff8a5b', '#7ad7d0'];

let query: TrackQuery | null = null;
let surface: SurfaceInfo = { surface: 'gravel', onRoad: true, offset: 0 };
let queryHint = -1;
let controls: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };

let elapsed = 0;
let penalties = 0;
let splits: number[] = [];
let nextCp = 0;
let started = false;
let countdown = 0;
let countdownLabel = 3;
let goTimer = 0;
let ghostIndex = 0;
let ghostPose: { x: number; y: number; heading: number } | null = null;
let recording: GhostFrame[] = [];

interface ReplayPose {
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  roll: number;
  steer: number;
  rpm: number;
  spd: number;
  gear: number;
}

interface ReplayState {
  t: number;
  pose: ReplayPose;
  camFrom: { x: number; y: number; z: number };
  camTo: { x: number; y: number; z: number };
  camT: number;
  nextAt: number;
  look: { x: number; y: number; z: number };
  prevPose: ReplayPose;
  /** Camera-to-car distance and Doppler factor for replay audio. */
  distance: number;
  doppler: number;
}

let replay: ReplayState | null = null;

function stopReplay(): void {
  replay = null;
  camera.replay = null;
  hud.overlay.classList.remove('replay');
  hud.hud.classList.remove('replay');
}

function replayPoseAt(t: number, trackRef: Track): ReplayPose {
  const frames = recording;
  if (!frames.length) {
    return {
      x: car.x, y: car.y, z: car.z, heading: car.heading,
      pitch: car.pitch, roll: car.roll, steer: car.steer,
      rpm: car.rpm, spd: speedOf(car), gear: car.gear,
    };
  }
  let i = 0;
  while (i < frames.length - 2 && frames[i + 1].t < t) i++;
  const a = frames[i];
  const b = frames[i + 1] ?? a;
  const span = Math.max(0.001, b.t - a.t);
  const k = Math.max(0, Math.min(1, (t - a.t) / span));
  const x = a.x + (b.x - a.x) * k;
  const y = a.y + (b.y - a.y) * k;
  return {
    x,
    y,
    z: (() => {
      if (a.z === undefined && b.z === undefined) return terrainHeightAt(trackRef.terrain, x, y);
      const za = a.z ?? b.z ?? 0;
      const zb = b.z ?? za;
      return za + (zb - za) * k;
    })(),
    heading: a.h + (b.h - a.h) * k,
    pitch: (a.pitch ?? 0) + ((b.pitch ?? a.pitch ?? 0) - (a.pitch ?? 0)) * k,
    roll: (a.roll ?? 0) + ((b.roll ?? a.roll ?? 0) - (a.roll ?? 0)) * k,
    steer: (a.steer ?? 0) + ((b.steer ?? a.steer ?? 0) - (a.steer ?? 0)) * k,
    rpm: (a.rpm ?? car.rpm) + ((b.rpm ?? a.rpm ?? car.rpm) - (a.rpm ?? car.rpm)) * k,
    spd: (a.spd ?? 0) + ((b.spd ?? a.spd ?? 0) - (a.spd ?? 0)) * k,
    gear: (b.gear ?? a.gear ?? car.gear) as number,
  };
}

function pickReplayCamera(trackRef: Track, pose: ReplayPose): { x: number; y: number; z: number } {
  const q = queryTrack(trackRef, pose.x, pose.y);
  const aheadM = 50 + Math.random() * 150;
  const idx = Math.min(trackRef.samples.length - 1, q.index + Math.round(aheadM / 3));
  const sm = trackRef.samples[idx];
  const offset = (5 + Math.random() * 25) * (Math.random() < 0.5 ? -1 : 1);
  const height = 1 + Math.random() * 4;
  return {
    x: sm.x + sm.nx * offset,
    y: sm.y + sm.ny * offset,
    z: (sm.z ?? terrainHeightAt(trackRef.terrain, sm.x, sm.y)) + height,
  };
}

function updateReplay(dt: number, trackRef: Track): void {
  if (!replay) return;
  replay.t += dt;
  if (replay.t > elapsed + 0.5) replay.t = 0;
  replay.pose = replayPoseAt(replay.t, trackRef);
  if (replay.t >= replay.nextAt) {
    replay.camFrom = { ...replay.camTo };
    replay.camTo = pickReplayCamera(trackRef, replay.pose);
    replay.camT = 0;
    replay.nextAt = replay.t + 3 + Math.random() * 3;
  }
  replay.camT = Math.min(1, replay.camT + dt / 1.8);
  const k = replay.camT * replay.camT * (3 - 2 * replay.camT);
  const pos = {
    x: replay.camFrom.x + (replay.camTo.x - replay.camFrom.x) * k,
    y: replay.camFrom.y + (replay.camTo.y - replay.camFrom.y) * k,
    z: replay.camFrom.z + (replay.camTo.z - replay.camFrom.z) * k,
  };
  const dx = pos.x - replay.pose.x;
  const dy = pos.y - replay.pose.y;
  const dist = Math.max(1, Math.hypot(dx, dy));
  const vx = (replay.pose.x - replay.prevPose.x) / Math.max(0.001, dt);
  const vy = (replay.pose.y - replay.prevPose.y) / Math.max(0.001, dt);
  // Positive when the car moves toward the camera: higher pitch (Doppler).
  const toward = (vx * dx + vy * dy) / dist;
  replay.distance = dist;
  replay.doppler = clamp(1 + toward / 343, 0.85, 1.15);
  replay.prevPose = { ...replay.pose };

  const damp = 1 - Math.exp(-4 * dt);
  replay.look.x += (replay.pose.x - replay.look.x) * damp;
  replay.look.y += (replay.pose.z + 1.1 - replay.look.y) * damp;
  replay.look.z += (replay.pose.y - replay.look.z) * damp;
  // three.js mapping: world x -> x, world height -> y, world y -> z.
  camera.replay = {
    pos: { x: pos.x, y: pos.z, z: pos.y },
    look: { x: replay.look.x, y: replay.look.y, z: replay.look.z },
  };
  camera.x = replay.pose.x;
  camera.y = replay.pose.y;
  camera.z = replay.pose.z;
}
let recordTimer = 0;
let clock = 0;
let treeBuffer: Tree[] = [];
let thudCooldown = 0;

hud.setHudVisible(false);

const params = new URLSearchParams(location.search);
const initialSeed = parseSeed(params.get('seed')) ?? randomSeed();
const initialTrackId = params.get('track');
let customMetas: CustomTrackMeta[] = [];
const bundledTrackIds = new Set<string>();

const CAR_KEY = 'longrally.car.v1';
const CAR_MODELS = new Map<string, CarModel>();
function modelForCar(id: string): CarModel | undefined { return CAR_MODELS.get(id); }
function loadSelectedCarId(): string {
  try { return localStorage.getItem(CAR_KEY) || ''; } catch { return ''; }
}
function saveSelectedCarId(id: string): void {
  try { localStorage.setItem(CAR_KEY, id); } catch { /* ignore */ }
}
function applyCarSelection(id: string): void {
  const def = setActiveCar(id);
  applyAssistConfig(hud.getAssistConfig());
  saveSelectedCarId(def.id);
  const el = document.getElementById('car-name');
  if (el) el.textContent = def.spec.name;
}
function asTorqueCurve(v: unknown): [number, number][] | null {
  if (!Array.isArray(v) || v.length < 2) return null;
  const pts: [number, number][] = [];
  for (const p of v) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const rpm = Number(p[0]);
    const tq = Number(p[1]);
    if (Number.isFinite(rpm) && Number.isFinite(tq)) pts.push([rpm, tq]);
  }
  return pts.length >= 2 ? pts.sort((a, b) => a[0] - b[0]) : null;
}

function asNumber(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeCarSpec(raw: any, fallback: CarSpec, name: string): CarSpec {
  const gears = Array.isArray(raw?.gears) ? raw.gears.map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n) && n > 0) : fallback.gears;
  const torqueCurve = asTorqueCurve(raw?.torqueCurve) ?? fallback.torqueCurve;
  const engineBraking = asTorqueCurve(raw?.engineBraking) ?? fallback.engineBraking;
  const drivetrain = raw?.drivetrain === 'fwd' || raw?.drivetrain === 'awd' || raw?.drivetrain === 'rwd'
    ? raw.drivetrain
    : fallback.drivetrain;
  return {
    name,
    drivetrain,
    mass: asNumber(raw?.mass, fallback.mass),
    wheelbase: asNumber(raw?.wheelbase, fallback.wheelbase),
    frontAxle: asNumber(raw?.frontAxle, fallback.frontAxle),
    rearAxle: asNumber(raw?.rearAxle, fallback.rearAxle),
    maxSteer: asNumber(raw?.maxSteer, fallback.maxSteer),
    gears: gears.length ? gears : fallback.gears,
    finalDrive: asNumber(raw?.finalDrive, fallback.finalDrive),
    reverseRatio: asNumber(raw?.reverseRatio, fallback.reverseRatio),
    tireRadius: asNumber(raw?.tireRadius, fallback.tireRadius),
    idleRpm: asNumber(raw?.idleRpm, fallback.idleRpm),
    redlineRpm: asNumber(raw?.redlineRpm, fallback.redlineRpm),
    torqueCurve,
    engineBraking,
    efficiency: asNumber(raw?.efficiency, fallback.efficiency),
    brakeForce: asNumber(raw?.brakeForce, fallback.brakeForce),
    cornerStiffnessFront: asNumber(raw?.cornerStiffnessFront, fallback.cornerStiffnessFront),
    cornerStiffnessRear: asNumber(raw?.cornerStiffnessRear, fallback.cornerStiffnessRear),
    handbrakeGrip: asNumber(raw?.handbrakeGrip, fallback.handbrakeGrip),
    handbrakeStiffness: asNumber(raw?.handbrakeStiffness, fallback.handbrakeStiffness),
    // Optional Vehicle Fundamentals override block, consumed by the facade.
    differential: raw?.differential && typeof raw.differential === 'object' ? raw.differential : undefined,
    vehicle: raw?.vehicle && typeof raw.vehicle === 'object' ? raw.vehicle : undefined,
  } as CarSpec & { vehicle?: unknown };
}

async function loadCarCatalog(): Promise<void> {
  if (location.protocol === 'file:') return;
  const base = new URL('./cars/', location.href);
  try {
    const mr = await fetch(new URL('manifest.json', base), { cache: 'no-store' });
    if (!mr.ok) return;
    const manifest = await mr.json();
    const entries: string[] = Array.isArray(manifest?.cars) ? manifest.cars.filter((x: unknown) => typeof x === 'string') : [];
    if (!entries.length) return;
    const defs: CarDef[] = [];
    for (const entry of entries) {
      try {
        const cr = await fetch(new URL(entry, base), { cache: 'no-store' });
        if (!cr.ok) continue;
        const raw = await cr.json();
        const id = typeof raw?.id === 'string' && raw.id ? raw.id : entry.replace(/\/car\.json$/i, '').replace(/[^a-z0-9._-]+/gi, '-');
        const fallback = getCarDef(id).spec;
        const name = typeof raw?.name === 'string' && raw.name ? raw.name : getCarDef(id).label;
        const label = typeof raw?.label === 'string' && raw.label ? raw.label : name;
        defs.push({ id, label, spec: normalizeCarSpec(raw, fallback, name) });
        // Optional 3D model (same folder as car.json)
        try {
          const modelUrl = new URL(entry.replace(/car\.json$/i, 'model.json'), base);
          const mr2 = await fetch(modelUrl, { cache: 'no-store' });
          if (mr2.ok) {
            const modelRaw = await mr2.json();
            const model = normalizeCarModel(modelRaw);
            if (model) {
              CAR_MODELS.set(id, model);
              // The vehicle model uses wheel/dimension data from model.json.
              const def = defs.find((d) => d.id === id);
              if (def) (def.spec as CarSpec & { model?: CarModel }).model = model;
            }
          }
        } catch { /* model optional */ }
      } catch (err) {
        console.warn('[LongRally] car config skipped', entry, err);
      }
    }
    if (defs.length) {
      const current = getActiveCarId();
      setCarDefs(defs);
      applyCarSelection(current);
      console.info('[LongRally] loaded cars from folder:', defs.map((d) => d.id).join(', '));
    }
  } catch (err) {
    console.warn('[LongRally] car catalog unavailable', err);
  }
}

applyCarSelection(loadSelectedCarId());

boot();

async function boot(): Promise<void> {
  hud.showLoading('Загрузка спецучастка…');
  await loadCarCatalog();
  await refreshCustomMetas();
  if (initialTrackId) {
    if (await loadCustomStage(initialTrackId, true)) return;
  }
  window.setTimeout(() => loadStage(initialSeed, true), 60);
}

async function refreshCustomMetas(): Promise<void> {
  // The game menu lists tracks from tracks/manifest.json only. Tracks saved by
  // the editor stay in IndexedDB and are reachable via ?track=<id> after
  // "Играть", but are not mixed into the folder list here.
  customMetas = [];
  const bundled = await loadBundledTracks();
  // Merge bundled tracks (from tracks/ folder next to the game) so a shared
  // folder works out of the box. Bundled ones are read-only in the menu.
  bundledRecords = new Map(bundled.map((b) => [b.record.id, b.record]));
  bundledTrackIds.clear();
  for (const b of bundled) bundledTrackIds.add(b.meta.id);
  const seen = new Set(customMetas.map((m) => m.id));
  for (const b of bundled) {
    if (seen.has(b.meta.id)) continue;
    customMetas.push(b.meta);
  }
}

interface BundledTrack { meta: CustomTrackMeta; record: CustomTrack; }

async function loadBundledTracks(): Promise<BundledTrack[]> {
  // manifest.json is optional; we also try a few common names as convenience.
  // On file:// origin (opened without a server) fetch() to local files is blocked by CORS,
  // so bundled tracks only load when the game is served via http (start.bat / dev server).
  if (location.protocol === 'file:') return [];
  const base = new URL('./tracks/', location.href);
  // start.bat regenerates manifest.json from the folder on every launch,
  // exactly like cars/manifest.json. No probing of hardcoded names.
  const names = new Set<string>();
  try {
    const r = await fetch(new URL('manifest.json', base), { cache: 'no-store' });
    if (r.ok) {
      const data = await r.json();
      const arr = Array.isArray(data) ? data : Array.isArray((data as any)?.tracks) ? (data as any).tracks : [];
      for (const item of arr) {
        if (typeof item === 'string') names.add(item);
        else if (item && typeof item === 'object' && typeof (item as any).file === 'string') names.add((item as any).file);
      }
    }
  } catch { /* no manifest - no bundled tracks */ }

  const out: BundledTrack[] = [];
  for (const name of names) {
    try {
      const r = await fetch(new URL(name, base), { cache: 'no-store' });
      if (!r.ok) continue;
      const text = await r.text();
      const parsed = parseTrackFile(text);
      const raw = buildCustomRaw({ points: parsed.points, scale: parsed.scale, halfWidth: parsed.halfWidth });
      if (!raw) continue;
      const gravel = raw.samples.filter((s) => s.surface === 'gravel').length;
      const id = parsed.id ?? ('b-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24));
      const record: CustomTrack = {
        id,
        seed: parsed.seed,
        name: parsed.name,
        length: raw.length,
        pointCount: parsed.points.length,
        gravelPct: Math.round((gravel / raw.samples.length) * 100),
        updatedAt: 0,
        points: parsed.points,
        scale: parsed.scale,
        halfWidth: parsed.halfWidth,
        geo: parsed.geo ?? null,
        image: parsed.image,
        terrainPaint: parsed.terrainPaint,
        terrainDem: parsed.terrainDem,
        props: parsed.props,
        areas: parsed.areas,
        mode: parsed.mode,
      };
      out.push({ meta: { id: record.id, seed: record.seed, name: record.name, length: record.length, pointCount: record.pointCount, gravelPct: record.gravelPct, updatedAt: 0 }, record });
    } catch (err) {
      console.warn('[LongRally] bundled track skipped', name, err);
    }
  }
  return out;
}

let bundledRecords = new Map<string, CustomTrack>();

/** Records and ghosts are keyed by the string id for hand-made stages. */
function recordKey(track: Track): string | number {
  return track.customId ?? track.seed;
}

function loadStage(seed: number, returnToMenu: boolean): void {
  const generated = generateTrack(seed);
  applyTrack(generated, returnToMenu);
  console.info(
    `[LongRally] ${generated.name} · ${(generated.length / 1000).toFixed(2)} км · ${generated.notes.length} notes · seed ${generated.seed}`,
  );
}

async function loadCustomStage(id: string, returnToMenu: boolean): Promise<boolean> {
  phase = 'loading';
  hud.showLoading('Загрузка своей трассы…');
  hud.setHudVisible(false);
  try {
    const record = bundledRecords.get(id) ?? await loadCustomTrack(id);
    if (!record) return false;
    const generated = generateCustomTrack(
      {
        points: record.points,
        scale: record.scale,
        halfWidth: record.halfWidth,
        terrainPaint: (record as any).terrainPaint ?? [],
        terrainDem: (record as any).terrainDem ?? undefined,
        props: (record as any).props ?? [],
        areas: (record as any).areas ?? [],
      },
      { name: record.name, seed: record.seed, customId: record.id },
    );
    applyTrack(generated, returnToMenu);
    console.info(
      `[LongRally] ${generated.name} (своя) · ${(generated.length / 1000).toFixed(2)} км · ${generated.notes.length} notes · id ${id}`,
    );
    return true;
  } catch (error) {
    console.warn('[LongRally] custom track failed to load', error);
    return false;
  }
}

function applyTrack(generated: Track, returnToMenu: boolean): void {
  stopReplay();
  track = generated;
  // Feed the real heightmap to the suspension model (raycast replacement).
  const d = 1.0;
  setGroundQuery((x, y) => ({
    height: terrainHeightAt(generated.terrain, x, y),
    gx: (terrainHeightAt(generated.terrain, x + d, y) - terrainHeightAt(generated.terrain, x - d, y)) / (2 * d),
    gy: (terrainHeightAt(generated.terrain, x, y + d) - terrainHeightAt(generated.terrain, x, y - d)) / (2 * d),
  }));
  best = loadBest(recordKey(generated));
  renderer.setTrack(generated);
  hud.setStage(generated);
  hud.setHudVisible(false);
  resetRun();
  phase = 'menu';
  syncUrl(generated);
  if (returnToMenu) showMenuNow();
  hud.setHudVisible(false);
}

function showMenuNow(): void {
  if (!track) return;
  stopReplay();
  phase = 'menu';
  hud.showMenu(track, best, {
    customTracks: customMetas,
    customSelectedId: track.customId ?? null,
    cars: CAR_DEFS.map((c) => ({ id: c.id, label: c.label })),
    selectedCarId: getActiveCarId(),
  });
  hud.setHudVisible(false);
}

function trafficCarAtS(t: Track, s: number): { x:number; y:number; heading:number; index:number } {
  const idx = indexAtS(t, s);
  const sm = t.samples[idx];
  return { x: sm.x, y: sm.y, heading: Math.atan2(sm.dirY, sm.dirX), index: idx };
}

function nearestS(t: Track, x: number, y: number, hintS: number): number {
  // local search around hintS
  const range = 120; // meters
  let bestS = hintS;
  let bestD = Infinity;
  const step = 2;
  for (let ds = -range; ds <= range; ds += step) {
    const ss = clamp(hintS + ds, 0, t.length);
    const sm = t.samples[indexAtS(t, ss)];
    const dx = x - sm.x; const dy = y - sm.y;
    // prefer lateral proximity to centerline sample
    const d = dx*dx + dy*dy;
    if (d < bestD) { bestD = d; bestS = ss; }
  }
  // refine
  for (let ds = -step; ds <= step; ds += step/4) {
    const ss = clamp(bestS + ds, 0, t.length);
    const sm = t.samples[indexAtS(t, ss)];
    const dx = x - sm.x; const dy = y - sm.y;
    const d = dx*dx + dy*dy;
    if (d < bestD) { bestD = d; bestS = ss; }
  }
  return bestS;
}

function makeTrafficForTrack(t: Track): TrafficCar[] {
  const defs = CAR_DEFS.length ? CAR_DEFS : [getCarDef(getActiveCarId())];
  const out: TrafficCar[] = [];
  const offsets: number[] = [];
  for (let i=1;i<=3;i++) offsets.push(-60*i); // ahead (started earlier)
  for (let i=1;i<=2;i++) offsets.push(60*i);  // behind (start later)
  offsets.forEach((off, n) => {
    const def = defs[Math.floor(Math.random() * defs.length)];
    const startS = Math.max(2, t.startS - 6);
    const spawn = trafficCarAtS(t, startS);
    const tc: TrafficCar = {
      id: `ai-${n}-${Math.random().toString(36).slice(2,7)}`,
      name: def.spec.name,
      color: TRAFFIC_COLORS[n % TRAFFIC_COLORS.length],
      car: Object.assign(createCar(spawn.x, spawn.y, spawn.heading), {
        z: terrainHeightAt(t.terrain, spawn.x, spawn.y),
      }),
      s: startS,
      finished: false,
      startOffsetSec: off,
      started: false,
    };
    // configure car spec by temporarily setting active def? simulateCar uses active spec global.
    // We'll store def id and apply per-sim.
    (tc as any).defId = def.id;
    out.push(tc);
  });
  // Pre-simulate cars that started earlier so they are already on stage.
  for (const tc of out) {
    if (tc.startOffsetSec < 0) {
      preSimTraffic(t, tc, -tc.startOffsetSec);
      tc.started = true;
    }
  }
  return out;
}

function aiControl(t: Track, tc: TrafficCar): CarInput {
  const s = tc.s;
  const sm = t.samples[indexAtS(t, s)];
  // lookahead based on speed
  const speed = Math.hypot(tc.car.vx, tc.car.vy);
  const look = clamp(18 + speed * 1.2, 18, 70);
  const target = t.samples[indexAtS(t, s + look)];
  const target2 = t.samples[indexAtS(t, s + look * 0.45)];
  // desired heading toward target point
  const dx = target.x - tc.car.x;
  const dy = target.y - tc.car.y;
  const desired = Math.atan2(dy, dx);
  const err = wrapAngle(desired - tc.car.heading);
  // also consider road direction a bit
  const roadDir = Math.atan2(sm.dirY, sm.dirX);
  const roadErr = wrapAngle(roadDir - tc.car.heading);
  const steerCmd = clamp((err * 1.4 + roadErr * 0.35) * (1.0 + speed*0.01), -1, 1);

  // curvature estimate ahead
  let curv = 0;
  for (let d=8; d<=55; d+=8) {
    const a = t.samples[indexAtS(t, s + d)];
    const b = t.samples[indexAtS(t, s + d + 8)];
    const ha = Math.atan2(a.dirY,a.dirX);
    const hb = Math.atan2(b.dirY,b.dirX);
    curv = Math.max(curv, Math.abs(wrapAngle(hb-ha)));
  }
  // approximate onRoad by offset
  const nx = -sm.dirY, ny = sm.dirX;
  const offset = (tc.car.x - sm.x) * nx + (tc.car.y - sm.y) * ny;
  const onRoad = Math.abs(offset) <= sm.halfWidth + 0.5;
  const surf = onRoad ? sm.surface : (Math.abs(offset) < sm.halfWidth + 4 ? 'grass' : 'forest');
  const grip = surfaceParams(surf).grip;
  // target speed
  let targetSpeed = (22 + grip * 18) / (1 + curv * 8.5); // m/s
  targetSpeed = clamp(targetSpeed, 8, 42);
  if (!onRoad) targetSpeed *= 0.65;
  const speedErr = targetSpeed - speed;
  let throttle = clamp(speedErr * 0.12, 0, 1);
  let brake = clamp(-speedErr * 0.10, 0, 1);
  // don't brake and throttle together much
  if (brake > 0.1) throttle = Math.min(throttle, 0.15);
  // stability
  if (Math.abs(err) > 0.55 && speed > 18) { brake = Math.max(brake, 0.25); throttle = Math.min(throttle, 0.2); }
  return { throttle, brake, steer: steerCmd, handbrake: Math.abs(err) > 0.9 && speed > 20 };
}

function stepTrafficOne(t: Track, tc: TrafficCar, dt: number): void {
  if (tc.finished || !tc.started) return;
  // set car spec for physics globals
  const defId = (tc as any).defId as string | undefined;
  if (defId) setActiveCar(defId);
  const ctrl = aiControl(t, tc);
  const sm = t.samples[indexAtS(t, tc.s)];
  const nx = -sm.dirY, ny = sm.dirX;
  const offset = (tc.car.x - sm.x) * nx + (tc.car.y - sm.y) * ny;
  const onRoad = Math.abs(offset) <= sm.halfWidth + 0.6;
  const surfKind = onRoad ? sm.surface : (Math.abs(offset) < sm.halfWidth + 4 ? 'grass' : 'forest');
  const grip = surfaceParams(surfKind);
  const gradeForward = sampleSlopeForward(t, tc.car.x, tc.car.y, tc.car.heading);
  simulateCar(tc.car, ctrl, grip, dt, { gradeForward });
  (tc as any).lastBrake = ctrl.brake;
  tc.s = nearestS(t, tc.car.x, tc.car.y, tc.s);
  // keep roughly on road by soft correction
  const sm2 = t.samples[indexAtS(t, tc.s)];
  const nx2 = -sm2.dirY, ny2 = sm2.dirX;
  const off2 = (tc.car.x - sm2.x) * nx2 + (tc.car.y - sm2.y) * ny2;
  const maxOff = sm2.halfWidth + 2.5;
  if (Math.abs(off2) > maxOff) {
    const push = (Math.abs(off2) - maxOff) * 0.15;
    const sign = off2 > 0 ? -1 : 1;
    tc.car.x += nx2 * sign * push;
    tc.car.y += ny2 * sign * push;
    tc.car.vy *= 0.98;
  }
  if (tc.s >= t.finishS) tc.finished = true;
}

function preSimTraffic(t: Track, tc: TrafficCar, seconds: number): void {
  const dt = 1/30;
  const steps = Math.min(60*60*5, Math.floor(seconds / dt)); // cap
  const wasStarted = tc.started;
  tc.started = true;
  for (let i=0;i<steps;i++) {
    stepTrafficOne(t, tc, dt);
    if (tc.finished) break;
  }
  // keep started as true for ahead cars (they are already on stage at player's GO)
  tc.started = wasStarted || true;
}

function resetTrafficForRun(): void {
  if (!track) { traffic = []; return; }
  const playerCarId = getActiveCarId();
  traffic = makeTrafficForTrack(track);
  // restore player's selected car after pre-sim may have changed active car
  setActiveCar(playerCarId);
}

function updateTraffic(dt: number): void {
  if (!track) return;
  const playerCarId = getActiveCarId();
  const playerTime = elapsed; // seconds since player start
  for (const tc of traffic) {
    if (!tc.started && !tc.finished) {
      if (playerTime >= tc.startOffsetSec) {
        // spawn at start now
        const startS = Math.max(2, track.startS - 6);
        const spawn = trafficCarAtS(track, startS);
        resetCar(tc.car, spawn.x, spawn.y, spawn.heading);
        tc.s = startS;
        tc.started = true;
      } else {
        continue;
      }
    }
    // step with small fixed-ish slices for stability
    let rem = dt;
    const step = 1/60;
    while (rem > 1e-6) {
      const d = Math.min(step, rem);
      stepTrafficOne(track, tc, d);
      rem -= d;
      if (tc.finished) break;
    }
  }
  // restore player car spec (do not overwrite saved selection)
  setActiveCar(playerCarId);
}

function trafficRenderList(): RenderTrafficCar[] {
  if (!track) return [];
  const out: RenderTrafficCar[] = [];
  for (const tc of traffic) {
    if (!tc.started || tc.finished) continue;
    const sm = track.samples[indexAtS(track, tc.s)];
    const z = tc.car.z;
    out.push({
      x: tc.car.x, y: tc.car.y, z, heading: tc.car.heading,
      steer: tc.car.steer, brake: (tc as any).lastBrake ?? 0, color: tc.color, name: tc.name,
      model: modelForCar((tc as any).defId ?? ''),
    });
  }
  return out;
}
function resetRun(): void {
  if (!track) return;
  stopReplay();
  const spawnIndex = indexAtS(track, Math.max(2, track.startS - 6));
  const sample = track.samples[spawnIndex];
  resetCar(car, sample.x, sample.y, Math.atan2(sample.dirY, sample.dirX));
  query = queryTrack(track, car.x, car.y, spawnIndex);
  queryHint = query.index;
  surface = surfaceAt(track, query);
  elapsed = 0;
  penalties = 0;
  splits = [];
  nextCp = 0;
  started = false;
  ghostIndex = 0;
  ghostPose = null;
  recording = [];
  recordTimer = 0;
  goTimer = 0;
  countdown = 0;
  controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  resetTrafficForRun();
  snapCamera(camera, car.x, car.y, car.heading, car.z);
  camera.zoom = camera.baseZoom;
  renderer.resetEffects();
  hud.resetRun();
  hud.clearSplitInfo();
}

function startCountdown(): void {
  if (!track) return;
  audio.ensure();
  resetRun();
  phase = 'countdown';
  countdown = 3.0;
  countdownLabel = 3;
  hud.setHudVisible(true);
  hud.showCountdown('3', false);
  audio.countdownTick(false);
  input.endFrame();
}

function startRunning(): void {
  phase = 'running';
  elapsed = 0;
  started = false;
  goTimer = 0.85;
  recording = [];
  recordTimer = 0.12;
  hud.showCountdown('СТАРТ!', true);
  audio.countdownTick(true);
  hud.clearSplitInfo();
}

function sampleSlopeForward(track: Track, x: number, y: number, heading: number): number {
  const d = 1.2;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  const z1 = terrainHeightAt(track.terrain, x - cos * d, y - sin * d);
  const z2 = terrainHeightAt(track.terrain, x + cos * d, y + sin * d);
  return (z2 - z1) / (d * 2);
}

/** The clock starts when the car crosses the start line, not on "go". */
function crossStartLine(): void {
  if (!track) return;
  started = true;
  elapsed = 0;
  splits = [];
  nextCp = 0;
  recording = [{ t: 0, x: round(car.x, 2), y: round(car.y, 2), h: round(car.heading, 3), z: round(car.z, 3), pitch: round(car.pitch, 4), roll: round(car.roll, 4), steer: round(car.steer, 3), rpm: round(car.rpm, 1), spd: round(speedOf(car), 2), gear: car.gear }];
  recordTimer = 0.12;
  ghostIndex = 0;
  hud.clearSplitInfo();
}

function finishRun(): void {
  if (!track) return;
  recording.push({ t: round(elapsed, 2), x: round(car.x, 2), y: round(car.y, 2), h: round(car.heading, 3), z: round(car.z, 3), pitch: round(car.pitch, 4), roll: round(car.roll, 4), steer: round(car.steer, 3), rpm: round(car.rpm, 1), spd: round(speedOf(car), 2), gear: car.gear });
  const previousBest = best;
  const newBest = !best || elapsed < best.time;
  const record: BestRecord = {
    time: round(elapsed, 2),
    splits: splits.slice(),
    ghost: recording.slice(-20000),
  };
  if (newBest) {
    saveBest(recordKey(track), record);
    best = record;
  }

  phase = 'finished';
  car.vx = 0;
  car.vy = 0;
  car.yawRate = 0;
  controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  hud.setHudVisible(true);
  hud.showResults({
    track,
    time: elapsed,
    splits,
    compare: previousBest,
    isBest: newBest,
    penalties,
  });
  audio.finish();

  // Rally-style post-stage replay of the run we just completed.
  const firstPose = replayPoseAt(0, track);
  const cam = pickReplayCamera(track, firstPose);
  replay = {
    t: 0,
    pose: firstPose,
    camFrom: { ...cam },
    camTo: { ...cam },
    camT: 1,
    nextAt: 3 + Math.random() * 2,
    look: { x: firstPose.x, y: firstPose.z + 1.1, z: firstPose.y },
    prevPose: firstPose,
    distance: 20,
    doppler: 1,
  };
  hud.overlay.classList.add('replay');
  hud.hud.classList.add('replay');
}

function pause(): void {
  if (phase !== 'running') return;
  phase = 'paused';
  hud.showPause(elapsed);
  controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
}

function resume(): void {
  if (phase !== 'paused') return;
  phase = 'running';
  hud.hideOverlay();
}

function recoverToTrack(auto: boolean): void {
  if (!track) return;
  const localQuery = queryTrack(track, car.x, car.y, queryHint);
  const sample = localQuery.sample;
  resetCar(car, sample.x, sample.y, Math.atan2(sample.dirY, sample.dirX));
  query = queryTrack(track, car.x, car.y, localQuery.index);
  queryHint = localQuery.index;
  surface = surfaceAt(track, query);
  renderer.resetEffects();
  hud.clearSplitInfo();
  if (!started) {
    // Before the start line the clock has not begun, so there is nothing to penalise.
    hud.showToast('Возврат на трассу');
    return;
  }
  elapsed += 5;
  penalties += 5;
  hud.showToast(auto ? 'Вылет с трассы — возврат: +5 с' : 'Возврат на трассу: +5 с', 'warn');
  audio.penalty();
}

function newStage(): void {
  const seed = randomSeed();
  phase = 'loading';
  hud.setHudVisible(false);
  hud.showLoading('Генерация нового спецучастка…');
  renderer.resetEffects();
  window.setTimeout(() => loadStage(seed, true), 60);
}

function update(dt: number): void {
  clock += dt;
  thudCooldown = Math.max(0, thudCooldown - dt);

  if (!track) return;

  if (phase === 'menu') {
    return;
  }

  if (phase === 'countdown') {
    countdown -= dt;
    if (countdown > 0) {
      const label = Math.max(1, Math.ceil(countdown));
      if (label !== countdownLabel) {
        countdownLabel = label;
        hud.showCountdown(String(label), false);
        audio.countdownTick(false);
      }
    } else {
      startRunning();
    }
    const gear = gearAndRpm(car).gear;
    hud.update(hudInfo(gear));
    audio.update(audioParams(true));
    return;
  }

  if (phase === 'running' || phase === 'paused') {
    if (phase === 'running') {
      controls = input.readControls();
      const grip = surfaceParams(surface.surface);
      const gradeForward = sampleSlopeForward(track, car.x, car.y, car.heading);
      simulateCar(car, controls, grip, dt, { gradeForward });
      collideTrees();
      updateTraffic(dt);

      if (goTimer > 0) {
        goTimer -= dt;
        if (goTimer <= 0) hud.hideOverlay();
      }

      query = queryTrack(track, car.x, car.y, queryHint);
      queryHint = query.index;
      surface = surfaceAt(track, query);

      if (!started && query.s >= track.startS) crossStartLine();
      if (started) elapsed += dt;

      const b = track.bbox;
      const outside =
        car.x < b.x0 + 10 || car.x > b.x1 - 10 || car.y < b.y0 + 10 || car.y > b.y1 - 10;
      if (outside || (query.distance > 120 && speedOf(car) > 2)) {
        recoverToTrack(true);
      }

      if (started) {
        checkCheckpoints();
        if (query.s >= track.finishS) {
          finishRun();
        } else {
          updateGhost();
          recordGhost(dt);
        }
      }

      const camZ = Number.isFinite(car.z) && track ? car.z : track ? terrainHeightAt(track.terrain, car.x, car.y) : 0;
      updateCamera(camera, car, speedOf(car), dt, camZ);
      audio.update(audioParams(false));
      const gear = gearAndRpm(car).gear;
      hud.update(hudInfo(gear));
    } else {
      audio.update(audioParams(true));
    }
    return;
  }

  if (phase === 'finished') {
    if (track && replay) {
      updateReplay(dt, track);
      const grip = surfaceParams(surface.surface);
      audio.update({
        speed: replay.pose.spd,
        throttle: 0.35,
        brake: 0,
        roughness: grip.roughness,
        slip: 0,
        rpm: replay.pose.rpm,
        paused: false,
        spatial: { distance: replay.distance, doppler: replay.doppler },
      });
      const heading = replay.pose.heading;
      hud.update({
        ...hudInfo(replay.pose.gear),
        time: replay.t,
        car: {
          ...car,
          x: replay.pose.x, y: replay.pose.y, z: replay.pose.z,
          vx: Math.cos(heading) * replay.pose.spd,
          vy: Math.sin(heading) * replay.pose.spd,
          heading,
          rpm: replay.pose.rpm,
          gear: replay.pose.gear,
          gLong: 0, gLat: 0,
        },
      });
    } else {
      audio.update(audioParams(true));
    }
    return;
  }
}

function checkCheckpoints(): void {
  if (!track) return;
  if (nextCp >= track.checkpoints.length) return;
  if (query && query.s >= track.checkpoints[nextCp]) {
    splits.push(round(elapsed, 2));
    const bestSplit = best?.splits[nextCp];
    hud.showSplitInfo(`КП ${nextCp + 1}`, elapsed, bestSplit !== undefined ? elapsed - bestSplit : null);
    audio.checkpoint();
    if (bestSplit !== undefined && elapsed <= bestSplit) audio.splitGain();
    else if (bestSplit !== undefined) audio.splitLoss();
    nextCp++;
  }
}

function updateGhost(): void {
  if (!best || best.ghost.length < 2) {
    ghostPose = null;
    return;
  }
  const frames = best.ghost;
  while (ghostIndex < frames.length - 2 && frames[ghostIndex + 1].t <= elapsed) ghostIndex++;
  const a = frames[ghostIndex];
  const b = frames[Math.min(ghostIndex + 1, frames.length - 1)];
  const span = b.t - a.t;
  const f = span > 0.001 ? clamp((elapsed - a.t) / span, 0, 1) : 0;
  if (elapsed > frames[frames.length - 1].t + 1.5) {
    ghostPose = null;
    return;
  }
  ghostPose = {
    x: lerp(a.x, b.x, f),
    y: lerp(a.y, b.y, f),
    heading: a.h + wrapAngle(b.h - a.h) * f,
  };
}

function recordGhost(dt: number): void {
  recordTimer -= dt;
  if (recordTimer > 0) return;
  recordTimer += 0.11;
  const last = recording[recording.length - 1];
  if (last && Math.hypot(car.x - last.x, car.y - last.y) < 0.2) return;
  recording.push({
    t: round(elapsed, 2),
    x: round(car.x, 2),
    y: round(car.y, 2),
    h: round(car.heading, 3), z: round(car.z, 3), pitch: round(car.pitch, 4), roll: round(car.roll, 4), steer: round(car.steer, 3), rpm: round(car.rpm, 1), spd: round(speedOf(car), 2), gear: car.gear,
  });
}

function collideTrees(): void {
  if (!track) return;
  treesInRect(track, car.x - 9, car.y - 9, car.x + 9, car.y + 9, treeBuffer);
  for (const tree of treeBuffer) {
    const dx = car.x - tree.x;
    const dy = car.y - tree.y;
    const hitRadius = Math.max(0.5, tree.r * 0.32) + 1.0;
    const d2 = dx * dx + dy * dy;
    if (d2 > hitRadius * hitRadius || d2 < 1e-4) continue;
    const d = Math.sqrt(d2);
    const nx = dx / d;
    const ny = dy / d;
    car.x = tree.x + nx * hitRadius;
    car.y = tree.y + ny * hitRadius;
    const vn = car.vx * nx + car.vy * ny;
    if (vn < 0) {
      car.vx -= 1.35 * vn * nx;
      car.vy -= 1.35 * vn * ny;
    }
    car.vx *= 0.58;
    car.vy *= 0.58;
    car.yawRate *= 0.72;
    if (speedOf(car) > 4 && thudCooldown <= 0) {
      thudCooldown = 0.5;
      audio.beep(90, 0.12, 0.1, 'square');
      hud.showToast('Удар!', 'warn');
    }
  }
}

function hudInfo(gear: number) {
    if (!track || !query) {
    return {
      car,
      s: 0,
      time: elapsed,
      surfaceLabel: '\u0433\u0440\u0430\u0432\u0438\u0439',
      grip: 1,
      offRoad: false,
      gear,
      cpDone: nextCp,
      cpTotal: track?.checkpoints.length ?? 0,
      notes: track?.notes ?? [],
      finishS: track?.finishS ?? 0,
      cameraZoom: camera.zoom,
      viewHeading: camera.viewHeading,
      redlineRpm: getCarDef(getActiveCarId()).spec.redlineRpm,
      altitude: 0,
    };
  }
  const params = surfaceParams(surface.surface);
  const altitude = terrainHeightAt(track.terrain, car.x, car.y);
  return {
    car,
    s: query.s,
    time: elapsed,
    surfaceLabel: params.label,
    grip: params.grip,
    offRoad: !surface.onRoad,
    gear,
    cpDone: nextCp,
    cpTotal: track.checkpoints.length,
    altitude,
    notes: track.notes,
    finishS: track.finishS,
    cameraZoom: camera.zoom,
    viewHeading: camera.viewHeading,
    redlineRpm: getCarDef(getActiveCarId()).spec.redlineRpm,
  };
}

function audioParams(paused: boolean) {
  const grip = surfaceParams(surface.surface);
  return {
    speed: speedOf(car),
    throttle: controls.throttle,
    brake: controls.brake,
    roughness: grip.roughness,
    slip: car.slide,
    rpm: car.rpm,
    paused,
  };
}

function handleKeys(): void {
  if (input.wasPressed('KeyM')) {
    const muted = audio.toggleMute();
    hud.showToast(muted ? 'Звук выключен' : 'Звук включён');
  }

  if (phase === 'menu') {
    const focused = document.activeElement as HTMLElement | null;
    const onTrackControl = Boolean(focused?.closest('.custom-tracks'));
    if (!onTrackControl && (input.wasPressed('Enter') || input.wasPressed('NumpadEnter'))) startCountdown();
    else if (input.wasPressed('KeyN')) newStage();
    return;
  }

  if (phase === 'running') {
    if (input.wasPressed('Escape')) pause();
    else if (input.wasPressed('KeyR')) startCountdown();
    else if (input.wasPressed('KeyV')) recoverToTrack(false);
    else if (input.wasPressed('KeyC')) {
      camera.mode = (camera.mode + 1) % 4;
      hud.setCameraMode(camera.mode, camera.fovs[camera.mode]);
    }
    else if (input.wasPressed('Tab')) { pause(); showMenuNow(); }
    return;
  }

  if (phase === 'paused') {
    if (input.wasPressed('Escape') || input.wasPressed('Enter')) resume();
    else if (input.wasPressed('KeyR')) startCountdown();
    else if (input.wasPressed('KeyN')) newStage();
    else if (input.wasPressed('Tab')) showMenuNow();
    return;
  }

  if (phase === 'finished') {
    if (input.wasPressed('KeyR')) startCountdown();
    else if (input.wasPressed('KeyN')) newStage();
    else if (input.wasPressed('Enter') || input.wasPressed('Escape') || input.wasPressed('Tab')) {
      if (!track) return;
      showMenuNow();
    }
  }
}

function render(): void {
  // Physics runs at 50 Hz; interpolate the pose for a smooth image at any FPS.
  const renderCar: CarState = replay
    ? {
        ...car,
        x: replay.pose.x,
        y: replay.pose.y,
        z: replay.pose.z,
        heading: replay.pose.heading,
        pitch: replay.pose.pitch,
        roll: replay.pose.roll,
        steer: replay.pose.steer,
        vx: 0,
        vy: 0,
        vz: 0,
        yawRate: 0,
      }
    : { ...car };
  if (!replay) debugVehicle(car)?.interpolateRender(renderCar);
  renderer.draw({
    car: renderCar,
    camera,
    centerIndex: query?.index ?? 0,
    surface: surface.surface,
    onRoad: surface.onRoad,
    throttle: controls.throttle,
    brake: controls.brake,
    handbrake: controls.handbrake,
    ghost: phase === 'running' || phase === 'paused' ? ghostPose : null,
    traffic: (!replay && (phase === 'running' || phase === 'paused' || phase === 'countdown' || phase === 'finished')) ? trafficRenderList() : [],
    time: clock,
    carModel: modelForCar(getActiveCarId()),
  });
}

let lastFrame = performance.now();
let accumulator = 0;

function frame(now: number): void {
  const rawDt = (now - lastFrame) / 1000;
  lastFrame = now;
  const dt = Math.min(0.05, Math.max(0, rawDt));
  accumulator += dt;

  // Fixed-ish simulation steps keep physics stable after tab switches.
  let steps = 0;
  while (accumulator >= 1 / 120 && steps < 6) {
    handleKeys();
    update(1 / 120);
    accumulator -= 1 / 120;
    steps++;
    if (steps === 1) input.endFrame();
  }
  if (steps === 0) {
    handleKeys();
    input.endFrame();
  }

  if (phase === 'running' && track && query) {
    renderer.update(dt, car, query, surface.surface, surface.onRoad);
  }
  render();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

window.addEventListener('pointerdown', (event) => {
  const target = event.target as HTMLElement | null;
  // Let UI controls handle their own clicks (car picker, track list, buttons/links).
  if (target?.closest('.custom-tracks, .car-select, button, a, input, label, select')) return;
  audio.ensure();
  if (phase === 'menu') {
    startCountdown();
  } else if (phase === 'paused') {
    resume();
  }
});

hud.overlay.addEventListener('picktrack', (event) => {
  const id = (event as CustomEvent<string>).detail;
  if (!id || track?.customId === id) return;
  void (async () => {
    if (!(await loadCustomStage(id, true))) showMenuNow();
  })();
});

hud.overlay.addEventListener('deletetrack', (event) => {
  const id = (event as CustomEvent<string>).detail;
  if (id) void removeCustomTrack(id);
});

hud.overlay.addEventListener('importtrackfile', (event) => {
  const file = (event as CustomEvent<File>).detail;
  if (file) void importTrackFile(file);
});

hud.overlay.addEventListener('newrandomtrack', () => {
  newStage();
});

hud.overlay.addEventListener('pickcar', (event) => {
  const id = (event as CustomEvent<string>).detail;
  if (!id || id === getActiveCarId()) return;
  applyCarSelection(id);
  resetRun();
  showMenuNow();
});

hud.overlay.addEventListener('restart', () => {
  startCountdown();
});
hud.overlay.addEventListener('menu', () => {
  if (track) showMenuNow();
});
hud.overlay.addEventListener('resume', () => {
  resume();
});
hud.overlay.addEventListener('newstage', () => {
  newStage();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && phase === 'running') pause();
});

function parseSeed(value: string | null): number | null {
  if (!value) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n) % 2147483647;
}

function randomSeed(): number {
  return 1 + Math.floor(Math.random() * 2_000_000_000);
}

function syncUrl(stage: Track): void {
  const url = new URL(location.href);
  if (stage.customId) {
    url.searchParams.delete('seed');
    url.searchParams.set('track', stage.customId);
  } else {
    url.searchParams.delete('track');
    url.searchParams.set('seed', String(stage.seed));
  }
  history.replaceState(null, '', url);
}

async function removeCustomTrack(id: string): Promise<void> {
  const meta = customMetas.find((entry) => entry.id === id);
  if (!meta) return;
  const isBundled = bundledTrackIds.has(id);
  const ok = window.confirm(
    isBundled
      ? `Убрать «${meta.name}» из списка (файл в папке tracks/ останется).`
      : `Удалить «${meta.name}»? Это действие нельзя отменить.`,
  );
  if (!ok) return;
  clearBest(id);
  if (isBundled) {
    bundledTrackIds.delete(id);
    bundledRecords.delete(id);
    customMetas = customMetas.filter((m) => m.id !== id);
  } else {
    try {
      await deleteCustomTrack(id);
    } catch (error) {
      console.warn('[LongRally] custom track delete failed', error);
      return;
    }
    await refreshCustomMetas();
  }
  if (track?.customId === id) {
    loadStage(randomSeed(), true);
  } else {
    showMenuNow();
  }
}

async function importTrackFile(file: File): Promise<void> {
  try {
    const text = await file.text();
    const parsed = parseTrackFile(text);
    const name = parsed.name || file.name.replace(/\.longrally-track\.json$|\.json$/i, '') || 'Импортированная трасса';
    const seed = parsed.seed;
    const raw = buildCustomRaw({ points: parsed.points, scale: parsed.scale, halfWidth: parsed.halfWidth });
    if (!raw) throw new Error('Трасса в файле не содержит линии.');
    const gravel = raw.samples.filter((s) => s.surface === 'gravel').length;
    const record: CustomTrack = {
      id: parsed.id ?? ('c' + seed.toString(36) + '-' + Date.now().toString(36).slice(-4)),
      seed,
      name,
      length: raw.length,
      pointCount: parsed.points.length,
      gravelPct: Math.round((gravel / raw.samples.length) * 100),
      updatedAt: Date.now(),
      points: parsed.points.map((p) => ({ ...p })),
      scale: parsed.scale,
      halfWidth: parsed.halfWidth,
      geo: parsed.geo ? { ...parsed.geo } : null,
      image: parsed.image,
      terrainPaint: parsed.terrainPaint,
      terrainDem: parsed.terrainDem,
      props: parsed.props,
      areas: parsed.areas,
      mode: parsed.mode,
    };
    await saveCustomTrack(record);
    await refreshCustomMetas();
    await loadCustomStage(record.id, true);
  } catch (error) {
    console.warn('[LongRally] import failed', error);
    window.alert(error instanceof Error ? error.message : 'Не удалось импортировать трассу.');
  }
}

function round(value: number, digits: number): number {
  const m = 10 ** digits;
  return Math.round(value * m) / m;
}

// Debug hook used while tuning the prototype.
Object.assign(window, {
  longRally: {
    get state() {
      return {
        phase,
        seed: track?.seed,
        customId: track?.customId ?? null,
        time: elapsed,
        speed: speedOf(car),
        vx: car.vx,
        u: car.vx * Math.cos(car.heading) + car.vy * Math.sin(car.heading),
        heading: car.heading,
        yawRate: car.yawRate,
        slip: car.slip,
        gLong: car.gLong,
        gLat: car.gLat,
        s: query?.s,
        bestTime: best?.time ?? null,
        ghostFrames: best?.ghost.length ?? 0,
        ghostVisible: ghostPose !== null,
        gravelCount: renderer.gravelCount,
        gravelDebug: renderer.gravelDebug(car),
        z: car.z,
        vz: car.vz,
        pitch: car.pitch,
        roll: car.roll,
        world: renderer.worldInfo(),
        cam: { x: camera.x, y: camera.y, z: camera.z, viewHeading: camera.viewHeading, distance: camera.distance, height: camera.height },
        assists: { ...assistToggles, ...assistParams },
        cameraMode: camera.mode,
        cameraReplay: camera.replay ? { ...camera.replay } : null,
        replay: replay
          ? { t: replay.t, rpm: replay.pose.rpm, spd: replay.pose.spd, gear: replay.pose.gear, distance: replay.distance, doppler: replay.doppler }
          : null,
      };
    },
    teleport(s: number) {
      if (!track) return;
      const idx = indexAtS(track, s);
      const sample = track.samples[idx];
      resetCar(car, sample.x, sample.y, Math.atan2(sample.dirY, sample.dirX));
      query = queryTrack(track, car.x, car.y, idx);
      queryHint = idx;
      surface = surfaceAt(track, query);
      snapCamera(camera, car.x, car.y, car.heading, car.z);
      ghostIndex = 0;
    },
    /** Advance the simulation without waiting for the next frames (debug/tests). */
    advance(seconds: number) {
      const step = 1 / 120;
      const steps = Math.max(0, Math.min(120 * 180, Math.round(seconds / step)));
      for (let i = 0; i < steps; i++) {
        handleKeys();
        update(step);
        input.endFrame();
      }
    },
    /** Average main-thread time of one full render pass, in milliseconds. */
    bench(frames = 40): number {
      const count = Math.max(1, Math.min(300, Math.round(frames)));
      render();
      const t0 = performance.now();
      for (let i = 0; i < count; i++) render();
      return (performance.now() - t0) / count;
    },
    formatTime,
    /** Enable/disable every driving aid and the yaw stabiliser (debug). */
    setAssists(enabled: boolean) {
      hud.applyAssistConfig({ enabled });
    },
  },
});


