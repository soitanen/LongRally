import { sampleDemHeights, imagePointToLatLon, type DemSourceId } from './dem';
import './editor.css';
import { clamp } from '../math';
import {
  buildCustomRaw,
  extractNotes,
  generateCustomTrack,
  terrainHeightAt,
  type CustomTrackPoint,
  type RawTrack,
  type SurfaceKind,
  type Track,
  type TerrainPatch,
} from '../track';
import {
  blobToDataUrl,
  deleteCustomTrack,
  downloadTrackFile,
  parseTrackFile,
  saveCustomTrack,
  trackFileName,
  trackToFile,
  type AreaPolygon,
  type CustomProp,
  type CustomTrack,
  type CustomTrackGeo,
  type CustomTrackMeta,
  type TerrainDemGrid,
} from '../custom';
import { Renderer } from '../render3d';
import {
  GEO_ZOOM,
  SAT_PROVIDER,
  geoToImage,
  imageToGeo,
  latToGlobalPx,
  lonToGlobalPx,
  metresPerPixel,
} from './geo';

type Tool = 'select' | 'trace' | 'calibrate' | 'height' | 'terrain' | 'house' | 'spectator' | 'car' | 'forest' | 'field';

interface TerrainPaintPoint { x:number; y:number; z:number; r:number; }
interface Snapshot {
  points: CustomTrackPoint[];
  scale: number;
  halfWidth: number;
  calibrated: boolean;
  terrainPaint: TerrainPaintPoint[];
  terrainDem: TerrainDemGrid | null;
  terrainOffsets: Record<string, number>;
  terrainPatches: TerrainPatch[];
  props: CustomProp[];
  areas: AreaPolygon[];
  mode: 'image' | 'geo' | 'empty';
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const canvas = byId<HTMLCanvasElement>('editor-canvas');
const ctx = canvas.getContext('2d');
if (!ctx) throw new Error('Canvas 2D is not available');
const canvas3d = byId<HTMLCanvasElement>('editor-3d');
const sidePanel = document.querySelector('.side') as HTMLElement;
const emptyState = byId<HTMLDivElement>('empty-state');
const nameInput = byId<HTMLInputElement>('track-name');
const widthInput = byId<HTMLInputElement>('width');
const widthLabel = byId<HTMLElement>('width-val');
const fileInput = byId<HTMLInputElement>('file');
const trackFileInput = byId<HTMLInputElement>('file-track');
const statLength = byId<HTMLElement>('stat-length');
const statNotes = byId<HTMLElement>('stat-notes');
const statPoints = byId<HTMLElement>('stat-points');
const statScale = byId<HTMLElement>('stat-scale');
const statNote = byId<HTMLElement>('stat-note');
const hint = byId<HTMLElement>('canvas-hint');
const ruler = byId<HTMLElement>('ruler');
const rulerBar = byId<HTMLElement>('ruler-bar');
const rulerLabel = byId<HTMLElement>('ruler-label');
const trackList = byId<HTMLElement>('track-list');
const toastEl = byId<HTMLElement>('toast');
const modalEl = byId<HTMLElement>('modal');
const modalTitle = byId<HTMLElement>('modal-title');
const modalText = byId<HTMLElement>('modal-text');
const modalField = byId<HTMLElement>('modal-field');
const modalInput = byId<HTMLInputElement>('modal-input');
const modalOk = byId<HTMLButtonElement>('modal-ok');
const modalCancel = byId<HTMLButtonElement>('modal-cancel');
const geoLat = byId<HTMLInputElement>('geo-lat');
const geoLon = byId<HTMLInputElement>('geo-lon');
const geoInfo = byId<HTMLElement>('geo-info');
const geoAttrib = byId<HTMLElement>('geo-attrib');
const btnGeoHide = byId<HTMLButtonElement>('btn-geo-hide');

const state = {
  points: [] as CustomTrackPoint[],
  scale: 1,
  halfWidth: 3.8,
  calibrated: false,
  id: null as string | null,
  seed: 0,
  name: 'Моя трасса',
  image: null as HTMLImageElement | null,
  imageBlob: null as Blob | null,
  imageW: 0,
  imageH: 0,
  geo: null as CustomTrackGeo | null,
  geoFocus: { x: 0, y: 0 },
  tool: 'trace' as Tool,
  surface: 'gravel' as SurfaceKind,
  selected: null as number | null,
  hoverPoint: -1,
  hoverSegment: -1,
  dirty: false,
  terrainPaint: [] as TerrainPaintPoint[],
  terrainDem: null as TerrainDemGrid | null,
  /** Author's height edits at terrain vertices, keyed by world 10 m cell. */
  terrainOffsets: {} as Record<string, number>,
  terrainPatches: [] as TerrainPatch[],
  brushRadius: 25,
  brushStrength: 2,
  props: [] as CustomProp[],
  areas: [] as AreaPolygon[],
  mode: 'image' as 'image' | 'geo' | 'empty',
};

/** Free-flying editor camera and 2D/3D switch. */
const freeCam = { x: 0, y: 8, z: 22, yaw: 0, pitch: -0.25 };
let viewMode: '2d' | '3d' = '2d';
let renderer3d: Renderer | null = null;
let model3dDirty = true;
let pendingPolygon: Array<{ x: number; y: number }> | null = null;
const flyKeys = new Set<string>();
let lookDrag: { mx: number; my: number } | null = null;
let selectedProp: number | null = null;
let propDrag = false;
let terrainDrag: { c?: number; r?: number; handle?: number; lastY: number } | null = null;
let hoverNode: { c: number; r: number } | null = null;
let hoverHandle: number | null = null;
/** Local editing grid handles, in world metres (may sit between mesh vertices). */
let gridHandles: Array<{ wx: number; wy: number; patch: number; index: number }> = [];
let gridCenter: { x: number; y: number } | null = null;
let gridHalf = 0;
let localStep = 10; // metres; the terrain mesh is 10 m, a finer patch cannot show up in it
let localAngle = 0;
let lastGridAngle = 0;
let gridPatchMode = false;
let editorTrack: Track | null = null;
let editorBaseProps: Track['props'] = [];
let propsDirty = false;
/** Signature of everything the forest is generated from (geometry, seed, areas). */
let forestSignature = '';
let forestVersion = 0;
/** forestVersion the current editorTrack.trees were generated for. */
let treesVersion = -1;

/** Terrain grid step used by buildTerrain; offsets are keyed by world cell. */
const TERRAIN_CELL = 10;
const vertexKey = (c: number, r: number): string => `${c},${r}`;

function offsetArray(): Array<[number, number, number]> {
  return Object.entries(state.terrainOffsets).map(([key, dz]) => {
    const [c, r] = key.split(',').map(Number);
    return [c * TERRAIN_CELL, r * TERRAIN_CELL, dz] as [number, number, number];
  });
}

function loadOffsets(list: Array<[number, number, number]> | undefined): void {
  state.terrainOffsets = {};
  for (const [wx, wy, dz] of list ?? []) {
    const c = Math.round(wx / TERRAIN_CELL);
    const r = Math.round(wy / TERRAIN_CELL);
    if (Math.abs(dz) > 1e-4) state.terrainOffsets[vertexKey(c, r)] = dz;
  }
}

/** Offsets are keyed by world 10 m cell, so they survive a grid origin shift. */
function setWorldVertexOffset(wx: number, wy: number, dz: number): void {
  const key = vertexKey(Math.round(wx / TERRAIN_CELL), Math.round(wy / TERRAIN_CELL));
  if (Math.abs(dz) < 1e-3) delete state.terrainOffsets[key];
  else state.terrainOffsets[key] = dz;
}

const cam = { x: 900, y: 560, zoom: 0.6 };
let preview: RawTrack | null = null;
let trackMetas: CustomTrackMeta[] = [];
let viewW = 1;
let viewH = 1;
let spaceDown = false;
let pan: { mx: number; my: number; camX: number; camY: number } | null = null;
let drag: { index: number; moved: boolean } | null = null;
let calA: { x: number; y: number } | null = null;
let calB: { x: number; y: number } | null = null;
let calCursor: { x: number; y: number } | null = null;
let undoStack: Snapshot[] = [];
let redoStack: Snapshot[] = [];
let modalOpen = false;
let modalResolve: ((result: { ok: boolean; value: number }) => void) | null = null;
let toastTimer = 0;

/* ---------- boot ---------- */

resizeCanvas();
renderer3d = new Renderer(canvas3d, { resizeToCanvas: true });
Object.assign(window, { editorDebug: { worldInfo: () => renderer3d?.worldInfo() } });
fitView();
bindUi();
syncPropEditor();
initGeoInputs();
void refreshTracks();
refreshPreview();
requestAnimationFrame(frame);

let lastFrameTime = performance.now();

function frame(): void {
  const now = performance.now();
  const dt = Math.min(0.05, Math.max(0, (now - lastFrameTime) / 1000));
  lastFrameTime = now;
  if (viewMode === '2d') {
    if (canvas.clientWidth !== viewW || canvas.clientHeight !== viewH) resizeCanvas();
    drawScene();
  } else {
    updateFly(dt);
    if (propsDirty) {
      propsDirty = false;
      syncPropsTo3D();
    }
    if (model3dDirty && preview) rebuildEditorModel();
    renderer3d?.resizeNow();
    renderer3d?.setFreeCamera(freeCam, freeCam.yaw, freeCam.pitch);
    renderer3d?.renderFree();
  }
  requestAnimationFrame(frame);
}

function updateFly(dt: number): void {
  const speed = (flyKeys.has('ShiftLeft') || flyKeys.has('ShiftRight') ? 60 : 22) * dt;
  const forward = flyKeys.has('KeyW') ? 1 : flyKeys.has('KeyS') ? -1 : 0;
  const right = flyKeys.has('KeyD') ? 1 : flyKeys.has('KeyA') ? -1 : 0;
  const up = flyKeys.has('KeyE') ? 1 : flyKeys.has('KeyC') ? -1 : 0;
  // threeZ is screen-right, so strafe uses the camera's right vector
  // (-sin(yaw), cos(yaw)), not its mirror.
  freeCam.x += (Math.cos(freeCam.yaw) * forward - Math.sin(freeCam.yaw) * right) * speed;
  freeCam.z += (Math.sin(freeCam.yaw) * forward + Math.cos(freeCam.yaw) * right) * speed;
  freeCam.y = clamp(freeCam.y + up * speed, -50, 600);
}

function rebuildEditorModel(): void {
  if (!renderer3d || state.points.length < 2) return;
  try {
    const reuseTrees = editorTrack && treesVersion === forestVersion ? editorTrack.trees : undefined;
    const track = generateCustomTrack(
      {
        points: state.points,
        scale: state.scale,
        halfWidth: state.halfWidth,
        terrainPaint: state.terrainPaint,
        terrainDem: state.terrainDem as any,
        terrainOffsets: offsetArray(),
        terrainPatches: state.terrainPatches,
        props: state.props,
        areas: state.areas,
        trees: reuseTrees,
      },
      { name: state.name, seed: state.seed || 1, customId: 'editor-preview' },
    );
    editorTrack = track;
    treesVersion = forestVersion;
    editorBaseProps = track.props.slice(0, Math.max(0, track.props.length - state.props.length));
    renderer3d.setTrack(track);
    renderer3d.setEditorGrid(editorGridSegments());
    renderer3d.setGridVisible(
      state.tool === 'terrain' || Boolean((document.getElementById('show-raw-dem') as HTMLInputElement | null)?.checked),
    );
    model3dDirty = false;
  } catch (err) {
    console.warn('[editor] 3D preview failed', err);
  }
}

/** Create a rotated fine-grid patch: real geometry, not just coarse handles. */
function createGridPatch(x: number, y: number): void {
  const terrain = editorTrack?.terrain;
  if (!terrain) {
    toast('Сначала переключитесь в 3D и постройте рельеф трассы.', true);
    return;
  }
  pushUndo();
  const scale = Math.max(0.001, state.scale);
  const angle = (localAngle * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  gridHalf = Math.min(12, Math.max(1, Math.round(12 / Math.max(2, localStep))));
  gridCenter = { x: x * scale, y: y * scale };
  lastGridAngle = localAngle;

  const points: Array<{ wx: number; wy: number }> = [];
  for (let j = -gridHalf; j <= gridHalf; j++) {
    for (let i = -gridHalf; i <= gridHalf; i++) {
      const dx = i * localStep;
      const dy = j * localStep;
      points.push({
        wx: gridCenter.x + dx * cos - dy * sin,
        wy: gridCenter.y + dx * sin + dy * cos,
      });
    }
  }
  const cell = localStep;
  const x0 = Math.floor((Math.min(...points.map((p) => p.wx)) - cell) / cell) * cell;
  const y0 = Math.floor((Math.min(...points.map((p) => p.wy)) - cell) / cell) * cell;
  const x1 = Math.max(...points.map((p) => p.wx)) + cell;
  const y1 = Math.max(...points.map((p) => p.wy)) + cell;
  const cols = Math.max(2, Math.round((x1 - x0) / cell) + 1);
  const rows = Math.max(2, Math.round((y1 - y0) / cell) + 1);
  const heights: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      heights.push(terrainHeightAt(terrain, x0 + c * cell, y0 + r * cell));
    }
  }
  const patch: TerrainPatch = { x0, y0, cell, cols, rows, heights };
  const patchIndex = state.terrainPatches.length;
  state.terrainPatches.push(patch);
  terrain.patches = state.terrainPatches;
  gridHandles = points.map((p) => ({ ...p, patch: patchIndex, index: nearestPatchVertex(patch, p.wx, p.wy) }));

  gridPatchMode = false;
  const btn = document.getElementById('btn-grid-patch');
  if (btn) btn.textContent = 'Создать локальную сетку (клик по рельефу)';
  state.dirty = true;
  model3dDirty = true;
  renderer3d?.updateTerrainPatches();
  renderer3d?.setEditorGrid(editorGridSegments());
  toast(`Мелкая сетка: ${gridHandles.length} узлов, шаг ${cell.toFixed(1)} м. Тяните крестики вверх/вниз`);
}

function nearestPatchVertex(p: TerrainPatch, wx: number, wy: number): number {
  const c = clamp(Math.round((wx - p.x0) / p.cell), 0, p.cols - 1);
  const r = clamp(Math.round((wy - p.y0) / p.cell), 0, p.rows - 1);
  return r * p.cols + c;
}

