import type { CustomTrackGeo } from '../custom';
import { imageToGeo } from './geo';

const TILE = 256;

function lonLatToTile(lon: number, lat: number, z: number) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y, tx: Math.floor(x), ty: Math.floor(y), px: Math.floor((x - Math.floor(x)) * TILE), py: Math.floor((y - Math.floor(y)) * TILE) };
}

const cache = new Map<string, Promise<ImageData | null>>();

async function loadTile(z: number, tx: number, ty: number): Promise<ImageData | null> {
  const key = `${z}/${tx}/${ty}`;
  const existing = cache.get(key);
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
  cache.set(key, p);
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

function decodeTerrarium(data: ImageData, px: number, py: number): number | null {
  const i = (Math.max(0, Math.min(TILE - 1, py)) * TILE + Math.max(0, Math.min(TILE - 1, px))) * 4;
  const r = data.data[i]; const g = data.data[i + 1]; const b = data.data[i + 2]; const a = data.data[i + 3];
  if (a === 0) return null;
  return (r * 256 + g + b / 256) - 32768;
}

export async function sampleDemHeight(lat: number, lon: number, z = 14): Promise<number | null> {
  const t = lonLatToTile(lon, lat, z);
  const img = await loadTile(z, t.tx, t.ty);
  if (!img) return null;
  return decodeTerrarium(img, t.px, t.py);
}

export async function sampleDemHeights(points: Array<{lat:number;lon:number}>, z = 14, onProgress?: (done:number,total:number)=>void): Promise<Array<number | null>> {
  const out: Array<number | null> = new Array(points.length);
  let done = 0;
  let next = 0;
  // small concurrency; a shared index instead of shift() — the grid can hold
  // tens of thousands of points and shift() is O(n) per item.
  const workers = Array.from({length: 6}, async () => {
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

export function imagePointToLatLon(anchor: CustomTrackGeo, x: number, y: number): {lat:number;lon:number} {
  return imageToGeo(anchor, x, y);
}
