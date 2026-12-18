import assert from 'node:assert/strict';
import {
  buildCustomRaw,
  generateCustomTrack,
  liftUnsetPointHeights,
  terrainHeightAt,
  type CustomTrackPoint,
} from '../src/track';
import { bakeLegacyTerrainOffsets } from '../src/custom';

/**
 * DEM model:
 *  - the road is built through the control point heights: a flat corridor at
 *    the road elevation, then the terrain blends back to the DEM;
 *  - far from the road the terrain is the DEM exactly (a DEM edit moves it 1:1);
 *  - the terrain rectangle is covered by the DEM (no procedural island);
 *  - the local patch is a grid of terrain vertices (10 m), at rest it changes
 *    nothing, a dragged node moves its vertex and a patch does not bleed.
 */
const H = (x: number, y: number) => 100 + 0.05 * Math.abs(y) + 25 * Math.sin(x / 400) * Math.cos(y / 300);
const scale = 0.335;
const pts: CustomTrackPoint[] = [];
for (let x = 0; x <= 3000; x += 100) pts.push({ x: x / scale, y: 0, surface: 'gravel', z: H(x, 0), width: 7.6 });

const raw = buildCustomRaw({ points: pts, scale, halfWidth: 3.8 })!;
const cellM = 30;
const x0m = Math.floor((raw.bbox.x0 - 80) / 10) * 10;
const y0m = Math.floor((raw.bbox.y0 - 80) / 10) * 10;
const x1m = Math.ceil((raw.bbox.x1 + 80) / 10) * 10;
const y1m = Math.ceil((raw.bbox.y1 + 80) / 10) * 10;
const cols = Math.ceil((x1m - x0m) / cellM) + 1;
const rows = Math.ceil((y1m - y0m) / cellM) + 1;
const cells: Array<[number, number, number]> = [];
for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push([c, r, H(x0m + c * cellM, y0m + r * cellM)]);
const dem = { x0: x0m / scale, y0: y0m / scale, cell: cellM / scale, cols, rows, cells };

const build = (extra?: any[], c = cells) =>
  generateCustomTrack(
    { points: pts, scale, halfWidth: 3.8, terrainDem: { ...dem, cells: c, extra } } as any,
    { name: 'dem', seed: 7, customId: 'dem' },
  );
const base = build();
const t = base.terrain;

// The terrain rectangle is the same the game builds and the DEM covers it.
assert.equal(t.x0, x0m);
assert.equal(t.y0, y0m);

// Road samples sit on the terrain (road = terrain + 0.06).
for (const s of base.samples) {
  const g = terrainHeightAt(t, s.x, s.y);
  assert.ok(Math.abs((s.z ?? 0) - (g + 0.06)) < 0.02, `road/terrain gap at s=${s.s}`);
}

// Far from the road the terrain is the DEM.
let farErr = 0;
for (let r = 0; r < t.rows; r++) for (let c = 0; c < t.cols; c++) {
  const x = t.x0 + c * t.cell;
  const y = t.y0 + r * t.cell;
  if (Math.abs(y) < 160) continue;
  farErr = Math.max(farErr, Math.abs(t.heights[r * t.cols + c] - H(x, y)));
}
assert.ok(farErr < 0.1, `terrain far from road is not the DEM: ${farErr}`);

// A DEM node edit moves the terrain 1:1 (no 0.85 cap).
const nc = Math.round((1500 - x0m) / cellM);
const nr = Math.round((200 - y0m) / cellM);
const edited = cells.map((cell) => [...cell] as [number, number, number]);
edited[nr * cols + nc][2] += 10;
const trDem = build(undefined, edited);
const nodeX = x0m + nc * cellM;
const nodeY = y0m + nr * cellM;
assert.ok(
  Math.abs(terrainHeightAt(trDem.terrain, nodeX, nodeY) - terrainHeightAt(t, nodeX, nodeY) - 10) < 0.01,
  'DEM edit is not applied 1:1',
);

// A control point height moves the road and the corridor.
const pts2 = pts.map((p, i) => (i === 15 ? { ...p, z: (p.z ?? 0) + 10 } : { ...p }));
const trPoint = generateCustomTrack(
  { points: pts2, scale, halfWidth: 3.8, terrainDem: { ...dem, cells: cells.map((c) => [...c]) } } as any,
  { name: 'dem', seed: 7, customId: 'dem' },
);
assert.ok(Math.abs(terrainHeightAt(trPoint.terrain, 1500, 0) - terrainHeightAt(t, 1500, 0) - 10) < 0.05, 'point height does not move the road');
assert.ok(Math.abs(terrainHeightAt(trPoint.terrain, 1500, 200) - terrainHeightAt(t, 1500, 200)) < 0.01, 'point height reaches far terrain');

// No cliff at the corridor edge.
let maxStep = 0;
for (let r = 1; r < t.rows; r++) {
  const c = Math.round((1500 - t.x0) / t.cell);
  maxStep = Math.max(maxStep, Math.abs(t.heights[r * t.cols + c] - t.heights[(r - 1) * t.cols + c]));
}
assert.ok(maxStep < 2.5, `cliff at the corridor edge: ${maxStep} m per 10 m`);

// Local patch: a 5x5 grid of terrain vertices (10 m), at rest nothing changes.
const step = 10;
const radius = step * 0.72;
const patch = (lift?: (i: number, j: number) => number) => {
  const ex: any[] = [];
  for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
    const x = 1700 + i * step;
    const y = 120 + j * step;
    ex.push([x / scale, y / scale, terrainHeightAt(t, x, y) + (lift ? lift(i, j) : 0), radius]);
  }
  return ex;
};
const flat = build(patch());
let rest = 0;
for (let i = 0; i < t.heights.length; i++) rest = Math.max(rest, Math.abs(flat.terrain.heights[i] - t.heights[i]));
assert.ok(rest < 0.001, `patch at rest changes the terrain: ${rest}`);