/** Rotate the inserted grid around its centre when the angle slider moves. */
function rotateGridHandles(degrees: number): void {
  if (!gridHandles.length || !gridCenter) return;
  const a = (degrees * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  gridHandles = gridHandles.map((h) => {
    const dx = h.wx - gridCenter!.x;
    const dy = h.wy - gridCenter!.y;
    const wx = gridCenter!.x + dx * cos - dy * sin;
    const wy = gridCenter!.y + dx * sin + dy * cos;
    const patch = state.terrainPatches[h.patch];
    return patch ? { wx, wy, patch: h.patch, index: nearestPatchVertex(patch, wx, wy) } : h;
  });
  renderer3d?.setEditorGrid(editorGridSegments());
}

/** Wire grid over the actual terrain vertices the editor can move. */
function editorGridSegments(): number[] {
  const t = editorTrack?.terrain;
  if (!t) return [];
  const segments: number[] = [];
  const at = (c: number, r: number): [number, number, number] | null => {
    if (c < 0 || r < 0 || c >= t.cols || r >= t.rows) return null;
    return [t.x0 + c * t.cell, t.heights[r * t.cols + c] ?? 0, t.y0 + r * t.cell];
  };
  for (let r = 0; r < t.rows; r++) {
    for (let c = 0; c < t.cols; c++) {
      const a = at(c, r);
      if (!a) continue;
      const right = at(c + 1, r);
      const down = at(c, r + 1);
      if (right) segments.push(a[0], a[1], a[2], right[0], right[1], right[2]);
      if (down) segments.push(a[0], a[1], a[2], down[0], down[1], down[2]);
    }
  }
  // Local grid: lines between neighbouring handles + a small cross at each.
  const side = gridHalf * 2 + 1;
  const hp = (i: number): [number, number, number] | null => {
    const h = gridHandles[i];
    return h ? [h.wx, terrainHeightAt(t, h.wx, h.wy) + 0.12, h.wy] : null;
  };
  for (let i = 0; i < gridHandles.length; i++) {
    const a = hp(i);
    if (!a) continue;
    if (i % side < side - 1) {
      const b = hp(i + 1);
      if (b) segments.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    const below = hp(i + side);
    if (below) segments.push(a[0], a[1], a[2], below[0], below[1], below[2]);
    segments.push(a[0] - 1.5, a[1] + 0.15, a[2], a[0] + 1.5, a[1] + 0.15, a[2]);
  }
  return segments;
}

function syncPropsTo3D(): void {
  if (!editorTrack || !renderer3d || viewMode !== '3d') return;
  const scale = Math.max(0.001, state.scale);
  const placed = state.props.map((p) => ({
    x: p.x * scale,
    y: p.y * scale,
    s: 0,
    kind: p.kind,
    size: p.size,
    seed: 0.5,
    heading: p.heading ?? 0,
    scaleX: p.scaleX,
    scaleY: p.scaleY,
    scaleZ: p.scaleZ,
  }));
  renderer3d.updateProps([...editorBaseProps, ...placed]);
}

function setView(mode: '2d' | '3d'): void {
  viewMode = mode;
  canvas.classList.toggle('hidden', mode === '3d');
  canvas3d.classList.toggle('hidden', mode !== '3d');
  byId('view-2d').classList.toggle('active', mode === '2d');
  byId('view-3d').classList.toggle('active', mode === '3d');
  if (mode === '3d') {
    if (model3dDirty && preview) rebuildEditorModel();
    const rawDem = document.getElementById('show-raw-dem') as HTMLInputElement | null;
    renderer3d?.setGridVisible(state.tool === 'terrain' || Boolean(rawDem?.checked));
    if (!lookDrag) {
      const first = state.points[0];
      if (first) {
        const scale = Math.max(0.001, state.scale);
        freeCam.x = first.x * scale;
        freeCam.z = first.y * scale;
        // Put the camera above the actual terrain, not at absolute y=0:
        // DEM stages can sit at 150+ metres elevation.
        const elevation = editorTrack
          ? terrainHeightAt(editorTrack.terrain, freeCam.x, freeCam.z)
          : Number.isFinite(first.z) ? Number(first.z) : 0;
        freeCam.y = elevation + 30;
        freeCam.yaw = 0;
        freeCam.pitch = -0.35;
      }
    }
  }
}

function resizeCanvas(): void {
  viewW = Math.max(1, canvas.clientWidth);
  viewH = Math.max(1, canvas.clientHeight);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(viewW * dpr);
  canvas.height = Math.round(viewH * dpr);
  ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function fitView(): void {
  const side = sidePanel?.getBoundingClientRect().width ?? 0;
  const pad = 52;
  const visibleW = Math.max(120, viewW - side - pad * 2);
  const visibleH = Math.max(120, viewH - pad * 2);
  if (state.points.length >= 2) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const point of state.points) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
    const spanX = Math.max(80, maxX - minX);
    const spanY = Math.max(80, maxY - minY);
    cam.zoom = clamp(Math.min(visibleW / spanX, visibleH / spanY), 0.01, 8);
    cam.x = (minX + maxX) / 2 + side / (2 * cam.zoom);
    cam.y = (minY + maxY) / 2;
    syncGeoInputsToView();
    return;
  }
  if (state.image) {
    const zoom = clamp(Math.min(visibleW / state.imageW, visibleH / state.imageH), 0.01, 4);
    cam.zoom = zoom;
    cam.x = state.imageW / 2 + side / (2 * zoom);
    cam.y = state.imageH / 2;
  } else if (state.geo) {
    cam.zoom = 0.7;
    const focus = state.points.length ? state.points[0] : state.geoFocus;
    cam.x = focus.x + side / (2 * cam.zoom);
    cam.y = focus.y;
    syncGeoInputsToView();
  } else {
    cam.zoom = 0.6;
    cam.x = viewW / (2 * cam.zoom);
    cam.y = viewH / (2 * cam.zoom);
  }
}

/* ---------- preview / stats ---------- */

/** Geometry, seed and areas as one string: the input a forest is built from. */
function forestSignatureOf(): string {
  let sig = `${state.seed}|${state.scale}|${state.halfWidth}|`;
  for (const p of state.points) sig += `${p.x},${p.y},${p.width ?? ''};`;
  sig += '|';
  for (const a of state.areas) {
    sig += `${a.kind}:${a.points.map((p) => `${p.x},${p.y}`).join(';')}|`;
  }
  return sig;
}

function refreshPreview(): void {
  preview = buildCustomRaw({
    points: state.points,
    scale: state.scale,
    halfWidth: state.halfWidth,
  });
  // Generating the forest is the most expensive part of a rebuild, and it only
  // depends on this signature. When it did not change, rebuildEditorModel
  // passes the previous trees back instead of generating them again.
  const sig = forestSignatureOf();
  if (sig !== forestSignature) {
    forestSignature = sig;
    forestVersion++;
  }
  updateStats();
  updateHint();
  updateEmptyState();
  model3dDirty = true;
}

function syncPointEditors(): void {
  const p = state.selected !== null ? state.points[state.selected] : null;
  const pz = document.getElementById('point-z') as HTMLInputElement | null;
  const pzv = document.getElementById('point-z-val');
  const pw = document.getElementById('point-w') as HTMLInputElement | null;
  const pwv = document.getElementById('point-w-val');
  const z = p && Number.isFinite(p.z) ? Number(p.z) : 0;
  const w = p && Number.isFinite(p.width) ? Number(p.width) : state.halfWidth * 2;
  if (pz) { pz.value = String(z); pz.disabled = !p; }
  if (pzv) pzv.textContent = z.toFixed(1) + ' м';
  if (pw) { pw.value = String(w); pw.disabled = !p; }
  if (pwv) pwv.textContent = Number(w).toFixed(1) + ' м';
}

async function pullDemHeights(): Promise<void> {
  if (!state.geo) {
    toast('DEM доступен для трассы со спутниковой привязкой (координаты).', true);
    return;
  }
  if (state.points.length < 1) {
    toast('Сначала нарисуйте трассу.', true);
    return;
  }
  const status = document.getElementById('dem-status');
  const sourceEl = document.getElementById('dem-source') as HTMLSelectElement | null;
  const source = (sourceEl?.value || 'terrarium14') as DemSourceId;
  if (status) status.textContent = 'DEM: загрузка...';
  try {
    const samples = state.points.map((pt) => imagePointToLatLon(state.geo!, pt.x, pt.y));
    const heights = await sampleDemHeights(samples, source, (done, total) => {
      if (status) status.textContent = `DEM: ${done}/${total}`;
    });
    pushUndo();
    let ok = 0;
    for (let i = 0; i < state.points.length; i++) {
      const h = heights[i];
      if (Number.isFinite(h as number)) { state.points[i].z = Number(h); ok++; }
    }
    // Sample the DEM over the whole terrain rectangle the game builds
    // (buildTerrain: raw.bbox + 80 m margin, 10 m base cell). The old 300 m
    // corridor was narrower than the terrain mesh; beyond it the mesh fell back
    // to procedural hills and ended in a cliff where the corridor stopped.
    const raw = buildCustomRaw({ points: state.points, scale: state.scale, halfWidth: state.halfWidth });
    if (!raw) {
      toast('Сначала нарисуйте трассу из двух и более точек.', true);
      return;
    }
    const terrainMargin = 80; // mirrors buildTerrain
    const align = 10; // buildTerrain snaps its grid origin to 10 m
    const scale = Math.max(0.001, state.scale);
    const x0m = Math.floor((raw.bbox.x0 - terrainMargin) / align) * align;
    const y0m = Math.floor((raw.bbox.y0 - terrainMargin) / align) * align;
    const x1m = Math.ceil((raw.bbox.x1 + terrainMargin) / align) * align;
    const y1m = Math.ceil((raw.bbox.y1 + terrainMargin) / align) * align;
    const cellM = 30; // ~30 m DEM cell
    const cellPx = cellM / scale;
    const x0 = x0m / scale;
    const y0 = y0m / scale;
    const cols = Math.max(2, Math.ceil((x1m - x0m) / cellM) + 1);
    const rows = Math.max(2, Math.ceil((y1m - y0m) / cellM) + 1);
    // Two-level sampling: dense cells only near the stage, plus a sparse
    // background lattice so the DEM still covers the whole terrain rectangle.
    // demHeightAt() fills the gaps from the nearest sampled cell, so there is
    // no cliff at the edge of the sampled corridor.
    const corridorM = 120;
    const bgStep = 4; // 4 * 30 m = 120 m background lattice
    const buckets = new Map<string, Array<[number, number]>>();
    for (let i = 0; i < raw.samples.length; i += 8) {
      const sm = raw.samples[i];
      const key = `${Math.floor(sm.x / corridorM)},${Math.floor(sm.y / corridorM)}`;
      const list = buckets.get(key) ?? [];
      list.push([sm.x, sm.y]);
      buckets.set(key, list);
    }
    const gridPts: Array<{lat:number;lon:number}> = [];
    const gridCells: Array<[number, number]> = [];
    for (let r=0;r<rows;r++) for (let c=0;c<cols;c++) {
      const wx = x0m + c * cellM;
      const wy = y0m + r * cellM;
      const bc = Math.floor(wx / corridorM);
      const br = Math.floor(wy / corridorM);
      let nearRoad = false;
      for (let dy = -1; dy <= 1 && !nearRoad; dy++) {
        for (let dx = -1; dx <= 1 && !nearRoad; dx++) {
          const list = buckets.get(`${bc + dx},${br + dy}`);
          if (!list) continue;
          for (const [rx, ry] of list) {
            if ((wx - rx) ** 2 + (wy - ry) ** 2 <= corridorM * corridorM) {
              nearRoad = true;
              break;
            }
          }
        }
      }
      if (!nearRoad && (c % bgStep !== 0 || r % bgStep !== 0)) continue;
      gridCells.push([c, r]);
      gridPts.push(imagePointToLatLon(state.geo!, x0 + c * cellPx, y0 + r * cellPx));
    }
    const gridHeights = await sampleDemHeights(gridPts, source, (done,total)=>{ if(status) status.textContent = `DEM рельеф: ${done}/${total}`; });
    const cells: Array<[number, number, number]> = [];
    for (let i = 0; i < gridCells.length; i++) {
      const h = gridHeights[i];
      if (Number.isFinite(h as number)) cells.push([gridCells[i][0], gridCells[i][1], Number(h)]);
    }
    state.terrainDem = { x0, y0, cell:cellPx, cols, rows, cells };
    // A spike can also land directly on a road point; snap such points to the
    // (already filtered) grid beneath them.
    const dem = state.terrainDem;
    const demMap = new Map<number, number>();
    for (const [c, r, h] of dem.cells ?? []) demMap.set(r * dem.cols + c, h);
    const pointLimit = Math.max(20, cellPx * state.scale * 0.5);
    for (const pt of state.points) {
      const c = Math.round((pt.x - dem.x0) / dem.cell);
      const r = Math.round((pt.y - dem.y0) / dem.cell);
      if (c < 0 || r < 0 || c >= dem.cols || r >= dem.rows) continue;
      const h = demMap.get(r * dem.cols + c);
      const pz = pt.z ?? 0;
      if (h !== undefined && Math.abs(pz - h) > pointLimit) pt.z = h;
    }
    state.dirty = true;
    refreshPreview();
    if (status) status.textContent = `DEM: ok (${ok}/${state.points.length})`;
    toast(`DEM загружен: ${ok}/${state.points.length} точек трассы`);
  } catch (err) {
    console.warn(err);
    if (status) status.textContent = 'DEM: ошибка';
    toast('Не удалось загрузить DEM (CORS/сеть).', true);
  }
}

function updateStats(): void {
  const length = preview?.length ?? 0;
  statLength.textContent = length >= 1000 ? `${(length / 1000).toFixed(2)} км` : `${Math.round(length)} м`;
  statNotes.textContent = String(preview ? extractNotes(preview.samples).length : 0);
  statPoints.textContent = String(state.points.length);
  statScale.textContent = state.calibrated ? `${state.scale.toFixed(2)} м/пикс` : '—';

  const warning = trackWarning();
  statNote.textContent = warning;
  statNote.className = warning ? 'notice warn' : 'notice';
  updateGeoUi();
}

function trackWarning(): string {
  if (!state.image && !state.geo && state.points.length === 0) {
    return 'Откройте спутник по координатам или загрузите снимок.';
  }
  if (state.points.length === 0) return 'Кликайте вдоль дороги, чтобы обвести трассу.';
  if (state.points.length < 2) return 'Нужна хотя бы ещё одна точка.';
  if (!state.calibrated) return 'Задайте масштаб снимка — без него длина условная.';
  if (!preview) return 'Трасса не строится: проверьте масштаб и точки.';
  if (preview.length < 200) return 'Слишком короткая трасса: нужно минимум 200 м.';
  if (preview.length > 15000) return 'Очень длинная трасса — проверьте масштаб.';
  if (selfIntersects(preview.samples)) return 'Трасса пересекает сама себя — возможны сбои навигации.';
  return '';
}

function selfIntersects(samples: RawTrack['samples']): boolean {
  const cell = 45;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < samples.length; i += 5) {
    const key = `${Math.floor(samples[i].x / cell)},${Math.floor(samples[i].y / cell)}`;
    const arr = grid.get(key);
    if (arr) arr.push(i);
    else grid.set(key, [i]);
  }
  for (let i = 0; i < samples.length; i += 5) {
    const a = samples[i];
    const cx = Math.floor(a.x / cell);
    const cy = Math.floor(a.y / cell);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        for (const j of grid.get(`${cx + ox},${cy + oy}`) ?? []) {
          if (j <= i + 80) continue;
          const b = samples[j];
          if (Math.hypot(a.x - b.x, a.y - b.y) < 20) return true;
        }
      }
    }
  }
  return false;
}

function updateHint(): void {
  hint.classList.remove('warn');
  if (state.tool === 'calibrate') {
    if (state.geo) {
      hint.textContent = 'Масштаб спутника уже известен по координатам';
      return;
    }
    hint.textContent = calA
      ? 'Кликните вторую точку с известным расстоянием'
      : 'Кликните две точки, расстояние между которыми вам известно';
    return;
  }
  if (!state.image && !state.geo) {
    hint.textContent = 'Откройте спутник по координатам или загрузите снимок';
    hint.classList.add('warn');
    return;
  }
  if (state.points.length === 0) {
    hint.textContent = 'Кликайте вдоль дороги, чтобы построить спецучасток';
    return;
  }
  if (!state.calibrated) {
    hint.textContent = 'Не забудьте задать масштаб: инструмент «Масштаб»';
    hint.classList.add('warn');
    return;
  }
  hint.textContent =
    'Клик — добавить точку · клик по линии — вставить · тяните точки · ПКМ — удалить';
}

