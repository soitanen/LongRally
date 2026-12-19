import assert from 'node:assert/strict';
import { generateTrack, hasSelfIntersection, queryTrack, surfaceAt, treesInRect } from '../src/track';

const seeds = [1, 2, 3, 7, 11, 42, 99, 123, 777, 2026, 31337, 65535];
let totalNotes = 0;
let minNotes = Infinity;
let maxNotes = 0;

for (const seed of seeds) {
  const track = generateTrack(seed);
  const { samples, length, notes, bbox } = track;

  assert.ok(length > 5500 && length < 8500, `seed ${seed}: length ${length}`);
  assert.ok(samples.length > 1800, `seed ${seed}: not enough samples`);
  assert.ok(samples.every((s) => Number.isFinite(s.x) && Number.isFinite(s.y)), `seed ${seed}: NaN samples`);
  assert.ok(bbox.x1 - bbox.x0 < 8000 && bbox.y1 - bbox.y0 < 8000, `seed ${seed}: bbox too big`);
  assert.ok(track.samples.some((s) => s.surface === 'gravel'), `seed ${seed}: no gravel`);
  assert.ok(track.samples.some((s) => s.surface === 'tarmac'), `seed ${seed}: no tarmac`);
  assert.ok(track.trees.length > 1500, `seed ${seed}: too few trees (${track.trees.length})`);
  assert.ok(notes.length >= 18, `seed ${seed}: too few pace notes (${notes.length})`);
  assert.ok(notes.every((n) => n.severity >= 1 && n.severity <= 9), `seed ${seed}: bad severity`);
  assert.ok(notes.every((n, i) => i === 0 || n.s > notes[i - 1].s), `seed ${seed}: notes not sorted`);
  assert.ok(notes.some((n) => n.severity >= 7), `seed ${seed}: stage has no tight corners`);
  assert.equal(hasSelfIntersection(samples), false, `seed ${seed}: stage crosses itself`);
  assert.ok(notes.some((n) => n.severity === 9), `seed ${seed}: stage has no category-9 hairpin`);
  // Real rally roads rarely have straights over 300 m; gentle flat-out bends
  // (radius > 300 m) count as straight too.
  let straightRun = 0;
  let maxStraight = 0;
  for (const s of samples) {
    if (Math.abs(s.curvature) <= 1 / 300) {
      straightRun += 3;
      maxStraight = Math.max(maxStraight, straightRun);
    } else {
      straightRun = 0;
    }
  }
  assert.ok(maxStraight <= 300, `seed ${seed}: straight run ${maxStraight} m exceeds 300 m`);

  // The nearest-point query must resolve points sampled from the line itself.
  for (let i = 50; i < samples.length - 50; i += 137) {
    const sample = samples[i];
    const query = queryTrack(track, sample.x + sample.nx * 1.3, sample.y + sample.ny * 1.3, i);
    assert.ok(Math.abs(query.index - i) <= 2, `seed ${seed}: query index ${query.index} vs ${i}`);
    assert.ok(Math.abs(query.lateral - 1.3) < 0.35, `seed ${seed}: lateral ${query.lateral}`);
  }

  const info = surfaceAt(track, {
    index: 200,
    s: samples[200].s,
    lateral: 0,
    distance: 0,
    sample: samples[200],
  });
  assert.ok(info.onRoad, `seed ${seed}: centre of road not on road`);

  const treeBuf: ReturnType<typeof treesInRect> = [];
  treesInRect(track, bbox.x0, bbox.y0, bbox.x1, bbox.y1, treeBuf);
  assert.equal(treeBuf.length, track.trees.length, `seed ${seed}: tree grid mismatch`);

  // Trees must never sit on the road.
  for (const tree of track.trees.slice(0, 400)) {
    const q = queryTrack(track, tree.x, tree.y);
    assert.ok(q.distance > q.sample.halfWidth + 2, `seed ${seed}: tree on road at s=${q.s}`);
  }

  totalNotes += notes.length;
  minNotes = Math.min(minNotes, notes.length);
  maxNotes = Math.max(maxNotes, notes.length);
  console.log(
    `seed ${seed}: ${(length / 1000).toFixed(2)} km, ${notes.length} notes, ` +
      `${track.trees.length} trees, bbox ${((bbox.x1 - bbox.x0) / 1000).toFixed(1)}×${((bbox.y1 - bbox.y0) / 1000).toFixed(1)} km`,
  );
}

console.log(`track tests passed: ${mean(totalNotes / seeds.length)} notes on average (${minNotes}..${maxNotes})`);

function mean(v: number): string {
  return v.toFixed(1);
}
