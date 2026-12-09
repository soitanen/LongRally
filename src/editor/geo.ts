import type { CustomTrackGeo } from '../custom';

/**
 * Web Mercator helpers for the satellite basemap.
 *
 * The editor keeps working in "image pixels": every point, the camera and the
 * metres-per-pixel scale are expressed in the pixel grid of a fixed zoom
 * level. With a real basemap that grid is simply the global Mercator pixel
 * grid at `GEO_ZOOM`, anchored to one geographic coordinate. Scale therefore
 * becomes an exact function of latitude instead of a manual calibration.
 */

/** Reference zoom used for editor coordinates (≈0.33 m/px at 55° N). */
export const GEO_ZOOM = 18;

const TILE_SIZE = 256;
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6378137; // 40075016.7 m
const MAX_LAT = 85.05112878;

export interface SatProvider {
  id: string;
  name: string;
  attribution: string;
  minZoom: number;
  maxZoom: number;
  url: (z: number, x: number, y: number) => string;
}

export const SAT_PROVIDER: SatProvider = {
  id: 'esri',
  name: 'Esri World Imagery',
  attribution: '© Esri, Maxar, Earthstar Geographics',
  minZoom: 3,
  maxZoom: 19,
  url: (z, x, y) =>
    `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
};

function clampLat(lat: number): number {
  return Math.min(MAX_LAT, Math.max(-MAX_LAT, lat));
}

/** Ground metres covered by one pixel at the given latitude and zoom. */
export function metresPerPixel(lat: number, zoom: number): number {
  return (EARTH_CIRCUMFERENCE * Math.cos((clampLat(lat) * Math.PI) / 180)) / (TILE_SIZE * 2 ** zoom);
}

export function worldSize(zoom: number): number {
  return TILE_SIZE * 2 ** zoom;
}

export function lonToGlobalPx(lon: number, zoom: number): number {
  return ((lon + 180) / 360) * worldSize(zoom);
}

export function latToGlobalPx(lat: number, zoom: number): number {
  const phi = (clampLat(lat) * Math.PI) / 180;
  const s = Math.sin(phi);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * worldSize(zoom);
}

export function globalPxToLon(x: number, zoom: number): number {
  return (x / worldSize(zoom)) * 360 - 180;
}

export function globalPxToLat(y: number, zoom: number): number {
  const n = Math.PI - (2 * Math.PI * y) / worldSize(zoom);
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
}

/** Geographic position of an editor pixel. */
export function imageToGeo(anchor: CustomTrackGeo, x: number, y: number): { lat: number; lon: number } {
  return {
    lat: globalPxToLat(latToGlobalPx(anchor.lat, anchor.zoom) + y, anchor.zoom),
    lon: globalPxToLon(lonToGlobalPx(anchor.lon, anchor.zoom) + x, anchor.zoom),
  };
}

/** Editor pixel of a geographic position. */
export function geoToImage(anchor: CustomTrackGeo, lat: number, lon: number): { x: number; y: number } {
  return {
    x: lonToGlobalPx(lon, anchor.zoom) - lonToGlobalPx(anchor.lon, anchor.zoom),
    y: latToGlobalPx(lat, anchor.zoom) - latToGlobalPx(anchor.lat, anchor.zoom),
  };
}