function updateEmptyState(): void {
  emptyState.classList.toggle(
    'hidden',
    Boolean(state.image) || Boolean(state.geo) || state.points.length > 0 || state.mode === 'empty',
  );
}

/* ---------- coordinates ---------- */

function screenX(x: number): number {
  return (x - cam.x) * cam.zoom + viewW / 2;
}

function screenY(y: number): number {
  return (y - cam.y) * cam.zoom + viewH / 2;
}

function toImage(sx: number, sy: number): { x: number; y: number } {
  return { x: (sx - viewW / 2) / cam.zoom + cam.x, y: (sy - viewH / 2) / cam.zoom + cam.y };
}

function pointerPosition(event: { clientX: number; clientY: number }): { mx: number; my: number; x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const mx = event.clientX - rect.left;
  const my = event.clientY - rect.top;
  const image = toImage(mx, my);
  return { mx, my, x: image.x, y: image.y };
}

function insideImage(x: number, y: number): boolean {
  if (!state.image) return true;
  return x >= 0 && x <= state.imageW && y >= 0 && y <= state.imageH;
}

function clampToImage(x: number, y: number): { x: number; y: number } {
  if (!state.image) return { x, y };
  return { x: clamp(x, 0, state.imageW), y: clamp(y, 0, state.imageH) };
}

function hitPoint(mx: number, my: number): number {
  for (let i = state.points.length - 1; i >= 0; i--) {
    const point = state.points[i];
    if (Math.hypot(mx - screenX(point.x), my - screenY(point.y)) <= 10) return i;
  }
  return -1;
}

function hitSegment(mx: number, my: number): number {
  let best = -1;
  let bestDistance = 9;
  for (let i = 0; i < state.points.length - 1; i++) {
    const a = state.points[i];
    const b = state.points[i + 1];
    const distance = segmentDistance(
      mx,
      my,
      screenX(a.x),
      screenY(a.y),
      screenX(b.x),
      screenY(b.y),
    );
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i + 1;
    }
  }
  return best;
}

function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq > 1e-6 ? clamp(((px - ax) * dx + (py - ay) * dy) / lengthSq, 0, 1) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/* ---------- drawing ---------- */

function drawTerrainPaint(): void {
  if (!state.terrainPaint.length) return;
  const c = ctx!;
  for (const p of state.terrainPaint) {
    const x = screenX(p.x);
    const y = screenY(p.y);
    const r = Math.max(2, p.r * cam.zoom);
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = p.z >= 0 ? 'rgba(255,160,80,0.10)' : 'rgba(80,160,255,0.10)';
    c.fill();
    c.strokeStyle = p.z >= 0 ? 'rgba(255,160,80,0.35)' : 'rgba(80,160,255,0.35)';
    c.lineWidth = 1;
    c.stroke();
  }
}

function reliefColor(z:number, minZ:number, maxZ:number): string {
  const t = maxZ > minZ ? (z - minZ) / (maxZ - minZ) : 0.5;
  const r = Math.round(50 + 170 * t);
  const g = Math.round(90 + 120 * (1-Math.abs(t-0.5)*2));
  const b = Math.round(210 - 170 * t);
  return `rgba(${r},${g},${b},0.42)`;
}

const editorDemCache = new WeakMap<TerrainDemGrid, { version: number; map: Map<number, number> }>();
function editorDemHeight(dem: TerrainDemGrid, c: number, r: number): number | null {
  if (c < 0 || r < 0 || c >= dem.cols || r >= dem.rows) return null;
  if (dem.heights) {
    const h = dem.heights[r * dem.cols + c];
    return Number.isFinite(h) ? Number(h) : null;
  }
  let cached = editorDemCache.get(dem);
  if (!cached || cached.version !== (dem.version ?? 0)) {
    const map = new Map<number, number>();
    for (const [cc, rr, h] of dem.cells ?? []) map.set(rr * dem.cols + cc, h);
    cached = { version: dem.version ?? 0, map };
    editorDemCache.set(dem, cached);
  }
  const h = cached.map.get(r * dem.cols + c);
  return h === undefined ? null : h;
}
/** Bilinear DEM height at an image-pixel position (null when the grid has no data there). */
function editorDemSampleAt(dem: TerrainDemGrid, x: number, y: number): number | null {
  const fx = (x - dem.x0) / dem.cell;
  const fy = (y - dem.y0) / dem.cell;
  const c0 = Math.floor(fx);
  const r0 = Math.floor(fy);
  const tx = clamp(fx - c0, 0, 1);
  const ty = clamp(fy - r0, 0, 1);
  const h00 = editorDemHeight(dem, c0, r0);
  const h10 = editorDemHeight(dem, c0 + 1, r0);
  const h01 = editorDemHeight(dem, c0, r0 + 1);
  const h11 = editorDemHeight(dem, c0 + 1, r0 + 1);
  if (h00 === null || h10 === null || h01 === null || h11 === null) {
    return editorDemHeight(dem, Math.round(fx), Math.round(fy));
  }
  const a = h00 + (h10 - h00) * tx;
  const b = h01 + (h11 - h01) * tx;
  return a + (b - a) * ty;
}

/**
 * Height for a point added by hand: the road is built through the control
 * point heights, so on a DEM stage a new point takes the DEM under it instead
 * of 0 (which would dig the road down to sea level).
 */
function pointHeightAt(x: number, y: number): number {
  const dem = state.terrainDem;
  if (dem) {
    const h = editorDemSampleAt(dem, x, y);
    if (h !== null) return h;
  }
  return 0;
}

/** Legacy points added without a height (z = 0) on a DEM stage take the DEM height. */
function fixUnsetPointHeights(): void {
  const dem = state.terrainDem;
  if (!dem) return;
  for (const p of state.points) {
    if (Number.isFinite(p.z) && p.z !== 0) continue;
    const h = editorDemSampleAt(dem, p.x, p.y);
    if (h !== null && Math.abs(h) >= 30) p.z = h;
  }
}

function bumpDemVersion(dem: TerrainDemGrid): void {
  dem.version = (dem.version ?? 0) + 1;
}

function setEditorDemHeight(dem: TerrainDemGrid, c: number, r: number, h: number): void {
  if (c < 0 || r < 0 || c >= dem.cols || r >= dem.rows) return;
  bumpDemVersion(dem);
  if (dem.heights) {
    dem.heights[r * dem.cols + c] = h;
    return;
  }
  if (!dem.cells) dem.cells = [];
  const idx = dem.cells.findIndex((cell) => cell[0] === c && cell[1] === r);
  if (idx >= 0) dem.cells[idx][2] = h;
  else dem.cells.push([c, r, h]);
}

/** Closest local-grid handle to an editor-pixel point. */
function nearestGridHandle(x: number, y: number, radiusPx: number): number | null {
  const scale = Math.max(0.001, state.scale);
  let best = -1;
  let bestD = radiusPx;
  for (let i = 0; i < gridHandles.length; i++) {
    const d = Math.hypot(x - gridHandles[i].wx / scale, y - gridHandles[i].wy / scale);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best >= 0 ? best : null;
}

function moveTerrainNode(screenY: number, metresPerScreenPx: number): void {
  const drag = terrainDrag;
  const terrain = editorTrack?.terrain;
  if (!drag || !terrain) return;
  const dy = drag.lastY - screenY;
  drag.lastY = screenY;
  if (!dy) return;
  const delta = dy * metresPerScreenPx;
  let cMin = terrain.cols;
  let cMax = -1;
  let rMin = terrain.rows;
  let rMax = -1;
  const liftVertex = (c: number, r: number, amount: number): void => {
    if (c < 0 || r < 0 || c >= terrain.cols || r >= terrain.rows) return;
    const idx = r * terrain.cols + c;
    terrain.heights[idx] = (terrain.heights[idx] ?? 0) + amount;
    const wx = terrain.x0 + c * terrain.cell;
    const wy = terrain.y0 + r * terrain.cell;
    const key = vertexKey(Math.round(wx / TERRAIN_CELL), Math.round(wy / TERRAIN_CELL));
    setWorldVertexOffset(wx, wy, (state.terrainOffsets[key] ?? 0) + amount);
    cMin = Math.min(cMin, c); cMax = Math.max(cMax, c);
    rMin = Math.min(rMin, r); rMax = Math.max(rMax, r);
  };

  if (drag.handle !== undefined && gridHandles[drag.handle]) {
    // Fine grid: move vertices of its own refined patch, with a soft falloff
    // over the neighbouring fine vertices. This is real extra geometry.
    const h = gridHandles[drag.handle];
    const p = state.terrainPatches[h.patch];
    if (p) {
      const radius = p.cell * 1.5;
      const centreC = h.index % p.cols;
      const centreR = Math.floor(h.index / p.cols);
      for (let r = Math.max(0, centreR - 2); r <= Math.min(p.rows - 1, centreR + 2); r++) {
        for (let c = Math.max(0, centreC - 2); c <= Math.min(p.cols - 1, centreC + 2); c++) {
          const d = Math.hypot(p.x0 + c * p.cell - h.wx, p.y0 + r * p.cell - h.wy);
          if (d >= radius) continue;
          const t = 1 - d / radius;
          p.heights[r * p.cols + c] += delta * t * t * (3 - 2 * t);
        }
      }
      terrain.patches = state.terrainPatches;
      renderer3d?.updateTerrainPatches();
    }
  } else if (drag.c !== undefined && drag.r !== undefined) {
    // Plain tool: move the rendered vertex under the cursor, 1:1.
    liftVertex(drag.c, drag.r, delta);
  }
  state.dirty = true;
  if (cMin <= cMax && rMin <= rMax) {
    renderer3d?.updateTerrainRegion(cMin - 1, cMax + 1, rMin - 1, rMax + 1);
  }
  renderer3d?.setEditorGrid(editorGridSegments());
}

/** Closest terrain grid vertex to an editor-pixel point, within radiusPx. */
function nearestTerrainVertex(x: number, y: number, radiusPx: number): { c: number; r: number } | null {
  const t = editorTrack?.terrain;
  if (!t) return null;
  const scale = Math.max(0.001, state.scale);
  const c = Math.round((x * scale - t.x0) / t.cell);
  const r = Math.round((y * scale - t.y0) / t.cell);
  if (c < 0 || r < 0 || c >= t.cols || r >= t.rows) return null;
  const wx = t.x0 + c * t.cell;
  const wy = t.y0 + r * t.cell;
  if (Math.hypot(x - wx / scale, y - wy / scale) > radiusPx) return null;
  return { c, r };
}

function nearestDemNode(x: number, y: number): { c: number; r: number } | null {
  const dem = state.terrainDem;
  if (!dem) return null;
  const c = Math.round((x - dem.x0) / dem.cell);
  const r = Math.round((y - dem.y0) / dem.cell);
  return editorDemHeight(dem, c, r) === null ? null : { c, r };
}

function editorDemValues(dem: TerrainDemGrid): number[] {
  return dem.heights ? [...dem.heights] : (dem.cells ?? []).map((c) => c[2]);
}

/** DEM cell range that is inside the 2D viewport (the grid now covers the whole terrain rect). */
function demViewRange(dem: TerrainDemGrid): { c0: number; c1: number; r0: number; r1: number } {
  const left = cam.x - viewW / (2 * cam.zoom);
  const right = cam.x + viewW / (2 * cam.zoom);
  const top = cam.y - viewH / (2 * cam.zoom);
  const bottom = cam.y + viewH / (2 * cam.zoom);
  return {
    c0: Math.max(0, Math.floor((left - dem.x0) / dem.cell) - 1),
    c1: Math.min(dem.cols - 1, Math.ceil((right - dem.x0) / dem.cell) + 1),
    r0: Math.max(0, Math.floor((top - dem.y0) / dem.cell) - 1),
    r1: Math.min(dem.rows - 1, Math.ceil((bottom - dem.y0) / dem.cell) + 1),
  };
}

function drawReliefOverlay(): void {
  const show = (document.getElementById('show-relief') as HTMLInputElement | null)?.checked;
  if (!show) return;
  const dem = state.terrainDem;
  const c = ctx!;
  if (dem && editorDemValues(dem).length) {
    let minZ=Infinity,maxZ=-Infinity;
    for (const h of editorDemValues(dem)) { const v=Number(h); if(!Number.isFinite(v)) continue; minZ=Math.min(minZ,v); maxZ=Math.max(maxZ,v); }
    if (!Number.isFinite(minZ)) { minZ=0; maxZ=1; }
    if (maxZ-minZ < 1) { maxZ = minZ+1; }
    const vr = demViewRange(dem);
    c.save();
    c.translate(viewW / 2, viewH / 2);
    c.scale(cam.zoom, cam.zoom);
    c.translate(-cam.x, -cam.y);
    for (let r=vr.r0;r<vr.r1;r++){
      for (let col=vr.c0;col<vr.c1;col++){
        const z = editorDemHeight(dem, col, r);
        if (z === null) continue;
        c.fillStyle = reliefColor(z, minZ, maxZ);
        c.fillRect(dem.x0 + col*dem.cell, dem.y0 + r*dem.cell, dem.cell+0.8, dem.cell+0.8);
      }
    }
    c.strokeStyle = 'rgba(255,255,255,0.45)';
    c.lineWidth = 1 / cam.zoom;
    const step = 10;
    for (let level=Math.ceil(minZ/step)*step; level<=maxZ; level+=step){
      for (let r=vr.r0;r<vr.r1;r++){
        for (let col=vr.c0;col<vr.c1;col++){
          const z = editorDemHeight(dem, col, r);
          const zr = editorDemHeight(dem, col+1, r);
          const zd = editorDemHeight(dem, col, r+1);
          if (z === null || zr === null || zd === null) continue;
          const x=dem.x0+col*dem.cell, y=dem.y0+r*dem.cell;
          if ((z<level)!==(zr<level)) { const t=(level-z)/((zr-z)||1); c.beginPath(); c.moveTo(x+t*dem.cell,y); c.lineTo(x+t*dem.cell,y+dem.cell*0.2); c.stroke(); }
          if ((z<level)!==(zd<level)) { const t=(level-z)/((zd-z)||1); c.beginPath(); c.moveTo(x,y+t*dem.cell); c.lineTo(x+dem.cell*0.2,y+t*dem.cell); c.stroke(); }
        }
      }
    }
    c.restore();
  } else if (state.points.some(p => Number.isFinite(p.z))) {
    // Fallback: colorize by point heights when no DEM grid is available.
    let minZ=Infinity,maxZ=-Infinity;
    for (const p of state.points) { const z=Number(p.z ?? 0); if(!Number.isFinite(z)) continue; minZ=Math.min(minZ,z); maxZ=Math.max(maxZ,z); }
    if (!Number.isFinite(minZ)) { minZ=0; maxZ=1; }
    if (maxZ-minZ < 1) { maxZ=minZ+1; }
    c.save();
    for (const p of state.points) {
      const z = Number(p.z ?? 0);
      const sx = (p.x - cam.x) * cam.zoom + viewW/2;
      const sy = (p.y - cam.y) * cam.zoom + viewH/2;
      const rad = Math.max(18, 26 * cam.zoom);
      c.beginPath(); c.arc(sx, sy, rad, 0, Math.PI*2);
      c.fillStyle = reliefColor(z, minZ, maxZ);
      c.fill();
    }
    c.restore();
  }
}

function drawHeightLabels(): void {
  if (state.tool !== 'height' && state.selected === null) return;
  const c = ctx!;
  c.save();
  c.font = '11px sans-serif';
  c.fillStyle = 'rgba(255,255,255,0.95)';
  c.strokeStyle = 'rgba(0,0,0,0.75)';
  c.lineWidth = 3;
  for (let i=0;i<state.points.length;i++){
    const p = state.points[i];
    const z = Number.isFinite(p.z) ? Number(p.z) : 0;
    if (state.tool !== 'height' && state.selected !== i) continue;
    const sx = (p.x - cam.x) * cam.zoom + viewW/2;
    const sy = (p.y - cam.y) * cam.zoom + viewH/2;
    const label = `${z.toFixed(1)}m`;
    c.strokeText(label, sx + 8, sy - 16);
    c.fillText(label, sx + 8, sy - 16);
  }
  c.restore();
}

function drawAreas(): void {
  const c = ctx!;
  c.save();
  c.translate(viewW / 2, viewH / 2);
  c.scale(cam.zoom, cam.zoom);
  c.translate(-cam.x, -cam.y);
  const drawPoly = (points: Array<{x:number;y:number}>, fill: string, stroke: string) => {
    if (points.length < 2) return;
    c.beginPath();
    c.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) c.lineTo(points[i].x, points[i].y);
    c.closePath();
    c.fillStyle = fill;
    c.fill();
    c.strokeStyle = stroke;
    c.lineWidth = 2 / cam.zoom;
    c.stroke();
  };
  for (const area of state.areas) {
    drawPoly(area.points, area.kind === 'forest' ? 'rgba(40,110,45,0.28)' : 'rgba(210,190,90,0.22)', area.kind === 'forest' ? '#5fd07a' : '#e8d16b');
  }
  if (pendingPolygon && pendingPolygon.length) {
    drawPoly(pendingPolygon, 'rgba(255,255,255,0.08)', '#ffffff');
    c.fillStyle = '#fff';
    for (const p of pendingPolygon) {
      c.beginPath();
      c.arc(p.x, p.y, 5 / cam.zoom, 0, Math.PI * 2);
      c.fill();
    }
  }
  c.restore();
}

