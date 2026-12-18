import { generateCustomTrack, type CustomTrackPoint, type DemGrid, type TerrainPatch } from './track';

/**
 * Hand-made stages saved by the editor. Everything lives in IndexedDB so the
 * satellite image can be kept next to the geometry without hitting the small
 * localStorage quota.
 */

export interface CustomTrackMeta {
  id: string;
  seed: number;
  name: string;
  /** Stage length in metres. */
  length: number;
  pointCount: number;
  gravelPct: number;
  updatedAt: number;
}

/** Anchor of the editor pixel grid on the Web Mercator map. */
export interface CustomTrackGeo {
  /** Mercator zoom whose pixels are used as editor coordinates. */
  zoom: number;
  /** Latitude and longitude of editor pixel (0, 0). */
  lat: number;
  lon: number;
}

export interface TerrainPaintPoint { x: number; y: number; z: number; r: number; }
export interface TerrainDemGrid {
  x0:number; y0:number; cell:number; cols:number; rows:number;
  /** Legacy dense grid (all cells). */
  heights?: number[];
  /** Sparse cells sampled along the road corridor: [col, row, height]. */
  cells?: Array<[number, number, number]>;
  /** Refined nodes: [editor x, editor y, height in metres, influence radius in metres]. */
  extra?: Array<[number, number, number, number?]>;
  /** Bumped when the editor changes a node so terrain caches invalidate. */
  version?: number;
}

/** Object placed by hand in the editor. Coordinates are editor pixels. */
export interface CustomProp {
  x: number;
  y: number;
  kind: 'house' | 'spectator' | 'car' | 'rock' | 'bush' | 'pole';
  size: number;
  heading?: number;
  /** Per-axis stretch (1 = original proportions). */
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
}

/** Forest/field mask drawn as a polygon in the editor (editor pixels). */
export interface AreaPolygon {
  kind: 'forest' | 'field';
  points: Array<{ x: number; y: number }>;
}

export interface CustomTrackGeometry {
  id: string;
  points: CustomTrackPoint[];
  /** Metres per satellite-image pixel. */
  scale: number;
  /** Base half width of the road, metres. */
  halfWidth: number;
  /** Set when the backdrop is a live satellite map instead of a saved image. */
  geo?: CustomTrackGeo | null;
  /** Optional terrain height paint points (metres). */
  terrainPaint?: TerrainPaintPoint[];
  /** Optional DEM base grid (image-pixel space, heights in metres). */
  terrainDem?: TerrainDemGrid | null;
  /** Author's height offsets at terrain vertices (world metres). */
  terrainOffsets?: Array<[number, number, number]>;
  /** Locally refined height patches. */
  terrainPatches?: TerrainPatch[];
  /** Objects placed by hand in the editor (image-pixel space). */
  props?: CustomProp[];
  /** Forest / field zones drawn in the editor (image-pixel space). */
  areas?: AreaPolygon[];
  /** Explicit editor mode; absence means a backdrop-based stage. */
  mode?: 'image' | 'geo' | 'empty';
}

export interface CustomTrackImage {
  id: string;
  blob: Blob;
}

export interface CustomTrack extends CustomTrackMeta, CustomTrackGeometry {
  image: Blob | null;
}

const DB_NAME = 'longrally-tracks';
const DB_VERSION = 1;
const META = 'meta';
const GEOMETRY = 'geometry';
const IMAGES = 'images';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(GEOMETRY)) db.createObjectStore(GEOMETRY, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(IMAGES)) db.createObjectStore(IMAGES, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('indexeddb'));
    request.onblocked = () => reject(new Error('indexeddb-blocked'));
  });
  return dbPromise;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexeddb-request'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('indexeddb-tx'));
    tx.onabort = () => reject(tx.error ?? new Error('indexeddb-abort'));
  });
}