const dragged = build(patch((i, j) => (i === 0 && j === 0 ? 10 : 0)));
assert.ok(Math.abs(terrainHeightAt(dragged.terrain, 1700, 120) - terrainHeightAt(t, 1700, 120) - 10) < 0.01, 'node drag does not move its vertex');
assert.ok(Math.abs(terrainHeightAt(dragged.terrain, 1710, 120) - terrainHeightAt(t, 1710, 120)) < 0.01, 'node drag bleeds to the next vertex');

const whole = build(patch(() => 10));
for (const [dx, dy] of [[0, 0], [10, 0], [-20, 0], [0, 20], [20, 20]]) {
  assert.ok(Math.abs(terrainHeightAt(whole.terrain, 1700 + dx, 120 + dy) - terrainHeightAt(t, 1700 + dx, 120 + dy) - 10) < 0.01, 'patch plateau');
}
assert.ok(Math.abs(terrainHeightAt(whole.terrain, 1730, 120) - terrainHeightAt(t, 1730, 120)) < 0.01, 'patch bleeds past its edge');

// New-style editor offsets move exactly one rendered vertex, even inside the
// road corridor, and survive a full rebuild.
{
  const offsets: Array<[number, number, number]> = [[1700, 0, 10]];
  const shifted = generateCustomTrack(
    { points: pts, scale, halfWidth: 3.8, terrainDem: { ...dem, cells: cells.map((c) => [...c]) }, terrainOffsets: offsets } as any,
    { name: 'dem', seed: 7, customId: 'dem' },
  );
  assert.ok(Math.abs(terrainHeightAt(shifted.terrain, 1700, 0) - terrainHeightAt(t, 1700, 0) - 10) < 0.01,
    'editor vertex offset did not move the road vertex');
  assert.ok(Math.abs(terrainHeightAt(shifted.terrain, 1710, 0) - terrainHeightAt(t, 1710, 0)) < 0.01,
    'editor vertex offset bled to the next vertex');
  const idx = (Math.round((0 - shifted.terrain.y0) / shifted.terrain.cell) * shifted.terrain.cols
    + Math.round((1700 - shifted.terrain.x0) / shifted.terrain.cell));
  assert.ok(Math.abs(shifted.terrain.heights[idx] - t.heights[idx] - 10) < 0.01,
    'offset was lost on rebuild');
}

// A locally refined patch adds real sub-10 m geometry, not just coarse handles.
{
  const px = 1700;
  const py = 100;
  const heights = Array.from({ length: 36 }, (_, i) =>
    terrainHeightAt(t, px + (i % 6) * 2, py + Math.floor(i / 6) * 2) + (i === 14 ? 20 : 0));
  const p = { x0: px, y0: py, cell: 2, cols: 6, rows: 6, heights };
  const patched = generateCustomTrack(
    { points: pts, scale, halfWidth: 3.8, terrainDem: { ...dem, cells: cells.map((c) => [...c]) }, terrainPatches: [p] } as any,
    { name: 'dem', seed: 7, customId: 'dem' },
  );
  assert.ok(terrainHeightAt(patched.terrain, 1704, 104) - terrainHeightAt(t, 1704, 104) > 10,
    'fine patch height is not used by the surface query');
  assert.ok(Math.abs(terrainHeightAt(patched.terrain, 1700, 100) - t.heights[
    Math.round((100 - t.y0) / t.cell) * t.cols + Math.round((1700 - t.x0) / t.cell)]) < 0.01,
    'patch boundary must stay on the coarse surface');
}

// Old tracks with radius-blended extra nodes are migrated to vertex offsets.
{
  const legacyExtra = patch((i, j) => (i === 0 && j === 0 ? 10 : 0));
  const record: any = {
    points: pts, scale, halfWidth: 3.8, seed: 7,
    terrainDem: { ...dem, cells: cells.map((c) => [...c]), extra: legacyExtra },
  };
  bakeLegacyTerrainOffsets(record);
  assert.equal(record.terrainDem.extra.length, 0, 'legacy extra nodes were not cleared');
  assert.ok(record.terrainOffsets.length > 0, 'legacy nodes were not baked into offsets');
  const migrated = generateCustomTrack(
    { points: pts, scale, halfWidth: 3.8, terrainDem: record.terrainDem, terrainOffsets: record.terrainOffsets } as any,
    { name: 'dem', seed: 7, customId: 'dem' },
  );
  const legacy = build(legacyExtra);
  let diff = 0;
  for (let i = 0; i < migrated.terrain.heights.length; i++) {
    diff = Math.max(diff, Math.abs(migrated.terrain.heights[i] - legacy.terrain.heights[i]));
  }
  assert.ok(diff < 0.01, `migrated relief differs from the old track: ${diff}`);
}

// Points added without a height on a DEM stage take the DEM height.
const zero = pts.map((p, i) => (i % 3 === 0 ? { ...p, z: 0 } : p));
const lifted = liftUnsetPointHeights(zero, scale, { ...dem, x0: dem.x0 * scale, y0: dem.y0 * scale, cell: dem.cell * scale });
assert.ok(lifted.filter((p) => p.z === 0).length === 0, 'unset point heights were not lifted');

console.log('dem tests passed');