function drawProps(): void {
  const c = ctx!;
  c.save();
  c.translate(viewW / 2, viewH / 2);
  c.scale(cam.zoom, cam.zoom);
  c.translate(-cam.x, -cam.y);
  c.font = `${Math.max(10, 12 / cam.zoom)}px sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const p of state.props) {
    const sx = p.x;
    const sy = p.y;
    const r = Math.max(9 / cam.zoom, 6);
    c.beginPath();
    c.arc(sx, sy, r, 0, Math.PI * 2);
    c.fillStyle = p.kind === 'house' ? '#d9a15c' : p.kind === 'car' ? '#7bb3d8' : '#e8d8b0';
    c.fill();
    c.strokeStyle = 'rgba(0,0,0,0.6)';
    c.lineWidth = 1 / cam.zoom;
    c.stroke();
  }
  c.restore();
}

function drawRawDem(): void {
  const raw = document.getElementById('show-raw-dem') as HTMLInputElement | null;
  if (!raw?.checked && state.tool !== 'terrain') return;
  if (!state.terrainDem) return;
  const dem = state.terrainDem;
  const c = ctx!;
  const vr = demViewRange(dem);
  c.save();
  c.strokeStyle = 'rgba(255,120,60,0.35)';
  c.lineWidth = 1 / cam.zoom;
  c.beginPath();
  for (let r = vr.r0; r <= vr.r1; r++) {
    c.moveTo(dem.x0 + vr.c0 * dem.cell, dem.y0 + r * dem.cell);
    c.lineTo(dem.x0 + vr.c1 * dem.cell, dem.y0 + r * dem.cell);
  }
  for (let col = vr.c0; col <= vr.c1; col++) {
    c.moveTo(dem.x0 + col * dem.cell, dem.y0 + vr.r0 * dem.cell);
    c.lineTo(dem.x0 + col * dem.cell, dem.y0 + vr.r1 * dem.cell);
  }
  c.stroke();
  c.font = `${Math.max(8, 9 / cam.zoom)}px monospace`;
  c.fillStyle = '#ffd0a0';
  const step = state.tool === 'terrain' ? 1 : 2;
  for (let r = vr.r0; r <= vr.r1; r += step) {
    for (let col = vr.c0; col <= vr.c1; col += step) {
      const h = editorDemHeight(dem, col, r);
      if (h === null) continue;
      if (state.tool === 'terrain') {
        c.beginPath();
        c.arc(dem.x0 + col * dem.cell, dem.y0 + r * dem.cell, 2.5 / cam.zoom, 0, Math.PI * 2);
        c.fillStyle = '#ffcc66';
        c.fill();
        c.fillStyle = '#ffd0a0';
      }
      c.fillText(h.toFixed(0), dem.x0 + col * dem.cell + 3 / cam.zoom, dem.y0 + r * dem.cell - 3 / cam.zoom);
    }
  }
  // Extra refined nodes.
  for (const [x, y, h] of dem.extra ?? []) {
    c.beginPath();
    c.arc(x, y, 4 / cam.zoom, 0, Math.PI * 2);
    c.fillStyle = '#66ddff';
    c.fill();
    c.fillStyle = '#bff0ff';
    c.fillText(h.toFixed(1), x + 4 / cam.zoom, y - 4 / cam.zoom);
  }
  c.restore();

  if (hoverHandle !== null && gridHandles[hoverHandle] && state.tool === 'terrain' && editorTrack) {
    const h = gridHandles[hoverHandle];
    const height = terrainHeightAt(editorTrack.terrain, h.wx, h.wy);
    const sx = (h.wx / Math.max(0.001, state.scale) - cam.x) * cam.zoom + viewW / 2;
    const sy = (h.wy / Math.max(0.001, state.scale) - cam.y) * cam.zoom + viewH / 2;
    ctx!.font = 'bold 12px monospace';
    ctx!.fillStyle = '#10160d';
    ctx!.fillRect(sx + 8, sy - 26, 82, 20);
    ctx!.fillStyle = '#bff0ff';
    ctx!.fillText(`${height.toFixed(2)} м`, sx + 12, sy - 12);
    ctx!.beginPath();
    ctx!.arc(sx, sy, 8, 0, Math.PI * 2);
    ctx!.strokeStyle = '#ffffff';
    ctx!.lineWidth = 2;
    ctx!.stroke();
  } else if (hoverNode && state.tool === 'terrain' && editorTrack) {
    const t = editorTrack.terrain;
    const h = t.heights[hoverNode.r * t.cols + hoverNode.c];
    if (h !== undefined) {
      const sx = (t.x0 + hoverNode.c * t.cell - cam.x) * cam.zoom + viewW / 2;
      const sy = (t.y0 + hoverNode.r * t.cell - cam.y) * cam.zoom + viewH / 2;
      ctx!.font = 'bold 12px monospace';
      ctx!.fillStyle = '#10160d';
      ctx!.fillRect(sx + 8, sy - 26, 78, 20);
      ctx!.fillStyle = '#ffe08a';
      ctx!.fillText(`${h.toFixed(2)} м`, sx + 12, sy - 12);
      ctx!.beginPath();
      ctx!.arc(sx, sy, 8, 0, Math.PI * 2);
      ctx!.strokeStyle = '#ffffff';
      ctx!.lineWidth = 2;
      ctx!.stroke();
    }
  }
}

function drawScene(): void {
  const c = ctx!;
  c.clearRect(0, 0, viewW, viewH);
  c.fillStyle = '#11160d';
  c.fillRect(0, 0, viewW, viewH);

  c.save();
  c.translate(viewW / 2, viewH / 2);
  c.scale(cam.zoom, cam.zoom);
  c.translate(-cam.x, -cam.y);

  if (state.image) {
    c.imageSmoothingEnabled = true;
    c.drawImage(state.image, 0, 0, state.imageW, state.imageH);
    c.fillStyle = 'rgba(10, 15, 7, 0.16)';
    c.fillRect(0, 0, state.imageW, state.imageH);
    c.strokeStyle = 'rgba(243, 235, 217, 0.2)';
    c.lineWidth = 1.5 / cam.zoom;
    c.strokeRect(0, 0, state.imageW, state.imageH);
  } else if (state.geo) {
    drawBasemap(state.geo);
  } else {
    const step = 100;
    const left = cam.x - viewW / (2 * cam.zoom);
    const top = cam.y - viewH / (2 * cam.zoom);
    const right = cam.x + viewW / (2 * cam.zoom);
    const bottom = cam.y + viewH / (2 * cam.zoom);
    c.beginPath();
    for (let x = Math.floor(left / step) * step; x <= right; x += step) {
      c.moveTo(x, top);
      c.lineTo(x, bottom);
    }
    for (let y = Math.floor(top / step) * step; y <= bottom; y += step) {
      c.moveTo(left, y);
      c.lineTo(right, y);
    }
    c.strokeStyle = 'rgba(150, 170, 120, 0.08)';
    c.lineWidth = 1 / cam.zoom;
    c.stroke();
  }
  c.restore();

  drawReliefOverlay();
  drawRawDem();
  drawAreas();
  drawProps();
  if (preview) drawRoad(preview);
  drawSkeleton();
  if (preview) drawGates(preview);
  drawHeightLabels();
  drawCalibration();
  updateRuler();
}

/* ---------- satellite tiles ---------- */

const tileCache = new Map<string, HTMLImageElement>();
const tilePending = new Set<string>();
const tileFailed = new Set<string>();
let tileBudgetWarned = false;

function tileAt(z: number, x: number, y: number): HTMLImageElement | null {
  const key = `${z}/${x}/${y}`;
  const cached = tileCache.get(key);
  if (cached) return cached.complete && cached.naturalWidth > 0 ? cached : null;
  if (tilePending.has(key) || tileFailed.has(key)) return null;
  tilePending.add(key);
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.decoding = 'async';
  image.onload = () => {
    tilePending.delete(key);
    tileCache.set(key, image);
    if (tileCache.size > 700) {
      for (const stale of [...tileCache.keys()].slice(0, 200)) tileCache.delete(stale);
    }
  };
  image.onerror = () => {
    tilePending.delete(key);
    tileFailed.add(key);
    if (!tileBudgetWarned) {
      tileBudgetWarned = true;
      toast('Не удалось загрузить тайлы спутника — проверьте интернет', true);
    }
  };
  image.src = SAT_PROVIDER.url(z, x, y);
  return null;
}

/**
 * Draws the live tile mosaic inside the current canvas transform, so the rest
 * of the editor keeps using plain image-pixel coordinates.
 */
function drawBasemap(anchor: CustomTrackGeo): void {
  const c = ctx!;
  const tileZoom = clamp(
    Math.round(anchor.zoom + Math.log2(cam.zoom)),
    SAT_PROVIDER.minZoom,
    SAT_PROVIDER.maxZoom,
  );
  const factor = 2 ** (tileZoom - anchor.zoom);
  const originX = lonToGlobalPx(anchor.lon, anchor.zoom);
  const originY = latToGlobalPx(anchor.lat, anchor.zoom);
  const left = cam.x - viewW / (2 * cam.zoom);
  const top = cam.y - viewH / (2 * cam.zoom);
  const right = cam.x + viewW / (2 * cam.zoom);
  const bottom = cam.y + viewH / (2 * cam.zoom);

  const tiles = Math.max(1, 2 ** tileZoom);
  const tileSize = (256 * 2 ** (anchor.zoom - tileZoom));
  const tx0 = Math.floor(((originX + left) * factor) / 256);
  const tx1 = Math.floor(((originX + right) * factor) / 256);
  const ty0 = Math.floor(((originY + top) * factor) / 256);
  const ty1 = Math.floor(((originY + bottom) * factor) / 256);

  c.fillStyle = '#1d271a';
  c.fillRect(left, top, right - left, bottom - top);
  c.imageSmoothingEnabled = true;

  for (let ty = ty0; ty <= ty1; ty++) {
    if (ty < 0 || ty >= tiles) continue;
    for (let tx = tx0; tx <= tx1; tx++) {
      const wrapped = ((tx % tiles) + tiles) % tiles;
      const image = tileAt(tileZoom, wrapped, ty);
      const dx = tx * tileSize - originX;
      const dy = ty * tileSize - originY;
      if (image) {
        c.drawImage(image, dx, dy, tileSize, tileSize);
      } else {
        c.fillStyle = (tx + ty) % 2 === 0 ? '#243020' : '#1c2619';
        c.fillRect(dx, dy, tileSize, tileSize);
      }
    }
  }

  c.fillStyle = 'rgba(10, 15, 7, 0.12)';
  c.fillRect(left, top, right - left, bottom - top);
}

function drawRoad(raw: RawTrack): void {
  const c = ctx!;
  const toScreen = (s: any) => ({ x: screenX(s.x / state.scale), y: screenY(s.y / state.scale) });
  const halfPx = (s: any) => Math.max(1.5, (s.halfWidth / state.scale) * cam.zoom);

  const drawRibbon = (from: number, to: number, fill: string, stroke?: string, pad = 0) => {
    if (to - from < 1) return;
    const left: Array<{x:number;y:number}> = [];
    const right: Array<{x:number;y:number}> = [];
    for (let i = from; i <= to; i++) {
      const s = raw.samples[i];
      const p = toScreen(s);
      // normal in screen space (y is down in image coords; use sample.nx/ny in world then scale)
      const nx = s.nx;
      const ny = s.ny;
      const w = halfPx(s) + pad;
      left.push({ x: p.x + nx * w, y: p.y + ny * w });
      right.push({ x: p.x - nx * w, y: p.y - ny * w });
    }
    c.beginPath();
    c.moveTo(left[0].x, left[0].y);
    for (let i = 1; i < left.length; i++) c.lineTo(left[i].x, left[i].y);
    for (let i = right.length - 1; i >= 0; i--) c.lineTo(right[i].x, right[i].y);
    c.closePath();
    c.fillStyle = fill;
    c.fill();
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1; c.stroke(); }
  };

  // Outline pass
  for (const run of raw.surfaceRuns) {
    const from = run.from;
    const to = Math.min(raw.samples.length - 1, run.to - 1);
    drawRibbon(from, to, 'rgba(5, 8, 4, 0.72)', undefined, 2.5);
  }
  // Surface fill pass
  for (const run of raw.surfaceRuns) {
    const from = run.from;
    const to = Math.min(raw.samples.length - 1, run.to - 1);
    const fill = run.surface === 'tarmac' ? '#9a9a92' : '#d8c39b';
    drawRibbon(from, to, fill);
  }

  // Centreline
  c.beginPath();
  for (let i = 0; i < raw.samples.length; i++) {
    const p = toScreen(raw.samples[i]);
    if (i === 0) c.moveTo(p.x, p.y); else c.lineTo(p.x, p.y);
  }
  c.strokeStyle = 'rgba(30, 26, 18, 0.35)';
  c.lineWidth = Math.max(1, ((state.halfWidth * 2) / state.scale) * cam.zoom * 0.08);
  c.setLineDash([]);
  c.stroke();
}

function drawSkeleton(): void {
  const c = ctx!;
  if (state.points.length > 1) {
    c.beginPath();
    state.points.forEach((point, i) => {
      const x = screenX(point.x);
      const y = screenY(point.y);
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    });
    c.setLineDash([4, 5]);
    c.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    c.lineWidth = 1.2;
    c.stroke();
    c.setLineDash([]);
  }

  state.points.forEach((point, i) => {
    const x = screenX(point.x);
    const y = screenY(point.y);
    const selected = state.selected === i;
    const hovered = state.hoverPoint === i;
    const radius = selected ? 7.5 : hovered ? 6.5 : 5;
    c.beginPath();
    c.arc(x, y, radius, 0, Math.PI * 2);
    c.fillStyle = point.surface === 'tarmac' ? '#c7c7c0' : '#e6c894';
    c.fill();
    c.lineWidth = selected ? 3 : 2;
    c.strokeStyle = selected ? '#ff7a2f' : 'rgba(17, 22, 13, 0.92)';
    c.stroke();
  });

  if (state.points.length >= 2) {
    drawStartFinish(state.points[0], state.points[state.points.length - 1]);
  }
}

function drawStartFinish(start: CustomTrackPoint, finish: CustomTrackPoint): void {
  const c = ctx!;
  const sx = screenX(start.x);
  const sy = screenY(start.y);
  c.beginPath();
  c.arc(sx, sy, 11, 0, Math.PI * 2);
  c.strokeStyle = 'rgba(116, 220, 150, 0.75)';
  c.lineWidth = 2;
  c.stroke();
  c.font = '700 10px "Segoe UI", system-ui, sans-serif';
  c.fillStyle = '#74dc96';
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillText('СТАРТ', sx + 15, sy - 11);

  const fx = screenX(finish.x);
  const fy = screenY(finish.y);
  const cell = 5;
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      c.fillStyle = (i + j) % 2 === 0 ? '#f3ebd9' : '#1b2116';
      c.fillRect(fx - cell + i * cell, fy - cell + j * cell, cell, cell);
    }
  }
  c.strokeStyle = 'rgba(255, 255, 255, 0.7)';
  c.lineWidth = 1.5;
  c.strokeRect(fx - cell, fy - cell, cell * 2, cell * 2);
  c.fillStyle = '#f3ebd9';
  c.fillText('ФИНИШ', fx + 14, fy - 11);
}

function drawGates(raw: RawTrack): void {
  const c = ctx!;
  const step = raw.length / Math.max(1, raw.samples.length - 1);
  const points = [raw.length / 3, (raw.length * 2) / 3];
  points.forEach((s, i) => {
    const sample = raw.samples[clamp(Math.round(s / step), 0, raw.samples.length - 1)];
    const x = screenX(sample.x / state.scale);
    const y = screenY(sample.y / state.scale);
    c.beginPath();
    c.arc(x, y, 6, 0, Math.PI * 2);
    c.fillStyle = '#ff9a4a';
    c.fill();
    c.strokeStyle = 'rgba(20, 15, 8, 0.9)';
    c.lineWidth = 2;
    c.stroke();
    c.font = '600 9px "Segoe UI", system-ui, sans-serif';
    c.fillStyle = '#ffbe76';
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    c.fillText(`КП${i + 1}`, x + 9, y + 9);
  });
}

function drawCalibration(): void {
  if (!calA) return;
  const c = ctx!;
  const end = calB ?? calCursor ?? calA;
  const ax = screenX(calA.x);
  const ay = screenY(calA.y);
  const bx = screenX(end.x);
  const by = screenY(end.y);
  c.beginPath();
  c.moveTo(ax, ay);
  c.lineTo(bx, by);
  c.strokeStyle = '#74dc96';
  c.lineWidth = 2;
  c.setLineDash([7, 5]);
  c.stroke();
  c.setLineDash([]);
  for (const [x, y] of [
    [ax, ay],
    [bx, by],
  ]) {
    c.beginPath();
    c.arc(x, y, 5, 0, Math.PI * 2);
    c.fillStyle = '#74dc96';
    c.fill();
    c.strokeStyle = 'rgba(17, 22, 13, 0.9)';
    c.lineWidth = 2;
    c.stroke();
  }
  const pixels = Math.hypot(end.x - calA.x, end.y - calA.y);
  if (state.calibrated && state.scale > 0) {
    const metres = pixels * state.scale;
    c.font = '600 11px "Segoe UI", system-ui, sans-serif';
    c.fillStyle = '#74dc96';
    c.textAlign = 'center';
    c.textBaseline = 'bottom';
    c.fillText(`${Math.round(metres)} м`, (ax + bx) / 2, (ay + by) / 2 - 8);
  }
}

function updateRuler(): void {
  if (!state.calibrated) {
    ruler.style.visibility = 'hidden';
    return;
  }
  ruler.style.visibility = 'visible';
  const metresPerPixel = state.scale / cam.zoom;
  const target = 110 * metresPerPixel;
  const choices = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
  let chosen = choices[0];
  for (const value of choices) if (value <= target) chosen = value;
  rulerBar.style.width = `${Math.round(chosen / metresPerPixel)}px`;
  rulerLabel.textContent = chosen >= 1000 ? `${chosen / 1000} км` : `${chosen} м`;
}

/** Deep copy of the editor DEM: terrain dragging edits its arrays in place. */
function cloneTerrainDem(dem: TerrainDemGrid | null): TerrainDemGrid | null {
  if (!dem) return null;
  return {
    ...dem,
    heights: dem.heights ? [...dem.heights] : undefined,
    cells: dem.cells ? dem.cells.map((c) => [...c] as [number, number, number]) : undefined,
    extra: dem.extra ? dem.extra.map((e) => [...e] as [number, number, number, number?]) : undefined,
  };
}

/* ---------- history ---------- */

function snapshot(): Snapshot {
  return {
    points: state.points.map((point) => ({ ...point, z: Number.isFinite(point.z) ? Number(point.z) : 0 })),
    scale: state.scale,
    halfWidth: state.halfWidth,
    calibrated: state.calibrated,
    terrainPaint: state.terrainPaint.map((p) => ({ ...p })),
    terrainDem: cloneTerrainDem(state.terrainDem),
    terrainOffsets: { ...state.terrainOffsets },
    terrainPatches: state.terrainPatches.map((p) => ({ ...p, heights: [...p.heights] })),
    props: state.props.map((p) => ({ ...p })),
    areas: state.areas.map((a) => ({ kind: a.kind, points: a.points.map((p) => ({ ...p })) })),
    mode: state.mode,
  };
}

function pushUndo(): void {
  undoStack.push(snapshot());
  if (undoStack.length > 100) undoStack.shift();
  redoStack = [];
  state.dirty = true;
  updateHistoryButtons();
}

function applySnapshot(snap: Snapshot): void {
  state.points = snap.points.map((point) => ({ ...point, z: Number.isFinite(point.z) ? Number(point.z) : 0, width: Number.isFinite(point.width) ? Number(point.width) : undefined }));
  state.scale = snap.scale;
  state.halfWidth = snap.halfWidth;
  state.calibrated = snap.calibrated;
  state.terrainPaint = (snap.terrainPaint ?? []).map((p) => ({ ...p }));
  state.terrainDem = cloneTerrainDem(snap.terrainDem);
  state.terrainOffsets = { ...(snap.terrainOffsets ?? {}) };
  state.terrainPatches = (snap.terrainPatches ?? []).map((p) => ({ ...p, heights: [...p.heights] }));
  model3dDirty = true;
  state.props = (snap.props ?? []).map((p) => ({ ...p }));
  state.areas = (snap.areas ?? []).map((a) => ({ kind: a.kind, points: a.points.map((p) => ({ ...p })) }));
  state.mode = snap.mode ?? state.mode;
  state.selected = null;
  selectedProp = null;
  syncPropEditor();
  widthInput.value = String(state.halfWidth * 2);
  updateWidthLabel();
  refreshPreview();
  updateEmptyState();
}

function undo(): void {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  applySnapshot(undoStack.pop()!);
  state.dirty = true;
  updateHistoryButtons();
}

function redo(): void {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  applySnapshot(redoStack.pop()!);
  state.dirty = true;
  updateHistoryButtons();
}

function clearHistory(): void {
  undoStack = [];
  redoStack = [];
  updateHistoryButtons();
}

function updateHistoryButtons(): void {
  byId<HTMLButtonElement>('btn-undo').disabled = undoStack.length === 0;
  byId<HTMLButtonElement>('btn-redo').disabled = redoStack.length === 0;
}

/* ---------- tools ---------- */

function setTool(tool: Tool): void {
  if (tool === 'calibrate' && state.geo) {
    toast('Масштаб спутника считается по координатам автоматически');
    return;
  }
  state.tool = tool;
  if (tool !== 'calibrate') {
    calA = null;
    calB = null;
    calCursor = null;
  }
  const sel = document.getElementById('tool-select'); if (sel) sel.classList.toggle('active', tool === 'select');
  byId('tool-trace').classList.toggle('active', tool === 'trace');
  byId('tool-calibrate').classList.toggle('active', tool === 'calibrate');
  const tt = document.getElementById('tool-terrain'); if (tt) tt.classList.toggle('active', tool === 'terrain');
  for (const id of ['tool-house', 'tool-spectator', 'tool-car', 'tool-forest', 'tool-field']) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('active', el.id === `tool-${tool}`);
  }
  canvas.classList.toggle('calibrating', tool === 'calibrate');
  const rawDem = document.getElementById('show-raw-dem') as HTMLInputElement | null;
  renderer3d?.setEditorGrid(editorGridSegments());
  renderer3d?.setGridVisible(tool === 'terrain' || Boolean(rawDem?.checked));
  if (tool === 'terrain' && model3dDirty && preview) rebuildEditorModel();
  updateHint();
}

function setSurface(surface: SurfaceKind): void {
  state.surface = surface;
  if (state.selected !== null && state.points[state.selected]) {
    pushUndo();
    state.points[state.selected].surface = surface;
    refreshPreview();
  }
  updateSurfaceButtons();
}

function updateSurfaceButtons(): void {
  const current =
    state.selected !== null && state.points[state.selected]
      ? state.points[state.selected].surface
      : state.surface;
  document.querySelectorAll<HTMLButtonElement>('#surface-seg [data-surface]').forEach((button) => {
    button.classList.toggle('active', button.dataset.surface === current);
  });
}

function updateWidthLabel(): void {
  widthLabel.textContent = `${(state.halfWidth * 2).toFixed(1)} м`;
}

function updateCursor(): void {
  canvas.classList.toggle('hover-point', state.hoverPoint >= 0 && !drag);
  canvas.classList.toggle('dragging', Boolean(drag) && drag!.moved);
  canvas.classList.toggle('panning', Boolean(pan));
}

/* ---------- pointer / keyboard ---------- */

function updateTerrainTip(clientX: number, clientY: number, nx: number, ny: number): void {
  const tip = document.getElementById('terrain-tip');
  if (!tip) return;
  if (state.tool !== 'terrain' || !editorTrack) {
    tip.classList.add('hidden');
    renderer3d?.setHoveredNode(null);
    return;
  }
  const hit = renderer3d?.pickGround(nx, ny);
  if (!hit) { tip.classList.add('hidden'); renderer3d?.setHoveredNode(null); return; }
  const scale = Math.max(0.001, state.scale);
  const px = hit.x / scale;
  const py = hit.y / scale;
  let height: number | null = null;
  let marker: { x: number; y: number; z: number } | null = null;
  const handle = nearestGridHandle(px, py, Math.max(10, 12 / scale));
  if (handle !== null) {
    const h = gridHandles[handle];
    height = terrainHeightAt(editorTrack.terrain, h.wx, h.wy);
    marker = { x: h.wx, y: height, z: h.wy };
    hoverHandle = handle;
    hoverNode = null;
  } else {
    hoverHandle = null;
    const vertex = nearestTerrainVertex(px, py, 12 / scale);
    if (vertex) {
      const t = editorTrack.terrain;
      height = t.heights[vertex.r * t.cols + vertex.c] ?? null;
      if (height !== null) {
        marker = { x: t.x0 + vertex.c * t.cell, y: height, z: t.y0 + vertex.r * t.cell };
      }
    }
  }
  renderer3d?.setHoveredNode(marker);
  if (height === null) { tip.classList.add('hidden'); return; }
  tip.textContent = `${height.toFixed(2)} м`;
  const rect = byId('stage').getBoundingClientRect();
  tip.style.left = `${clientX - rect.left + 12}px`;
  tip.style.top = `${clientY - rect.top - 18}px`;
  tip.classList.remove('hidden');
}

function bindUi(): void {
  byId('btn-image').addEventListener('click', () => fileInput.click());
  byId('btn-image-empty').addEventListener('click', () => fileInput.click());
  byId('btn-geo').addEventListener('click', () => void showBasemap());
  byId('btn-geo-empty').addEventListener('click', () => void showBasemap());
  btnGeoHide.addEventListener('click', hideBasemap);
  byId('view-2d').addEventListener('click', () => setView('2d'));
  byId('view-3d').addEventListener('click', () => setView('3d'));
  byId('btn-mode-empty').addEventListener('click', () => void setEmptyMode());
  byId('btn-mode-empty-card').addEventListener('click', () => void setEmptyMode());
  const rawDem = document.getElementById('show-raw-dem') as HTMLInputElement | null;
  rawDem?.addEventListener('change', () => {
    renderer3d?.setGridVisible(rawDem.checked && viewMode === '3d');
    drawScene();
  });
  for (const id of ['house', 'spectator', 'car', 'forest', 'field']) {
    const el = document.getElementById(`tool-${id}`);
    if (el) el.addEventListener('click', () => setTool(id as Tool));
  }
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void importImage(file);
  });

  byId('btn-new').addEventListener('click', () => void newTrack());
  byId('btn-save').addEventListener('click', () => void saveTrack());
  byId('btn-play').addEventListener('click', () => void playTrack());
  byId('btn-export').addEventListener('click', () => void exportTrack());
  byId('btn-import').addEventListener('click', () => trackFileInput.click());
  trackFileInput.addEventListener('change', () => {
    const file = trackFileInput.files?.[0];
    trackFileInput.value = '';
    if (file) void importTrackFile(file);
  });
  byId('btn-undo').addEventListener('click', undo);
  byId('btn-redo').addEventListener('click', redo);
  byId('btn-fit').addEventListener('click', fitView);
  const stepInput = document.getElementById('local-step') as HTMLInputElement | null;
  const stepOut = document.getElementById('local-step-val');
  stepInput?.addEventListener('input', () => {
    localStep = Number(stepInput.value);
    if (stepOut) stepOut.textContent = `${localStep.toFixed(1)} м`;
  });
  const angleInput = document.getElementById('local-angle') as HTMLInputElement | null;
  const angleOut = document.getElementById('local-angle-val');
  angleInput?.addEventListener('input', () => {
    const next = Number(angleInput.value);
    const delta = next - localAngle;
    localAngle = next;
    lastGridAngle += delta;
    if (angleOut) angleOut.textContent = `${localAngle}°`;
    if (delta && gridHandles.length) rotateGridHandles(delta);
  });
  byId('btn-grid-patch').addEventListener('click', () => {
    gridPatchMode = !gridPatchMode;
    byId('btn-grid-patch').textContent = gridPatchMode
      ? 'Кликните по рельефу для сетки…'
      : 'Создать локальную сетку (клик по рельефу)';
    if (gridPatchMode) setTool('terrain');
  });
  for (const id of ['prop-len', 'prop-height', 'prop-width', 'prop-heading']) {
    document.getElementById(id)?.addEventListener('input', applyPropEdit);
  }
  byId('prop-delete').addEventListener('click', () => {
    if (selectedProp === null) return;
    pushUndo();
    state.props.splice(selectedProp, 1);
    selectedProp = null;
    state.dirty = true;
    model3dDirty = true;
    refreshPreview();
    syncPropEditor();
  });
  byId('prop-deselect').addEventListener('click', () => {
    selectedProp = null;
    syncPropEditor();
  });
  const tsel = document.getElementById('tool-select'); if (tsel) tsel.addEventListener('click', () => setTool('select'));
  byId('tool-trace').addEventListener('click', () => setTool('trace'));
  byId('tool-calibrate').addEventListener('click', () => setTool('calibrate'));
  const th = document.getElementById('tool-height'); if (th) th.addEventListener('click', () => setTool('height'));
  const tt = document.getElementById('tool-terrain'); if (tt) tt.addEventListener('click', () => setTool('terrain'));
  const pw = document.getElementById('point-w') as HTMLInputElement | null;
  const pwv = document.getElementById('point-w-val');
  if (pw) {
    pw.addEventListener('pointerdown', () => { if (state.selected !== null) pushUndo(); });
    pw.addEventListener('input', () => {
      const v = Number(pw.value);
      if (pwv) pwv.textContent = v.toFixed(1) + ' м';
      if (state.selected === null || !state.points[state.selected]) {
        toast('Сначала выберите точку трассы для ширины сегмента.', true);
        return;
      }
      state.points[state.selected].width = v;
      state.dirty = true;
      refreshPreview();
    });
  }
  const demBtn = document.getElementById('btn-dem');
  if (demBtn) demBtn.addEventListener('click', () => { void pullDemHeights(); });
  const pz = document.getElementById('point-z') as HTMLInputElement | null;
  const pzv = document.getElementById('point-z-val');
  if (pz) {
    pz.addEventListener('pointerdown', () => { if (state.selected !== null) pushUndo(); });
    pz.addEventListener('input', () => {
      const v = Number(pz.value);
      if (pzv) pzv.textContent = v.toFixed(1) + ' м';
      if (state.selected === null || !state.points[state.selected]) {
        toast('Сначала выберите точку трассы (инструмент Z↕ или клик по точке).', true);
        return;
      }
      state.points[state.selected].z = v;
      state.dirty = true;
      refreshPreview();
    });
  }
  const br = document.getElementById('brush-r') as HTMLInputElement | null;
  const brv = document.getElementById('brush-r-val');
  if (br) br.addEventListener('input', () => { state.brushRadius = Number(br.value); if (brv) brv.textContent = state.brushRadius + ' м'; });
  const bs = document.getElementById('brush-s') as HTMLInputElement | null;
  const bsv = document.getElementById('brush-s-val');
  if (bs) bs.addEventListener('input', () => { state.brushStrength = Number(bs.value); if (bsv) bsv.textContent = state.brushStrength.toFixed(1) + ' м'; });
  const showRelief = document.getElementById('show-relief') as HTMLInputElement | null;
  if (showRelief) showRelief.addEventListener('change', () => { /* redraw */ drawScene(); });
  byId('btn-refresh').addEventListener('click', () => void refreshTracks());
  updateHistoryButtons();

  nameInput.addEventListener('input', () => {
    state.name = nameInput.value;
    state.dirty = true;
  });

  widthInput.addEventListener('pointerdown', pushUndo);
  widthInput.addEventListener('input', () => {
    state.halfWidth = Number(widthInput.value) / 2;
    updateWidthLabel();
    refreshPreview();
  });
  state.halfWidth = Number(widthInput.value) / 2;
  updateWidthLabel();

  document.querySelectorAll<HTMLButtonElement>('#surface-seg [data-surface]').forEach((button) => {
    button.addEventListener('click', () => setSurface(button.dataset.surface as SurfaceKind));
  });
  updateSurfaceButtons();

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('dblclick', (event) => {
    if (state.tool === 'terrain' && state.terrainDem) {
      const pos = pointerPosition(event);
      const value = editorDemSampleAt(state.terrainDem, pos.x, pos.y) ?? state.points[0]?.z ?? 0;
      pushUndo();
      if (!state.terrainDem.extra) state.terrainDem.extra = [];
      state.terrainDem.extra.push([pos.x, pos.y, value]);
      state.dirty = true;
      model3dDirty = true;
      renderer3d?.setEditorGrid(editorGridSegments());
      refreshPreview();
      toast('Добавлен узел рельефа (голубой) — тяните его мышью');
      return;
    }
    finishPolygon();
  });
  canvas3d.addEventListener('pointerdown', (event) => {
    if (event.button === 2) {
      lookDrag = { mx: event.clientX, my: event.clientY };
      canvas3d.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button !== 0) return;
    const rect = canvas3d.getBoundingClientRect();
    const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
    // Selection works with any tool: click directly on an existing object.
    const picked = renderer3d?.pickProp(nx, ny);
    if (picked !== null && picked !== undefined) {
      // pickProp returns the index in the full scene props list; the first
      // entries are procedural props, placed ones start after them.
      const local = picked - editorBaseProps.length;
      if (local >= 0 && local < state.props.length) {
        selectedProp = local;
        propDrag = true;
        syncPropEditor();
        try { canvas3d.setPointerCapture(event.pointerId); } catch { /* synthetic events */ }
        return;
      }
    }
    if (
      state.tool !== 'house' && state.tool !== 'spectator' && state.tool !== 'car' &&
      state.tool !== 'forest' && state.tool !== 'field' &&
      state.tool !== 'terrain' && state.tool !== 'trace'
    ) return;
    const hit = renderer3d?.pickGround(nx, ny);
    if (!hit) return;
    const px = hit.x / Math.max(0.001, state.scale);
    const py = hit.y / Math.max(0.001, state.scale);

    if (state.tool === 'terrain') {
      if (gridPatchMode) { createGridPatch(px, py); return; }
      const handle = nearestGridHandle(px, py, Math.max(10, (localStep * 0.8) / Math.max(0.001, state.scale)));
      if (handle !== null) {
        pushUndo();
        terrainDrag = { handle, lastY: event.clientY };
        hoverHandle = handle;
        hoverNode = null;
        try { canvas3d.setPointerCapture(event.pointerId); } catch { /* synthetic events */ }
        return;
      }
      const vertex = nearestTerrainVertex(px, py, Math.max(8, localStep) / Math.max(0.001, state.scale));
      if (!vertex) return;
      pushUndo();
      terrainDrag = { ...vertex, lastY: event.clientY };
      hoverNode = vertex;
      try { canvas3d.setPointerCapture(event.pointerId); } catch { /* synthetic events */ }
      return;
    }
    if (state.tool === 'trace') {
      pushUndo();
      state.points.push({ x: px, y: py, surface: state.surface, z: pointHeightAt(px, py), width: state.halfWidth * 2 });
      state.selected = state.points.length - 1;
      state.dirty = true;
      model3dDirty = true;
      refreshPreview();
      updateSurfaceButtons();
      return;
    }
    if (state.tool === 'house' || state.tool === 'spectator' || state.tool === 'car') placeProp(px, py, state.tool);
    else addAreaPoint(px, py);
  });
  canvas3d.addEventListener('pointerleave', () => {
    document.getElementById('terrain-tip')?.classList.add('hidden');
    renderer3d?.setHoveredNode(null);
    hoverHandle = null;
  });
  canvas3d.addEventListener('pointermove', (event) => {
    const rect = canvas3d.getBoundingClientRect();
    const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
    updateTerrainTip(event.clientX, event.clientY, nx, ny);
    if (terrainDrag) {
      moveTerrainNode(event.clientY, state.scale * 0.5);
      return;
    }
    if (propDrag && selectedProp !== null) {
      const rect = canvas3d.getBoundingClientRect();
      const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
      const hit = renderer3d?.pickGround(nx, ny);
      if (hit) {
        const prop = state.props[selectedProp];
        prop.x = hit.x / Math.max(0.001, state.scale);
        prop.y = hit.y / Math.max(0.001, state.scale);
        state.dirty = true;
        propsDirty = true;
        syncPropEditor();
      }
      return;
    }
    if (!lookDrag) return;
    freeCam.yaw += (event.clientX - lookDrag.mx) * 0.005;
    freeCam.pitch = clamp(freeCam.pitch - (event.clientY - lookDrag.my) * 0.005, -1.4, 1.4);
    lookDrag = { mx: event.clientX, my: event.clientY };
  });
  const endPointer3d = (): void => {
    if (terrainDrag && viewMode === '3d') {
      // The drag patched terrain and road in place; one full rebuild on release
      // lets trees, props and signs settle onto the new heights.
      model3dDirty = true;
    }
    lookDrag = null;
    propDrag = false;
    terrainDrag = null;
  };
  canvas3d.addEventListener('pointerup', endPointer3d);
  canvas3d.addEventListener('pointercancel', endPointer3d);
  window.addEventListener('pointerup', endPointer3d);
  canvas3d.addEventListener('wheel', (event) => {
    event.preventDefault();
    const step = (event.shiftKey ? 24 : 8) * (event.deltaY > 0 ? -1 : 1);
    // Move along the full view direction, including pitch.
    freeCam.x += Math.cos(freeCam.pitch) * Math.cos(freeCam.yaw) * step;
    freeCam.y += Math.sin(freeCam.pitch) * step;
    freeCam.z += Math.cos(freeCam.pitch) * Math.sin(freeCam.yaw) * step;
  }, { passive: false });
  canvas3d.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas3d.addEventListener('auxclick', (event) => event.preventDefault());
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('auxclick', (event) => event.preventDefault());

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', (event) => {
    if (event.code === 'Space') spaceDown = false;
    flyKeys.delete(event.code);
  });
  window.addEventListener('blur', () => {
    spaceDown = false;
  });
  window.addEventListener('resize', resizeCanvas);

  const stage = byId<HTMLElement>('stage');
  stage.addEventListener('dragover', (event) => {
    event.preventDefault();
  });
  stage.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    event.preventDefault();
    void importImage(file);
  });
  window.addEventListener('paste', (event) => {
    const item = Array.from(event.clipboardData?.items ?? []).find((entry) =>
      entry.type.startsWith('image/'),
    );
    const file = item?.getAsFile();
    if (!file) return;
    event.preventDefault();
    void importImage(file);
  });

  modalOk.addEventListener('click', () => closeModal(true));
  modalCancel.addEventListener('click', () => closeModal(false));
  modalInput.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') closeModal(true);
    else if (event.key === 'Escape') closeModal(false);
  });
  modalEl.addEventListener('pointerdown', (event) => {
    if (event.target === modalEl) closeModal(false);
  });
}

const PROP_BASE: Record<string, [number, number, number]> = {
  house: [6, 4, 5],
  spectator: [0.6, 1.7, 0.6],
  car: [4.2, 1.5, 1.6],
};

function propDims(p: CustomProp): [number, number, number] {
  const base = PROP_BASE[p.kind] ?? [2, 2, 2];
  const s = p.size ?? 1;
  return [
    base[0] * (p.scaleX ?? 1) * s,
    base[1] * (p.scaleY ?? 1) * s,
    base[2] * (p.scaleZ ?? 1) * s,
  ];
}

function syncPropEditor(): void {
  const p = selectedProp !== null ? state.props[selectedProp] : null;
  const kind = byId('prop-kind');
  kind.textContent = p ? p.kind : '—';
  const set = (id: string, value: number, suffix = '') => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.value = String(value);
    const out = document.getElementById(`${id}-val`);
    if (out) out.textContent = value.toFixed(1) + suffix;
  };
  const dims = p ? propDims(p) : [6, 4, 5];
  set('prop-len', dims[0], ' м');
  set('prop-height', dims[1], ' м');
  set('prop-width', dims[2], ' м');
  const deg = Math.round(((p?.heading ?? 0) * 180) / Math.PI);
  const headingEl = document.getElementById('prop-heading') as HTMLInputElement | null;
  if (headingEl) headingEl.value = String(deg);
  const headingOut = document.getElementById('prop-heading-val');
  if (headingOut) headingOut.textContent = `${deg}°`;
  (document.getElementById('prop-panel') as HTMLElement | null)?.classList.toggle('inactive', !p);
  const scale = Math.max(0.001, state.scale);
  const props = state.props.map((item) => ({
    x: item.x * scale, y: item.y * scale, s: 0, kind: item.kind, size: item.size,
    seed: 0, heading: item.heading, scaleX: item.scaleX, scaleY: item.scaleY, scaleZ: item.scaleZ,
  }));
  renderer3d?.setSelectedProp(props, selectedProp);
}

function applyPropEdit(): void {
  const p = selectedProp !== null ? state.props[selectedProp] : null;
  if (!p) return;
  const val = (id: string) => Number((document.getElementById(id) as HTMLInputElement).value);
  const base = PROP_BASE[p.kind] ?? [2, 2, 2];
  p.size = 1;
  p.scaleX = val('prop-len') / base[0];
  p.scaleY = val('prop-height') / base[1];
  p.scaleZ = val('prop-width') / base[2];
  p.heading = (val('prop-heading') * Math.PI) / 180;
  state.dirty = true;
  propsDirty = true;
  syncPropEditor();
}

function placeProp(x: number, y: number, kind: 'house' | 'spectator' | 'car'): void {
  pushUndo();
  state.props.push({ x, y, kind, size: 1, heading: 0 });
  state.dirty = true;
  propsDirty = true;
  syncPropEditor();
}

function addAreaPoint(x: number, y: number): void {
  if (!pendingPolygon) pendingPolygon = [];
  pendingPolygon.push({ x, y });
  state.dirty = true;
  refreshPreview();
}

function onPointerDown(event: PointerEvent): void {
  if (modalOpen) return;
  const pos = pointerPosition(event);

  if (event.button === 2) {
    if (state.tool === 'terrain') return;
    const index = hitPoint(pos.mx, pos.my);
    if (index >= 0) deletePoint(index);
    return;
  }
  if (event.button !== 0 && event.button !== 1) return;

  if (event.button === 1 || (event.button === 0 && spaceDown)) {
    event.preventDefault();
    pan = { mx: pos.mx, my: pos.my, camX: cam.x, camY: cam.y };
    canvas.setPointerCapture(event.pointerId);
    updateCursor();
    return;
  }

  if (state.tool === 'calibrate') {
    if (!insideImage(pos.x, pos.y)) return;
    void calibrationClick(pos.x, pos.y);
    return;
  }

  if (state.tool === 'terrain') {
    if (!editorTrack) {
      toast('Сначала постройте рельеф трассы', true);
      return;
    }
    if (gridPatchMode) { createGridPatch(pos.x, pos.y); return; }
    const handle = nearestGridHandle(pos.x, pos.y, Math.max(10, (localStep * 0.8) / Math.max(0.001, state.scale)));
    if (handle !== null) {
      pushUndo();
      terrainDrag = { handle, lastY: pos.my };
      hoverHandle = handle;
      hoverNode = null;
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    const vertex = nearestTerrainVertex(pos.x, pos.y, Math.max(8, localStep / Math.max(0.001, state.scale)));
    if (!vertex) {
      toast('Рядом нет вершины рельефа', true);
      return;
    }
    pushUndo();
    terrainDrag = { ...vertex, lastY: pos.my };
    hoverNode = vertex;
    canvas.setPointerCapture(event.pointerId);
    return;
  }

  if (state.tool === 'height') {
    const index = hitPoint(pos.mx, pos.my);
    if (index >= 0) {
      state.selected = index;
      const p = state.points[index];
      const pz = document.getElementById('point-z') as HTMLInputElement | null;
      const pzv = document.getElementById('point-z-val');
      const z = Number.isFinite(p.z) ? Number(p.z) : 0;
      if (pz) pz.value = String(z);
      if (pzv) pzv.textContent = z.toFixed(1) + ' м';
      updateSurfaceButtons();
      refreshPreview();
      return;
    }
  }

  if (state.tool === 'house' || state.tool === 'spectator' || state.tool === 'car') {
    placeProp(pos.x, pos.y, state.tool);
    return;
  }

  if (state.tool === 'forest' || state.tool === 'field') {
    addAreaPoint(pos.x, pos.y);
    return;
  }

  if (state.tool === 'select') {
    const propIndex = state.props.findIndex((p) => {
      const sx = (p.x - cam.x) * cam.zoom + viewW / 2;
      const sy = (p.y - cam.y) * cam.zoom + viewH / 2;
      return Math.hypot(sx - pos.mx, sy - pos.my) < 14;
    });
    if (propIndex >= 0) {
      selectedProp = propIndex;
      syncPropEditor();
      return;
    }
  }

  const index = hitPoint(pos.mx, pos.my);
  if (index >= 0) {
    state.selected = index;
    syncPointEditors();
    drag = { index, moved: false };
    canvas.setPointerCapture(event.pointerId);
    updateSurfaceButtons();
    refreshPreview();
    updateCursor();
    return;
  }

  if (state.tool === 'select') {
    // In select mode clicking empty space only clears selection.
    state.selected = null;
    syncPointEditors();
    updateSurfaceButtons();
    refreshPreview();
    return;
  }

  if (state.tool !== 'trace') {
    return;
  }

  const insertAt = hitSegment(pos.mx, pos.my);
  if (insertAt >= 0) {
    pushUndo();
    state.points.splice(insertAt, 0, { x: pos.x, y: pos.y, surface: state.surface, z: pointHeightAt(pos.x, pos.y), width: state.halfWidth * 2 });
    state.selected = insertAt;
    syncPointEditors();
    refreshPreview();
    updateSurfaceButtons();
    return;
  }

  if (!insideImage(pos.x, pos.y)) return;
  pushUndo();
  state.points.push({ x: pos.x, y: pos.y, surface: state.surface, z: pointHeightAt(pos.x, pos.y), width: state.halfWidth * 2 });
  state.selected = state.points.length - 1;
  syncPointEditors();
  refreshPreview();
  updateSurfaceButtons();
}

function onPointerMove(event: PointerEvent): void {
  const pos = pointerPosition(event);

  if (terrainDrag) {
    moveTerrainNode(event.clientY, state.scale / Math.max(0.01, cam.zoom));
    return;
  }
  if (state.tool === 'terrain') {
    hoverHandle = nearestGridHandle(pos.x, pos.y, Math.max(10, (localStep * 0.8) / Math.max(0.001, state.scale)));
    hoverNode = hoverHandle === null
      ? nearestTerrainVertex(pos.x, pos.y, Math.max(8, localStep / Math.max(0.001, state.scale)))
      : null;
  }

  if (pan) {
    cam.x = pan.camX - (pos.mx - pan.mx) / cam.zoom;
    cam.y = pan.camY - (pos.my - pan.my) / cam.zoom;
    return;
  }

  if (drag) {
    const point = state.points[drag.index];
    if (!point) return;
    const clamped = clampToImage(pos.x, pos.y);
    if (Math.hypot(clamped.x - point.x, clamped.y - point.y) > 0.15) {
      if (!drag.moved) {
        pushUndo();
        drag.moved = true;
      }
      point.x = clamped.x;
      point.y = clamped.y;
      refreshPreview();
      updateCursor();
    }
    return;
  }

  if (state.tool === 'calibrate' && calA) {
    calCursor = { x: pos.x, y: pos.y };
  }

  state.hoverPoint = hitPoint(pos.mx, pos.my);
  state.hoverSegment = state.hoverPoint < 0 ? hitSegment(pos.mx, pos.my) : -1;
  updateCursor();
}

function onPointerUp(event: PointerEvent): void {
  if (terrainDrag) model3dDirty = true;
  terrainDrag = null;
  if (drag) {
    drag = null;
  }
  const wasPan = Boolean(pan);
  if (pan) {
    pan = null;
  }
  if (wasPan) syncGeoInputsToView();
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  updateCursor();
}

function onWheel(event: WheelEvent): void {
  event.preventDefault();
  const pos = pointerPosition(event);
  const before = { x: pos.x, y: pos.y };
  cam.zoom = clamp(cam.zoom * Math.exp(-event.deltaY * 0.0015), 0.01, 8);
  const after = toImage(pos.mx, pos.my);
  cam.x += before.x - after.x;
  cam.y += before.y - after.y;
}

function finishPolygon(): void {
  if (!pendingPolygon || pendingPolygon.length < 3 || (state.tool !== 'forest' && state.tool !== 'field')) return;
  pushUndo();
  state.areas.push({ kind: state.tool, points: pendingPolygon.map((p) => ({ ...p })) });
  pendingPolygon = null;
  state.dirty = true;
  // Areas change tree generation, so the full model must be rebuilt.
  model3dDirty = true;
  refreshPreview();
  toast(`Полигон «${state.tool === 'forest' ? 'лес' : 'поле'}» добавлен`);
}

function onKeyDown(event: KeyboardEvent): void {
  if (modalOpen) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;

  if (viewMode === '3d') {
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyC', 'ShiftLeft', 'ShiftRight'].includes(event.code)) {
      flyKeys.add(event.code);
      event.preventDefault();
      return;
    }
  }
  if (event.code === 'Enter' && pendingPolygon) {
    finishPolygon();
    return;
  }

  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.code === 'KeyZ') {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && event.code === 'KeyY') {
    event.preventDefault();
    redo();
    return;
  }
  if (event.code === 'Space') {
    event.preventDefault();
    spaceDown = true;
    return;
  }
  if (event.code === 'Delete' || event.code === 'Backspace') {
    event.preventDefault();
    if (state.selected !== null) deletePoint(state.selected);
    return;
  }
  if (event.code === 'Escape') {
    calA = null;
    calB = null;
    calCursor = null;
    state.selected = null;
    state.hoverPoint = -1;
    refreshPreview();
    updateSurfaceButtons();
    updateHint();
    return;
  }
  if (event.code === 'KeyF') {
    fitView();
    return;
  }
  if (event.code === 'Digit1') {
    setTool('select');
    return;
  }
  if (event.code === 'Digit2') {
    setTool('trace');
    return;
  }
  if (event.code === 'Digit4') {
    setTool('terrain');
  }
  if (event.code === 'Digit5') {
    setTool('calibrate');
  }
}

function deletePoint(index: number): void {
  if (index < 0 || index >= state.points.length) return;
  pushUndo();
  state.points.splice(index, 1);
  state.selected = null;
  state.hoverPoint = -1;
  refreshPreview();
  updateSurfaceButtons();
  updateHint();
}

/* ---------- calibration ---------- */

async function calibrationClick(x: number, y: number): Promise<void> {
  if (!calA) {
    calA = { x, y };
    calB = null;
    calCursor = { x, y };
    updateHint();
    return;
  }
  calB = { x, y };
  const pixels = Math.hypot(calB.x - calA.x, calB.y - calA.y);
  if (pixels < 2) {
    calA = null;
    calB = null;
    toast('Точки слишком близко — попробуйте ещё раз', true);
    return;
  }
  const metres = await askNumber(
    'Масштаб снимка',
    `Между точками ${Math.round(pixels)} пикселей. Укажите реальное расстояние.`,
    Math.round(pixels),
  );
  if (metres === null || !(metres > 0)) {
    calA = null;
    calB = null;
    calCursor = null;
    updateHint();
    return;
  }
  pushUndo();
  state.scale = metres / pixels;
  state.calibrated = true;
  calA = null;
  calB = null;
  calCursor = null;
  setTool('trace');
  refreshPreview();
  toast(`Масштаб: 1 пиксель = ${state.scale.toFixed(2)} м`);
}

/* ---------- image ---------- */

async function importImage(file: Blob): Promise<void> {
  if (!(await confirmDiscard())) return;
  try {
    const source = await imageFromBlob(file);
    const maxSide = 4096;
    const ratio = Math.min(1, maxSide / Math.max(source.naturalWidth, source.naturalHeight));
    const width = Math.max(1, Math.round(source.naturalWidth * ratio));
    const height = Math.max(1, Math.round(source.naturalHeight * ratio));
    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) throw new Error('canvas');
    offCtx.drawImage(source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => offscreen.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) throw new Error('encode');

    state.imageBlob = blob;
    state.image = await imageFromBlob(blob);
    state.imageW = width;
    state.imageH = height;
    state.geo = null;
    state.geoFocus = { x: 0, y: 0 };
    state.points = [];
    state.selected = null;
    state.scale = 1;
    state.calibrated = false;
    state.dirty = true;
    clearHistory();
    fitView();
    refreshPreview();
    setTool('trace');
    toast('Снимок загружен. Теперь задайте масштаб.');
  } catch {
    toast('Не удалось загрузить изображение', true);
  }
}

function imageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('image'));
    };
    image.src = url;
  });
}

/* ---------- satellite basemap ---------- */

const GEO_STORAGE_KEY = 'longrally.editor.geo';

function initGeoInputs(): void {
  let lat = 55.7558;
  let lon = 37.6173;
  try {
    const raw = localStorage.getItem(GEO_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { lat?: number; lon?: number };
      if (Number.isFinite(parsed.lat) && Number.isFinite(parsed.lon)) {
        lat = parsed.lat!;
        lon = parsed.lon!;
      }
    }
  } catch {
    // localStorage may be blocked; the defaults are fine.
  }
  geoLat.value = lat.toFixed(5);
  geoLon.value = lon.toFixed(5);
  updateGeoUi();
}

function rememberGeo(lat: number, lon: number): void {
  geoLat.value = lat.toFixed(5);
  geoLon.value = lon.toFixed(5);
  try {
    localStorage.setItem(GEO_STORAGE_KEY, JSON.stringify({ lat, lon }));
  } catch {
    // Ignore quota/private-mode failures.
  }
}

async function showBasemap(): Promise<void> {
  const lat = Number(geoLat.value);
  const lon = Number(geoLon.value);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 85 ||
    Math.abs(lon) > 180
  ) {
    toast('Введите широту от −85 до 85 и долготу от −180 до 180', true);
    return;
  }
  rememberGeo(lat, lon);

  if (state.geo) {
    const target = geoToImage(state.geo, lat, lon);
    state.geoFocus = target;
    const side = sidePanel?.getBoundingClientRect().width ?? 0;
    cam.x = target.x + side / (2 * cam.zoom);
    cam.y = target.y;
    updateGeoUi();
    toast(`Спутник: ${lat.toFixed(4)}, ${lon.toFixed(4)}`);
    return;
  }

  if (state.image || state.points.length > 0) {
    const ok = await askConfirm(
      'Перейти на спутник',
      'Текущий снимок/точки будут заменены спутниковой картой с новым масштабом. Продолжить?',
    );
    if (!ok) return;
  }

  state.image = null;
  state.imageBlob = null;
  state.imageW = 0;
  state.imageH = 0;
  state.points = [];
  state.terrainPaint = [];
  state.terrainDem = null;
  loadOffsets([]);
  state.terrainPatches = [];
  gridHandles = [];
  gridCenter = null;
  gridHalf = 0;
  state.selected = null;
  state.hoverPoint = -1;
  state.hoverSegment = -1;
  clearHistory();

  state.geo = { zoom: GEO_ZOOM, lat, lon };
  state.scale = metresPerPixel(lat, GEO_ZOOM);
  state.calibrated = true;
  state.geoFocus = { x: 0, y: 0 };
  const side = sidePanel?.getBoundingClientRect().width ?? 0;
  cam.zoom = 0.7;
  cam.x = side / (2 * cam.zoom);
  cam.y = 0;
  state.dirty = true;
  setTool('trace');
  refreshPreview();
  updateGeoUi();
  toast(`Спутник · ${state.scale.toFixed(2)} м/пикс. Масштаб точный.`);
}

function hideBasemap(): void {
  if (!state.geo) return;
  state.geo = null;
  state.geoFocus = { x: 0, y: 0 };
  if (!state.image) {
    // Keep the derived scale if points exist, but make it explicit when empty.
    state.calibrated = state.points.length > 0 && state.scale > 0;
  }
  updateGeoUi();
  updateHint();
  refreshPreview();
  toast('Спутник скрыт');
}

function updateGeoUi(): void {
  geoAttrib.classList.toggle('hidden', !state.geo);
  btnGeoHide.disabled = !state.geo;
  geoInfo.classList.toggle('active', Boolean(state.geo));
  if (state.geo) {
    geoInfo.textContent = `${SAT_PROVIDER.name} · ${state.scale.toFixed(2)} м/пикс · масштаб точный`;
  } else if (state.image) {
    geoInfo.textContent = 'Свой снимок: масштаб задаётся инструментом «⇔».';
  } else {
    geoInfo.textContent = 'Esri World Imagery · масштаб посчитается сам';
  }
}

function syncGeoInputsToView(): void {
  if (!state.geo) return;
  const geo = imageToGeo(state.geo, cam.x, cam.y);
  rememberGeo(geo.lat, geo.lon);
}

/* ---------- saved tracks ---------- */

/** Tracks read from tracks/manifest.json (files next to the editor). */
let fileTracks: CustomTrack[] = [];

async function refreshTracks(): Promise<void> {
  fileTracks = [];
  try {
    const r = await fetch(new URL('./tracks/manifest.json', location.href), { cache: 'no-store' });
    if (r.ok) {
      const data = await r.json();
      const arr: string[] = Array.isArray(data)
        ? data.filter((n): n is string => typeof n === 'string')
        : Array.isArray((data as any)?.tracks)
          ? (data as any).tracks.filter((n: any): n is string => typeof n === 'string')
          : [];
      for (const name of arr) {
        try {
          const fr = await fetch(new URL(`./tracks/${name}`, location.href), { cache: 'no-store' });
          if (!fr.ok) continue;
          const parsed = parseTrackFile(await fr.text());
          const raw = buildCustomRaw({ points: parsed.points, scale: parsed.scale, halfWidth: parsed.halfWidth });
          if (!raw) continue;
          const gravel = raw.samples.filter((s) => s.surface === 'gravel').length;
          const id = parsed.id ?? ('b-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24));
          fileTracks.push({
            id,
            seed: parsed.seed,
            name: parsed.name || name,
            length: raw.length,
            pointCount: parsed.points.length,
            gravelPct: Math.round((gravel / raw.samples.length) * 100),
            updatedAt: 0,
            points: parsed.points,
            scale: parsed.scale,
            halfWidth: parsed.halfWidth,
            geo: parsed.geo ?? null,
            terrainPaint: parsed.terrainPaint,
            terrainDem: parsed.terrainDem,
            terrainOffsets: parsed.terrainOffsets,
            terrainPatches: parsed.terrainPatches,
            props: parsed.props,
            areas: parsed.areas,
            mode: parsed.mode,
            image: parsed.image,
          });
        } catch (err) {
          console.warn('[LongRally editor] track file skipped', name, err);
        }
      }
    }
  } catch (error) {
    console.warn('[LongRally editor] tracks manifest unavailable', error);
  }
  trackMetas = fileTracks.map((t) => ({
    id: t.id, seed: t.seed, name: t.name, length: t.length,
    pointCount: t.pointCount, gravelPct: t.gravelPct, updatedAt: 0,
  }));
  renderTrackList();
}

function renderTrackList(): void {
  if (!trackMetas.length) {
    trackList.innerHTML = '<div class="empty">В папке tracks/ нет трасс. Добавьте .longrally-track.json и нажмите ⟳.</div>';
    return;
  }
  trackList.innerHTML = trackMetas
    .map(
      (meta) => `
        <div class="track-row${meta.id === state.id ? ' current' : ''}">
          <div class="track-main">
            <b>${escapeHtml(meta.name)}</b>
            <span>${(meta.length / 1000).toFixed(2)} км · ${meta.pointCount} т. · ${meta.gravelPct}% гр.</span>
          </div>
          <button class="mini" type="button" data-open="${meta.id}" title="Открыть">✎</button>
        </div>`,
    )
    .join('');
  trackList.querySelectorAll<HTMLButtonElement>('[data-open]').forEach((button) => {
    button.addEventListener('click', () => void openSaved(button.dataset.open!));
  });

}

async function openSaved(id: string): Promise<void> {
  if (!(await confirmDiscard())) return;
  try {
    const record = fileTracks.find((t) => t.id === id) ?? null;
    if (!record) {
      toast('Трасса не найдена', true);
      return;
    }
    state.id = record.id;
    state.seed = record.seed;
    state.name = record.name;
    state.points = record.points.map((point) => ({ ...point, z: Number.isFinite((point as any).z) ? Number((point as any).z) : 0, width: Number.isFinite((point as any).width) ? Number((point as any).width) : undefined }));
    state.terrainPaint = ((record as any).terrainPaint ?? []).map((p: any) => ({ x: Number(p.x), y: Number(p.y), z: Number(p.z), r: Number(p.r) }));
    state.terrainDem = (record as any).terrainDem ?? null;
    state.scale = record.scale;
    state.halfWidth = record.halfWidth;
    state.geo = record.geo ? { ...record.geo } : null;
    state.terrainPaint = (record.terrainPaint ?? []).map((p) => ({ ...p }));
    state.terrainDem = record.terrainDem ?? null;
    loadOffsets((record as any).terrainOffsets);
    state.terrainPatches = ((record as any).terrainPatches ?? []).map((p: TerrainPatch) => ({ ...p, heights: [...p.heights] }));
    fixUnsetPointHeights();
    state.props = (record.props ?? []).map((p) => ({ ...p }));
    state.areas = (record.areas ?? []).map((a) => ({ kind: a.kind, points: a.points.map((p) => ({ ...p })) }));
    state.mode = record.mode ?? (record.geo ? 'geo' : record.image ? 'image' : 'empty');
    state.geoFocus = state.points.length ? { x: state.points[0].x, y: state.points[0].y } : { x: 0, y: 0 };
    state.calibrated = state.geo ? true : state.scale > 0;
    state.selected = null;
    state.hoverPoint = -1;
    state.hoverSegment = -1;
    calA = null;
    calB = null;
    calCursor = null;
    state.dirty = false;
    nameInput.value = record.name;
    widthInput.value = String(record.halfWidth * 2);
    updateWidthLabel();
    if (record.image) {
      state.imageBlob = record.image;
      state.image = await imageFromBlob(record.image);
      state.imageW = state.image.naturalWidth;
      state.imageH = state.image.naturalHeight;
    } else {
      state.image = null;
      state.imageBlob = null;
      state.imageW = 0;
      state.imageH = 0;
    }
    if (state.geo) {
      state.scale = metresPerPixel(state.geo.lat, state.geo.zoom);
      state.calibrated = true;
      rememberGeo(state.geo.lat, state.geo.lon);
      setTool('trace');
    }
    clearHistory();
    fitView();
    refreshPreview();
    updateSurfaceButtons();
    renderTrackList();
    toast(`Открыта «${record.name}»`);
  } catch (error) {
    console.warn('[LongRally editor] open failed', error);
    toast('Не удалось открыть трассу', true);
  }
}

async function removeSaved(id: string): Promise<void> {
  const meta = trackMetas.find((entry) => entry.id === id);
  const ok = await askConfirm(
    'Удалить трассу',
    `Удалить «${meta?.name ?? id}»? Это действие нельзя отменить.`,
  );
  if (!ok) return;
  try {
    await deleteCustomTrack(id);
  } catch {
    toast('Не удалось удалить трассу', true);
    return;
  }
  if (state.id === id) {
    state.id = null;
    state.dirty = true;
  }
  await refreshTracks();
  toast('Трасса удалена');
}

async function saveTrack(showToast = true): Promise<boolean> {
  if (!state.calibrated) {
    toast('Сначала задайте масштаб снимка', true);
    setTool('calibrate');
    return false;
  }
  if (state.points.length < 2 || !preview) {
    toast('Добавьте минимум две точки', true);
    return false;
  }
  if (preview.length < 200) {
    toast('Трасса слишком короткая: нужно минимум 200 м', true);
    return false;
  }
  if (preview.length > 15000) {
    // Long stages are allowed; only warn about a possible scale mistake.
    toast('Трасса длиннее 15 км — проверьте масштаб снимка', false);
  }
  const name = nameInput.value.trim() || 'Моя трасса';
  state.name = name;
  if (!state.id) {
    state.seed = 1 + Math.floor(Math.random() * 2_000_000_000);
    state.id = 'c' + state.seed.toString(36);
  }
  const gravel = preview.samples.filter((sample) => sample.surface === 'gravel').length;
  const record: CustomTrack = {
    id: state.id,
    seed: state.seed,
    name,
    length: preview.length,
    pointCount: state.points.length,
    gravelPct: Math.round((gravel / preview.samples.length) * 100),
    updatedAt: Date.now(),
    points: state.points.map((point) => ({ ...point, z: Number.isFinite(point.z) ? Number(point.z) : 0 })),
    scale: state.scale,
    halfWidth: state.halfWidth,
    geo: state.geo ? { ...state.geo } : null,
    terrainPaint: state.terrainPaint.map((p) => ({ ...p })),
    terrainDem: state.terrainDem ?? null,
    terrainOffsets: offsetArray(),
    terrainPatches: state.terrainPatches.map((p) => ({ ...p, heights: [...p.heights] })),
    props: state.props.map((p) => ({ ...p })),
    areas: state.areas.map((a) => ({ kind: a.kind, points: a.points.map((p) => ({ ...p })) })),
    mode: state.mode,
    image: state.imageBlob,
  };
  try {
    await saveCustomTrack(record);
  } catch (error) {
    console.warn('[LongRally editor] save failed', error);
    toast('Не удалось сохранить: браузер запретил хранилище', true);
    return false;
  }
  state.dirty = false;
  await refreshTracks();
  if (showToast) toast(`Сохранено: ${name}`);
  return true;
}

async function playTrack(): Promise<void> {
  if (!(await saveTrack(false))) return;
  if (!state.id) return;
  location.href = `./index.html?track=${encodeURIComponent(state.id)}`;
}

async function exportTrack(): Promise<void> {
  if (state.points.length < 2 || !preview) {
    toast('Сначала обведите трассу', true);
    return;
  }
  const name = nameInput.value.trim() || 'Моя трасса';
  let imageDataUrl: string | null = null;
  if (state.imageBlob) {
    try { imageDataUrl = await blobToDataUrl(state.imageBlob); } catch { imageDataUrl = null; }
  }
  const record: CustomTrack = {
    id: state.id ?? ('c' + (1 + Math.floor(Math.random() * 2_000_000_000)).toString(36)),
    seed: state.seed || 1 + Math.floor(Math.random() * 2_000_000_000),
    name,
    length: preview.length,
    pointCount: state.points.length,
    gravelPct: Math.round((preview.samples.filter((s) => s.surface === 'gravel').length / preview.samples.length) * 100),
    updatedAt: Date.now(),
    points: state.points.map((point) => ({ ...point, z: Number.isFinite(point.z) ? Number(point.z) : 0, width: Number.isFinite(point.width) ? Number(point.width) : undefined })),
    scale: state.scale,
    halfWidth: state.halfWidth,
    geo: state.geo ? { ...state.geo } : null,
    terrainPaint: state.terrainPaint.map((p) => ({ ...p })),
    terrainDem: state.terrainDem ?? null,
    terrainOffsets: offsetArray(),
    terrainPatches: state.terrainPatches.map((p) => ({ ...p, heights: [...p.heights] })),
    props: state.props.map((p) => ({ ...p })),
    areas: state.areas.map((a) => ({ kind: a.kind, points: a.points.map((p) => ({ ...p })) })),
    mode: state.mode,
    image: state.imageBlob,
  };
  const file = trackToFile(record, imageDataUrl);
  file.id = record.id;
  downloadTrackFile(file, trackFileName(name));
  toast('Файл трассы экспортирован (JSON).');
}

async function importTrackFile(file: File): Promise<void> {
  if (!(await confirmDiscard())) return;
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
      terrainPaint: parsed.terrainPaint,
      terrainDem: parsed.terrainDem,
      terrainOffsets: parsed.terrainOffsets,
      terrainPatches: parsed.terrainPatches,
      props: parsed.props,
      areas: parsed.areas,
      mode: parsed.mode,
      image: parsed.image,
    };
    await saveCustomTrack(record);
    await refreshTracks();
    state.id = record.id;
    state.seed = record.seed;
    state.name = record.name;
    state.points = record.points.map((p) => ({ ...p }));
    state.scale = record.scale;
    state.halfWidth = record.halfWidth;
    state.geo = record.geo ? { ...record.geo } : null;
    state.terrainPaint = (record.terrainPaint ?? []).map((p) => ({ ...p }));
    state.terrainDem = record.terrainDem ?? null;
    loadOffsets((record as any).terrainOffsets);
    state.terrainPatches = ((record as any).terrainPatches ?? []).map((p: TerrainPatch) => ({ ...p, heights: [...p.heights] }));
    fixUnsetPointHeights();
    state.props = (record.props ?? []).map((p) => ({ ...p }));
    state.areas = (record.areas ?? []).map((a) => ({ kind: a.kind, points: a.points.map((p) => ({ ...p })) }));
    state.mode = record.mode ?? (record.geo ? 'geo' : record.image ? 'image' : 'empty');
    state.geoFocus = state.points.length ? { x: state.points[0].x, y: state.points[0].y } : { x: 0, y: 0 };
    state.calibrated = state.geo ? true : state.scale > 0;
    state.selected = null; state.hoverPoint = -1; state.hoverSegment = -1;
    calA = null; calB = null; calCursor = null; state.dirty = false;
    nameInput.value = record.name;
    widthInput.value = String(record.halfWidth * 2);
    updateWidthLabel();
    if (record.image) {
      state.imageBlob = record.image;
      state.image = await imageFromBlob(record.image);
      state.imageW = state.image.naturalWidth;
      state.imageH = state.image.naturalHeight;
    } else {
      state.image = null; state.imageBlob = null; state.imageW = 0; state.imageH = 0;
    }
    if (state.geo) {
      state.scale = metresPerPixel(state.geo.lat, state.geo.zoom);
      state.calibrated = true;
      rememberGeo(state.geo.lat, state.geo.lon);
      setTool('trace');
    }
    clearHistory();
    fitView();
    refreshPreview();
    updateSurfaceButtons();
    renderTrackList();
    toast(`Импортировано: ${name}`);
  } catch (error) {
    console.warn('[LongRally editor] import failed', error);
    toast(error instanceof Error ? error.message : 'Не удалось импортировать трассу', true);
  }
}

async function newTrack(): Promise<void> {
  if (!(await confirmDiscard())) return;
  state.points = [];
  state.selected = null;
  state.hoverPoint = -1;
  state.hoverSegment = -1;
  state.id = null;
  state.seed = 0;
  state.name = 'Моя трасса';
  nameInput.value = state.name;
  state.dirty = false;
  clearHistory();
  refreshPreview();
  updateSurfaceButtons();
  if (state.image || state.geo) fitView();
  toast('Новая трасса');
}

/* ---------- modal / toast ---------- */

function toast(text: string, warn = false): void {
  toastEl.textContent = text;
  toastEl.className = `toast show${warn ? ' warn' : ''}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.className = 'toast';
  }, 2600);
}