export async function listCustomTracks(): Promise<CustomTrackMeta[]> {
  const db = await openDb();
  const tx = db.transaction(META, 'readonly');
  const all = await request(tx.objectStore(META).getAll() as IDBRequest<CustomTrackMeta[]>);
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadCustomTrack(id: string): Promise<CustomTrack | null> {
  const db = await openDb();
  const tx = db.transaction([META, GEOMETRY, IMAGES], 'readonly');
  const [meta, geometry, image] = await Promise.all([
    request(tx.objectStore(META).get(id) as IDBRequest<CustomTrackMeta | undefined>),
    request(tx.objectStore(GEOMETRY).get(id) as IDBRequest<CustomTrackGeometry | undefined>),
    request(tx.objectStore(IMAGES).get(id) as IDBRequest<CustomTrackImage | undefined>),
  ]);
  if (!meta || !geometry) return null;
  const record = { ...meta, ...geometry, image: image?.blob ?? null };
  bakeLegacyTerrainOffsets(record);
  return record;
}

export async function saveCustomTrack(track: CustomTrack): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([META, GEOMETRY, IMAGES], 'readwrite');
  const meta: CustomTrackMeta = {
    id: track.id,
    seed: track.seed,
    name: track.name,
    length: track.length,
    pointCount: track.pointCount,
    gravelPct: track.gravelPct,
    updatedAt: track.updatedAt,
  };
  const geometry: CustomTrackGeometry = {
    id: track.id,
    points: track.points,
    scale: track.scale,
    halfWidth: track.halfWidth,
    geo: track.geo ?? null,
    terrainPaint: track.terrainPaint ?? [],
    terrainDem: track.terrainDem ?? null,
    props: track.props ?? [],
    areas: track.areas ?? [],
    mode: track.mode,
  };
  tx.objectStore(META).put(meta);
  tx.objectStore(GEOMETRY).put(geometry);
  if (track.image) tx.objectStore(IMAGES).put({ id: track.id, blob: track.image } satisfies CustomTrackImage);
  else tx.objectStore(IMAGES).delete(track.id);
  await done(tx);
}

export async function deleteCustomTrack(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([META, GEOMETRY, IMAGES], 'readwrite');
  tx.objectStore(META).delete(id);
  tx.objectStore(GEOMETRY).delete(id);
  tx.objectStore(IMAGES).delete(id);
  await done(tx);
}

/* ---------- portable file export / import ---------- */

export const TRACK_FILE_EXT = '.longrally-track.json';
const TRACK_FILE_FORMAT = 'longrally-track-v1';

export interface CustomTrackFile {
  /** Stable id used in URL/IndexedDB and for choosing this bundled track. */
  id?: string;
  format: typeof TRACK_FILE_FORMAT;
  name: string;
  seed: number;
  scale: number;
  halfWidth: number;
  points: CustomTrackPoint[];
  geo?: CustomTrackGeo | null;
  /** Embedded satellite/user image as a data URL (JPEG/PNG). */
  imageDataUrl?: string | null;
  /** Optional terrain height paint points (metres). */
  terrainPaint?: TerrainPaintPoint[];
  /** Optional DEM base grid (image-pixel space, heights in metres). */
  terrainDem?: TerrainDemGrid | null;
  /** Author's height offsets at terrain vertices (world metres). */
  terrainOffsets?: Array<[number, number, number]>;
  /** Locally refined height patches. */
  terrainPatches?: TerrainPatch[];
  /** Objects placed by hand in the editor (image-pixel space). */
  props?: CustomProp[];
  /** Forest / field zones drawn in the editor (image-pixel space). */
  areas?: AreaPolygon[];
  /** Explicit editor mode; absence means a backdrop-based stage. */
  mode?: 'image' | 'geo' | 'empty';
}

function isPoint(value: unknown): value is CustomTrackPoint {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return (
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    (p.surface === 'gravel' || p.surface === 'tarmac') &&
    (p.z === undefined || Number.isFinite(p.z)) &&
    (p.width === undefined || Number.isFinite(p.width))
  );
}

function isPaint(value: unknown): value is TerrainPaintPoint {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) && Number.isFinite(p.r);
}

function isGeo(value: unknown): value is CustomTrackGeo {
  if (!value || typeof value !== 'object') return false;
  const g = value as Record<string, unknown>;
  return (
    Number.isFinite(g.zoom) &&
    Number.isFinite(g.lat) &&
    Number.isFinite(g.lon) &&
    Math.abs(g.lat as number) <= 85 &&
    Math.abs(g.lon as number) <= 180
  );
}

function isDem(v: unknown): v is TerrainDemGrid {
  if (!v || typeof v !== 'object') return false;
  const g = v as any;
  if (!Number.isFinite(g.x0) || !Number.isFinite(g.y0)) return false;
  if (!(g.cell > 0)) return false;
  if (!Number.isInteger(g.cols) || !Number.isInteger(g.rows) || g.cols < 1 || g.rows < 1) return false;
  if (Array.isArray(g.heights)) {
    if (g.heights.length !== g.cols * g.rows) return false;
    if (!g.heights.every((h: unknown) => typeof h === 'number' && Number.isFinite(h))) return false;
  } else if (Array.isArray(g.cells)) {
    if (!g.cells.every((c: unknown) =>
      Array.isArray(c) && c.length === 3 &&
      Number.isInteger(c[0]) && Number.isInteger(c[1]) &&
      c[0] >= 0 && c[0] < g.cols && c[1] >= 0 && c[1] < g.rows &&
      typeof c[2] === 'number' && Number.isFinite(c[2]))) return false;
  } else return false;
  if (g.extra !== undefined) {
    if (!Array.isArray(g.extra)) return false;
    if (!g.extra.every((e: unknown) =>
      Array.isArray(e) && (e.length === 3 || e.length === 4) &&
      e.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)))) return false;
  }
  return true;
}
function isProp(v: unknown): v is CustomProp {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return (
    Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.size) &&
    ['house', 'spectator', 'car', 'rock', 'bush', 'pole'].includes(String(p.kind)) &&
    (p.heading === undefined || Number.isFinite(p.heading))
  );
}

