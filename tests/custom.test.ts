import assert from 'node:assert/strict';
import {
  buildCustomRaw,
  generateCustomTrack,
  queryTrack,
  treesInRect,
  type CustomTrackPoint,
} from '../src/track';

const points: CustomTrackPoint[] = [
  { x: 100, y: 300, surface: 'gravel' },
  { x: 300, y: 220, surface: 'gravel' },
  { x: 520, y: 300, surface: 'tarmac' },
  { x: 740, y: 470, surface: 'tarmac' },
  { x: 980, y: 500, surface: 'gravel' },
  { x: 1200, y: 380, surface: 'gravel' },
  { x: 1430, y: 250, surface: 'tarmac' },
  { x: 1680, y: 300, surface: 'tarmac' },
];
const scale = 0.6;
const halfWidth = 3.8;
const input = { points, scale, halfWidth };
const options = { name: 'Тестовая гряда', seed: 1234567, customId: 'ctest1' };

const raw = buildCustomRaw(input);
assert.ok(raw, 'raw track should be generated');
assert.ok(raw.length > 900 && raw.length < 1300, `length ${raw.length}`);
assert.ok(raw.samples.length > 300, `samples ${raw.samples.length}`);
assert.ok(raw.samples.every((s) => Number.isFinite(s.x) && Number.isFinite(s.y)), 'NaN samples');
assert.ok(raw.samples.every((s) => Math.abs(Math.hypot(s.dirX, s.dirY) - 1) < 1e-6), 'bad directions');
assert.ok(raw.samples.every((s) => Number.isFinite(s.curvature)), 'bad curvature');
assert.ok(raw.surfaceRuns.length >= 3, `surface runs ${raw.surfaceRuns.length}`);
assert.ok(raw.samples.some((s) => s.surface === 'gravel'), 'no gravel');
assert.ok(raw.samples.some((s) => s.surface === 'tarmac'), 'no tarmac');

// Sample spacing should be close to the game-wide 3 m.
for (let i = 1; i < raw.samples.length; i++) {
  const gap = Math.hypot(raw.samples[i].x - raw.samples[i - 1].x, raw.samples[i].y - raw.samples[i - 1].y);
  assert.ok(Math.abs(gap - 3) < 0.4, `gap ${gap} at ${i}`);
}

const track = generateCustomTrack(input, options);
assert.equal(track.customId, 'ctest1');
assert.equal(track.seed, 1234567);
assert.equal(track.name, 'Тестовая гряда');
assert.equal(track.checkpoints.length, 2);
assert.ok(track.notes.length >= 2, `notes ${track.notes.length}`);
assert.ok(track.trees.length > 100, `trees ${track.trees.length}`);
assert.ok(track.finishS > track.startS);
assert.ok(track.samples.length === raw.samples.length);

const buf: typeof track.trees = [];
treesInRect(track, track.bbox.x0, track.bbox.y0, track.bbox.x1, track.bbox.y1, buf);
assert.equal(buf.length, track.trees.length, 'tree grid mismatch');

for (const tree of track.trees.slice(0, 300)) {
  const query = queryTrack(track, tree.x, tree.y);
  assert.ok(query.distance > query.sample.halfWidth + 2, `tree on road at s=${query.s}`);
}

// A straight reference line: distance should follow the calibrated scale.
const straight = generateCustomTrack(
  {
    points: [
      { x: 0, y: 0, surface: 'gravel' },
      { x: 1000, y: 0, surface: 'gravel' },
    ],
    scale: 0.5,
    halfWidth: 4,
  },
  { name: 'Прямая', seed: 77, customId: 'cstraight' },
);
assert.ok(Math.abs(straight.length - 500) < 6, `straight length ${straight.length}`);
assert.ok(straight.startS < 20 && straight.finishS > 480);

assert.equal(buildCustomRaw({ ...input, points: [] }), null);
assert.equal(buildCustomRaw({ ...input, points: [points[0]] }), null);
assert.equal(buildCustomRaw({ ...input, scale: 0 }), null);

console.log(
  `custom tests passed: ${raw.length.toFixed(0)} m, ${track.notes.length} notes, ${track.trees.length} trees`,
);