function askNumber(title: string, text: string, value: number): Promise<number | null> {
  modalField.classList.add('visible');
  modalInput.value = String(Math.max(1, Math.round(value)));
  return openModal(title, text, 'Готово').then((result) =>
    result.ok && Number.isFinite(result.value) && result.value > 0 ? result.value : null,
  );
}

function askConfirm(title: string, text: string): Promise<boolean> {
  modalField.classList.remove('visible');
  return openModal(title, text, 'Да').then((result) => result.ok);
}

function openModal(
  title: string,
  text: string,
  okLabel: string,
): Promise<{ ok: boolean; value: number }> {
  modalTitle.textContent = title;
  modalText.textContent = text;
  modalOk.textContent = okLabel;
  modalEl.classList.remove('hidden');
  modalOpen = true;
  window.setTimeout(() => {
    if (modalField.classList.contains('visible')) {
      modalInput.focus();
      modalInput.select();
    } else {
      modalOk.focus();
    }
  }, 20);
  return new Promise((resolve) => {
    modalResolve = resolve;
  });
}

function closeModal(ok: boolean): void {
  if (!modalResolve) return;
  const resolve = modalResolve;
  modalResolve = null;
  modalOpen = false;
  modalEl.classList.add('hidden');
  resolve({ ok, value: Number(modalInput.value) });
}

async function setEmptyMode(): Promise<void> {
  if (!(await confirmDiscard())) return;
  pushUndo();
  state.image = null;
  state.imageBlob = null;
  state.imageW = 0;
  state.imageH = 0;
  state.geo = null;
  state.geoFocus = { x: 0, y: 0 };
  state.scale = 1;
  state.calibrated = true;
  state.points = [];
  state.terrainPaint = [];
  state.terrainDem = null;
  loadOffsets([]);
  state.terrainPatches = [];
  gridHandles = [];
  gridCenter = null;
  gridHalf = 0;
  state.props = [];
  state.areas = [];
  state.mode = 'empty';
  state.selected = null;
  clearHistory();
  updateGeoUi();
  updateEmptyState();
  fitView();
  refreshPreview();
  setTool('trace');
  setView('2d');
  toast('Режим без снимка: масштаб 1 м/пиксель, рельеф процедурный.');
}

async function confirmDiscard(): Promise<boolean> {
  if (!state.dirty) return true;
  return askConfirm(
    'Несохранённые изменения',
    'В текущей трассе есть несохранённые изменения. Продолжить без сохранения?',
  );
}

/* ---------- misc ---------- */

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}