function isArea(v: unknown): v is AreaPolygon {
  if (!v || typeof v !== 'object') return false;
  const a = v as Record<string, unknown>;
  return (
    (a.kind === 'forest' || a.kind === 'field') &&
    Array.isArray(a.points) && a.points.length >= 3 &&
    a.points.every((p: any) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
  );
}

export function trackToFile(track: CustomTrack, imageDataUrl: string | null): CustomTrackFile {
  return {
    format: TRACK_FILE_FORMAT,
    name: track.name,
    seed: track.seed,
    scale: track.scale,
    halfWidth: track.halfWidth,
    points: track.points.map((p) => ({ x: p.x, y: p.y, surface: p.surface, z: Number.isFinite(p.z) ? Number(p.z) : 0, width: Number.isFinite(p.width) ? Number(p.width) : undefined })),
    geo: track.geo ? { ...track.geo } : null,
    imageDataUrl: imageDataUrl ?? null,
    terrainPaint: (track.terrainPaint ?? []).map((p) => ({ x: p.x, y: p.y, z: p.z, r: p.r })),
    terrainDem: track.terrainDem ?? null,
    terrainOffsets: (track.terrainOffsets ?? []).map((o) => [...o] as [number, number, number]),
    terrainPatches: (track.terrainPatches ?? []).map((p) => ({ ...p, heights: [...p.heights] })),
    props: (track.props ?? []).map((p) => ({ ...p })),
    areas: (track.areas ?? []).map((a) => ({ kind: a.kind, points: a.points.map((p) => ({ ...p })) })),
    mode: track.mode,
  };
}

/**
 * Old tracks used `terrainDem.extra` nodes with a blend radius. Bake their
 * result into per-vertex offsets so the same relief survives the new direct
 * vertex editor. Called once when an old track is loaded; no redraw needed.
 */
export function bakeLegacyTerrainOffsets(track: {
  points: CustomTrackPoint[];
  scale: number;
  halfWidth: number;
  seed: number;
  terrainDem?: DemGrid | null;
  terrainOffsets?: Array<[number, number, number]>;
}): void {
  const dem = track.terrainDem;
  if (!dem?.extra?.length || track.terrainOffsets?.length) return;
  const options = { name: 'migration', seed: track.seed || 1, customId: 'migration' };
  try {
    const input = {
      points: track.points,
      scale: track.scale,
      halfWidth: track.halfWidth,
      terrainDem: dem,
    };
    const legacy = generateCustomTrack(input, options).terrain;
    const plain = generateCustomTrack(
      { ...input, terrainDem: { ...dem, extra: [] } },
      options,
    ).terrain;
    if (legacy.cols !== plain.cols || legacy.rows !== plain.rows) return;
    const offsets: Array<[number, number, number]> = [];
    for (let r = 0; r < legacy.rows; r++) {
      for (let c = 0; c < legacy.cols; c++) {
        const idx = r * legacy.cols + c;
        const dz = (legacy.heights[idx] ?? 0) - (plain.heights[idx] ?? 0);
        if (Math.abs(dz) > 1e-3) {
          offsets.push([legacy.x0 + c * legacy.cell, legacy.y0 + r * legacy.cell, dz]);
        }
      }
    }
    track.terrainOffsets = offsets;
    dem.extra = [];
  } catch (err) {
    console.warn('[custom] legacy terrain migration skipped', err);
  }
}

export interface ParsedTrackFile {
  id?: string;
  name: string;
  seed: number;
  points: CustomTrackPoint[];
  scale: number;
  halfWidth: number;
  geo?: CustomTrackGeo | null;
  image: Blob | null;
  terrainPaint: TerrainPaintPoint[];
  terrainDem: TerrainDemGrid | null;
  terrainOffsets: Array<[number, number, number]>;
  terrainPatches: TerrainPatch[];
  props: CustomProp[];
  areas: AreaPolygon[];
  mode?: 'image' | 'geo' | 'empty';
}

export function parseTrackFile(text: string): ParsedTrackFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('Файл трассы повреждён (не JSON).');
  }
  if (!raw || typeof raw !== 'object') throw new Error('Файл трассы повреждён.');
  const obj = raw as Record<string, unknown>;
  if (obj.format !== TRACK_FILE_FORMAT) {
    throw new Error('Это не файл трассы Long Rally.');
  }
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 42) : 'Импортированная трасса';
  const scale = Number(obj.scale);
  const halfWidth = Number(obj.halfWidth);
  if (!Number.isFinite(scale) || scale <= 0 || scale > 100) {
    throw new Error('В файле трассы неверный масштаб.');
  }
  if (!Number.isFinite(halfWidth) || halfWidth < 1 || halfWidth > 20) {
    throw new Error('В файле трассы неверная ширина дороги.');
  }
  if (!Array.isArray(obj.points) || obj.points.length < 2 || obj.points.length > 5000) {
    throw new Error('В файле трассы не хватает точек.');
  }
  const points = obj.points.map((p) => {
    if (!isPoint(p)) throw new Error('В файле трассы повреждены точки.');
    const pp = p as any;
    return { x: Number(pp.x), y: Number(pp.y), surface: pp.surface, z: Number.isFinite(pp.z) ? Number(pp.z) : 0, width: Number.isFinite(pp.width) ? Number(pp.width) : undefined } as CustomTrackPoint;
  });
  const geo = obj.geo == null ? null : isGeo(obj.geo) ? { zoom: obj.geo.zoom, lat: obj.geo.lat, lon: obj.geo.lon } : null;
  const terrainPaint = Array.isArray((obj as any).terrainPaint)
    ? ((obj as any).terrainPaint as unknown[]).filter(isPaint).map((p: any) => ({ x: Number(p.x), y: Number(p.y), z: Number(p.z), r: Number(p.r) }))
    : [];
  const terrainDem = isDem((obj as any).terrainDem) ? (obj as any).terrainDem as TerrainDemGrid : null;
  const terrainOffsets = Array.isArray((obj as any).terrainOffsets)
    ? ((obj as any).terrainOffsets as unknown[])
        .filter((o): o is [number, number, number] =>
          Array.isArray(o) && o.length >= 3 && o.slice(0, 3).every((v) => typeof v === 'number' && Number.isFinite(v)))
        .map((o) => [Number(o[0]), Number(o[1]), Number(o[2])] as [number, number, number])
    : [];
  const terrainPatches = Array.isArray((obj as any).terrainPatches)
    ? ((obj as any).terrainPatches as unknown[]).filter((p: any) =>
        p && Number.isFinite(p.x0) && Number.isFinite(p.y0) && Number.isFinite(p.cell) &&
        Number.isFinite(p.cols) && Number.isFinite(p.rows) && Array.isArray(p.heights) &&
        p.heights.length >= p.cols * p.rows && p.heights.every((h: unknown) => typeof h === 'number' && Number.isFinite(h)))
      .map((p: any) => ({ x0: p.x0, y0: p.y0, cell: p.cell, cols: p.cols, rows: p.rows, heights: p.heights.slice(0, p.cols * p.rows) }))
    : [];
  const seed = Number.isFinite(obj.seed) ? Math.max(1, Math.floor(Number(obj.seed))) : 1 + Math.floor(Math.random() * 2_000_000_000);
  const imageDataUrl = typeof obj.imageDataUrl === 'string' && obj.imageDataUrl.startsWith('data:image/') ? obj.imageDataUrl : null;
  const props = Array.isArray((obj as any).props)
    ? ((obj as any).props as unknown[]).filter(isProp).map((p: any) => ({ ...p }))
    : [];
  const areas = Array.isArray((obj as any).areas)
    ? ((obj as any).areas as unknown[]).filter(isArea).map((a: any) => ({ kind: a.kind, points: a.points.map((p: any) => ({ x: Number(p.x), y: Number(p.y) })) }))
    : [];
  const mode = obj.mode === 'empty' || obj.mode === 'image' || obj.mode === 'geo' ? obj.mode : undefined;
  const id = typeof obj.id === 'string' && /^c[a-z0-9-]+$/i.test(obj.id) ? obj.id : undefined;
  const parsed: ParsedTrackFile = {
    id, name, seed, points, scale, halfWidth, geo,
    image: imageDataUrl ? dataUrlToBlob(imageDataUrl) : null,
    terrainPaint, terrainDem, terrainOffsets, terrainPatches, props, areas, mode,
  };
  bakeLegacyTerrainOffsets(parsed);
  return parsed;
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const match = dataUrl.match(/^data:([^;,]+)?(;base64)?,(.*)$/);
  if (!match) throw new Error('bad data url');
  const mime = match[1] || 'application/octet-stream';
  const isBase64 = Boolean(match[2]);
  const data = match[3] ?? '';
  if (isBase64) {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(data)], { type: mime });
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read-failed'));
    reader.readAsDataURL(blob);
  });
}

export function downloadTrackFile(file: CustomTrackFile, filename: string): void {
  const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function trackFileName(name: string): string {
  const safe = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9а-яё _.-]+/gi, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'track';
  return safe + TRACK_FILE_EXT;
}
