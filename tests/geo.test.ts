import assert from 'node:assert/strict';
import {
  GEO_ZOOM,
  SAT_PROVIDER,
  geoToImage,
  globalPxToLat,
  globalPxToLon,
  imageToGeo,
  latToGlobalPx,
  lonToGlobalPx,
  metresPerPixel,
  worldSize,
} from '../src/editor/geo';

function near(actual: number, expected: number, tolerance: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected} (±${tolerance})`,
  );
}

// Scale at the equator and at 60°N follows the Mercator cos(lat) rule.
near(metresPerPixel(0, 0), 156543.033928, 1e-6, 'equator resolution');
near(metresPerPixel(60, 17), metresPerPixel(0, 18), 1e-9, 'lat 60 z17 == equator z18');
near(metresPerPixel(55.7558, GEO_ZOOM), 0.33604, 0.0005, 'Moscow reference resolution');

// Global pixel grid doubles with every zoom level.
near(worldSize(1) / worldSize(0), 2, 1e-12, 'world size doubles');
assert.equal(worldSize(0), 256);

// Round trips must be stable to well below one pixel.
for (const lat of [-70, -12.5, 0, 41.9, 55.7558, 78]) {
  for (const lon of [-179, -37.6, 0, 37.6, 179]) {
    const px = lonToGlobalPx(lon, 17);
    const py = latToGlobalPx(lat, 17);
    near(globalPxToLon(px, 17), lon, 1e-9, `lon round trip ${lon}`);
    near(globalPxToLat(py, 17), lat, 1e-9, `lat round trip ${lat}`);
  }
}

// Editor pixel (0, 0) sits exactly on the anchor coordinate.
const anchor = { zoom: GEO_ZOOM, lat: 55.7558, lon: 37.6173 };
const origin = geoToImage(anchor, anchor.lat, anchor.lon);
near(origin.x, 0, 1e-9, 'anchor x');
near(origin.y, 0, 1e-9, 'anchor y');

// 1 km east at z18 must match the metric scale of the pixel grid.
const east = geoToImage(anchor, anchor.lat, anchor.lon + 0.02);
const metresEast =
  ((anchor.lon + 0.02 - anchor.lon) * Math.PI * 6378137 * Math.cos((anchor.lat * Math.PI) / 180)) /
  180;
near(east.x * metresPerPixel(anchor.lat, anchor.zoom), metresEast, metresEast * 0.001, 'east scale');

// And back from pixels to geography.
const back = imageToGeo(anchor, 1500, -800);
const again = geoToImage(anchor, back.lat, back.lon);
near(again.x, 1500, 1e-6, 'pixel x round trip');
near(again.y, -800, 1e-6, 'pixel y round trip');

// Tile address is z / y / x for the Esri endpoint.
const url = SAT_PROVIDER.url(12, 2478, 1237);
assert.ok(url.includes('/tile/12/1237/2478'), url);
assert.ok(SAT_PROVIDER.maxZoom >= 18);

console.log('geo tests passed');
console.log(
  `scale: equator ${metresPerPixel(0, 0).toFixed(3)} m/px, 55.75N z18 ${metresPerPixel(55.7558, 18).toFixed(4)} m/px`,
);
