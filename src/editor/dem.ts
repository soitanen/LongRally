import type { CustomTrackGeo } from '../custom';
import { imageToGeo } from './geo';

const TILE = 256;

export type DemSourceId = 'terrarium14' | 'terrarium13' | 'terrarium12' | 'copernicus90';

export interface DemSourceOption {
  id: DemSourceId;
  label: string;
  hint: string;
}

/** Public DEM sources available in the editor. */
export const DEM_SOURCES: DemSourceOption[] = [
  {
    id: 'terrarium14',
    label: 'AWS Terrarium · 30 м (zoom 14)',
    hint: 'Максимальная детализация, но возможны пики от шума исходного DEM.',
  },
  {
    id: 'terrarium13',
    label: 'AWS Terrarium · 60 м (zoom 13)',
    hint: 'Компромисс между детализацией и гладкостью.',
  },
  {
    id: 'terrarium12',
    label: 'AWS Terrarium · 120 м (zoom 12)',
    hint: 'Более гладкий рельеф, меньше резких пиков.',
  },
  {
    id: 'copernicus90',
    label: 'Copernicus DEM 90 м (Open-Meteo)',
    hint: 'Другой источник данных (GLO-90), гладкий; загрузка идёт пачками по 100 точек.',
  },
];

function lonLatToTile(lon: number, lat: number, z: number) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  return {
    x, y, tx, ty,
    px: (x - tx) * TILE,
    py: (y - ty) * TILE,
  };
}

const tileCache = new Map<string, Promise<ImageData | null>>();

async function loadTile(z: number, tx: number, ty: number): Promise<ImageData | null> {
  const key = `${z}/${tx}/${ty}`;
  const existing = tileCache.get(key);
  if (existing) return existing;
  const p = (async () => {
    try {
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`;
      const img = await loadImage(url);
      const c = document.createElement('canvas');
      c.width = TILE; c.height = TILE;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, TILE, TILE);
    } catch {
      return null;
    }
  })();
  tileCache.set(key, p);
  return p;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('tile-load'));
    img.src = url;
  });
}

function decodeTerrariumPixel(data: ImageData, x: number, y: number): number | null {
  const px = Math.max(0, Math.min(TILE - 1, x));
  const py = Math.max(0, Math.min(TILE - 1, y));
  const i = (py * TILE + px) * 4;
  const r = data.data[i]; const g = data.data[i + 1]; const b = data.data[i + 2]; const a = data.data[i + 3];
  if (a === 0) return null;
  return (r * 256 + g + b / 256) - 32768;
}

/** Bilinear sample inside one Terrarium tile (smooths pixel stair-stepping). */
function decodeTerrarium(data: ImageData, px: number, py: number): number | null {
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const tx = px - x0;
  const ty = py - y0;
  const xa = Math.max(0, Math.min(TILE - 1, x0));
  const xb = Math.max(0, Math.min(TILE - 1, x0 + 1));
  const ya = Math.max(0, Math.min(TILE - 1, y0));
  const yb = Math.max(0, Math.min(TILE - 1, y0 + 1));
  const v00 = decodeTerrariumPixel(data, xa, ya);
  const v10 = decodeTerrariumPixel(data, xb, ya);
  const v01 = decodeTerrariumPixel(data, xa, yb);
  const v11 = decodeTerrariumPixel(data, xb, yb);
  if (v00 === null || v10 === null || v01 === null || v11 === null) {
    const fallback = decodeTerrariumPixel(data, Math.round(px), Math.round(py));
    return fallback;
  }
  const a = v00 + (v10 - v00) * tx;
  const b = v01 + (v11 - v01) * tx;
  return a + (b - a) * ty;
}

export async function sampleDemHeight(lat: number, lon: number, z = 14): Promise<number | null> {
  const t = lonLatToTile(lon, lat, z);
  const img = await loadTile(z, t.tx, t.ty);
  if (!img) return null;
  return decodeTerrarium(img, t.px, t.py);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sampleTerrarium(
  points: Array<{ lat: number; lon: number }>,
  z: number,
  onProgress?: (done: number, total: number) => void,
): Promise<Array<number | null>> {
  const out: Array<number | null> = new Array(points.length);
  let done = 0;
  let next = 0;
  const workers = Array.from({ length: 6 }, async () => {
    while (true) {
      const i = next++;
      if (i >= points.length) break;
      const p = points[i];
      out[i] = await sampleDemHeight(p.lat, p.lon, z);
      done++;
      onProgress?.(done, points.length);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Copernicus GLO-90 via Open-Meteo elevation API (CORS-friendly, no key).
 * The API accepts at most 100 coordinates per request, so points are fetched
 * in batches with a small pause to stay inside the public rate limit.
 */
async function sampleCopernicus90(
  points: Array<{ lat: number; lon: number }>,
  onProgress?: (done: number, total: number) => void,
): Promise<Array<number | null>> {
  const out: Array<number | null> = new Array(points.length).fill(null);
  const batch = 100;
  let done = 0;
  for (let start = 0; start < points.length; start += batch) {
    const end = Math.min(points.length, start + batch);
    const lats: string[] = [];
    const lons: string[] = [];
    for (let i = start; i < end; i++) {
      lats.push(points[i].lat.toFixed(5));
      lons.push(points[i].lon.toFixed(5));
    }
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats.join(',')}&longitude=${lons.join(',')}`;
    let data: { elevation?: number[] } | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) {
          data = await res.json();
          break;
        }
        if (res.status === 429) await sleep(1500);
      } catch {
        // retry once
      }
      if (attempt === 0) await sleep(500);
    }
    if (data && Array.isArray(data.elevation)) {
      for (let i = start; i < end; i++) {
        const h = data.elevation[i - start];
        if (typeof h === 'number' && Number.isFinite(h)) out[i] = h;
      }
    }
    done = end;
    onProgress?.(done, points.length);
    if (end < points.length) await sleep(120);
  }
  return out;
}

export async function sampleDemHeights(
  points: Array<{ lat: number; lon: number }>,
  source: DemSourceId = 'terrarium14',
  onProgress?: (done: number, total: number) => void,
): Promise<Array<number | null>> {
  if (source === 'copernicus90') return sampleCopernicus90(points, onProgress);
  const z = source === 'terrarium12' ? 12 : source === 'terrarium13' ? 13 : 14;
  return sampleTerrarium(points, z, onProgress);
}

export function imagePointToLatLon(anchor: CustomTrackGeo, x: number, y: number): {lat:number;lon:number} {
  return imageToGeo(anchor, x, y);
}
