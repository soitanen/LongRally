// Builds the game model.json from the supplied Lada Kalina STL.
// Usage: node tools/build-kalina-model.mjs [targetBodyTriangles]
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { SimplifyModifier } from 'three/addons/modifiers/SimplifyModifier.js';

const STL = path.join(process.env.USERPROFILE || '', 'Downloads', 'Lada_Kalita_Hetch_Rest_1k24.STL');
const OUT = path.join(process.cwd(), 'public', 'cars', 'lada-kalina-rally', 'model.json');
const TARGET_BODY = Math.max(300, Number(process.argv[2]) || 8000);

// STL -> game local: X forward, Y right, Z up, tyre contact at z=0.
const S = 0.023962;
const X0 = 1.203;
const Z0 = 331.93;
const gx = (ys) => (ys - X0) * S;
const gy = (xs) => xs * S;
const gz = (zs) => (zs - Z0) * S;

const raw = fs.readFileSync(STL);
const triCount = raw.readUInt32LE(80);

// --- parse and weld -------------------------------------------------------
const positions = [];
const indices = [];
const vertexMap = new Map();
const vid = (x, y, z) => {
  const k = `${x.toFixed(4)}|${y.toFixed(4)}|${z.toFixed(4)}`;
  let i = vertexMap.get(k);
  if (i === undefined) {
    i = positions.length / 3;
    positions.push(gx(y), gy(x), gz(z));
    vertexMap.set(k, i);
  }
  return i;
};
for (let i = 0; i < triCount; i++) {
  const o = 84 + i * 50;
  const v = [
    [raw.readFloatLE(o + 12), raw.readFloatLE(o + 16), raw.readFloatLE(o + 20)],
    [raw.readFloatLE(o + 24), raw.readFloatLE(o + 28), raw.readFloatLE(o + 32)],
    [raw.readFloatLE(o + 36), raw.readFloatLE(o + 40), raw.readFloatLE(o + 44)],
  ];
  // keep geometry in STL coordinates for component logic, convert later
  indices.push(vid(...v[0]), vid(...v[1]), vid(...v[2]));
}
// The vid() helper already converted positions to game coords; keep the STL
// vertex coordinates separately for component bboxes.
let stlVerts = [];
{
  const map = new Map();
  const arr = [];
  for (let i = 0; i < triCount; i++) {
    const o = 84 + i * 50;
    for (const off of [12, 24, 36]) {
      const x = raw.readFloatLE(o + off), y = raw.readFloatLE(o + off + 4), z = raw.readFloatLE(o + off + 8);
      const k = `${x.toFixed(4)}|${y.toFixed(4)}|${z.toFixed(4)}`;
      let idx = map.get(k);
      if (idx === undefined) { idx = arr.length / 3; arr.push(x, y, z); map.set(k, idx); }
    }
  }
  stlVerts = arr;
}
// Note: positions[] and stlVerts[] use the same vertex ordering because both
// are built in triangle order with the same quantisation key.
const stlIndex = indices;

// --- connected components -------------------------------------------------
const parent = new Int32Array(positions.length / 3);
for (let i = 0; i < parent.length; i++) parent[i] = i;
function find(a) { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; }
function union(a, b) { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; }
for (let i = 0; i < stlIndex.length; i += 3) {
  union(stlIndex[i], stlIndex[i + 1]);
  union(stlIndex[i + 1], stlIndex[i + 2]);
}
const componentTris = new Map();
for (let i = 0; i < stlIndex.length; i += 3) {
  const r = find(stlIndex[i]);
  let list = componentTris.get(r);
  if (!list) { list = []; componentTris.set(r, list); }
  list.push(i);
}

const wheelBoxes = [
  { x0: 25, x1: 34.5, y0: 37, y1: 60, z0: 330, z1: 355 },
  { x0: -34.5, x1: -25, y0: 37, y1: 60, z0: 330, z1: 355 },
  { x0: 25, x1: 34.5, y0: -66, y1: -42, z0: 330, z1: 355 },
  { x0: -34.5, x1: -25, y0: -66, y1: -42, z0: 330, z1: 355 },
];
const insideWheel = (x, y, z) => wheelBoxes.some((b) => x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1 && z > b.z0 && z < b.z1);

function componentBBox(list) {
  let x0 = 1e30, y0 = 1e30, z0 = 1e30, x1 = -1e30, y1 = -1e30, z1 = -1e30;
  for (const i of list) {
    for (let k = 0; k < 3; k++) {
      const vi = stlIndex[i + k] * 3;
      const x = stlVerts[vi], y = stlVerts[vi + 1], z = stlVerts[vi + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
  }
  return { x0, y0, z0, x1, y1, z1, sx: x1 - x0, sy: y1 - y0, sz: z1 - z0 };
}

const bodyTris = [];
const headlightTris = [];
const taillightTris = [];
const tailAmberTris = [];
const trimDetailTris = [];
let removedWheels = 0, removedInterior = 0, removedAntenna = 0;

for (const list of componentTris.values()) {
  const b = componentBBox(list);
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, cz = (b.z0 + b.z1) / 2;
  const n = list.length;

  if (insideWheel(cx, cy, cz)) { removedWheels += n; continue; }
  if (cz > 392.5) { removedAntenna += n; continue; }
  // interior / headliner, not needed for the exterior shell
  if (n === 1508 || n === 894) { removedInterior += n; continue; }

  // headlight lenses
  if (n === 2934 && b.y0 > 55 && b.z0 > 345) { headlightTris.push(...list); continue; }
  // vertical taillights on the rear pillars
  if (n === 6124 && b.y0 < -70 && b.z0 > 355) { taillightTris.push(...list); continue; }
  // small amber lenses low in the rear bumper
  if (n === 230 && b.y0 < -70 && b.z0 > 345) { tailAmberTris.push(...list); continue; }
  // black mirrors and door handles
  if (n === 4050 && b.y0 > 15 && b.y1 < 32 && b.z0 > 360) { trimDetailTris.push(...list); continue; }
  if (n === 2200 && b.z0 > 355 && b.z1 < 370) { trimDetailTris.push(...list); continue; }

  bodyTris.push(...list);
}
console.log(`source tris ${triCount}; body ${bodyTris.length}; headlights ${headlightTris.length}; trim details ${trimDetailTris.length}`);
console.log(`removed wheels ${removedWheels / 3}, interior ${removedInterior / 3}, antenna ${removedAntenna / 3}`);

// --- simplification -------------------------------------------------------
const modifier = new SimplifyModifier();

function buildGeometry(triList) {
  const pos = [];
  const idx = [];
  const map = new Map();
  const add = (vi) => {
    let i = map.get(vi);
    if (i === undefined) {
      i = pos.length / 3;
      pos.push(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]);
      map.set(vi, i);
    }
    return i;
  };
  for (const t of triList) {
    idx.push(add(stlIndex[t]), add(stlIndex[t + 1]), add(stlIndex[t + 2]));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

async function simplify(triList, targetTris, label) {
  let g = buildGeometry(triList);
  const v = g.getAttribute('position').count;
  const t = g.getIndex().count / 3;
  if (targetTris < t && v > 4) {
    const remove = Math.max(1, Math.floor(v * (1 - targetTris / t)));
    g = await modifier.modify(g, remove);
    const st = g.getIndex().count / 3;
    console.log(`${label}: ${t} -> ${st} tris`);
  } else {
    console.log(`${label}: ${t} tris (kept)`);
  }
  return g;
}

const bodyGeo = await simplify(bodyTris, TARGET_BODY, 'body');
const headlightGeo = await simplify(headlightTris, 260, 'headlights');
const taillightGeo = await simplify(taillightTris, 220, 'taillights');
const tailAmberGeo = await simplify(tailAmberTris, 50, 'tail amber');
const trimDetailGeo = await simplify(trimDetailTris, 180, 'trim details');

// --- classify and group ---------------------------------------------------
const groups = new Map();
function group(color) {
  let g = groups.get(color);
  if (!g) { g = { vertices: [], triangles: [], map: new Map() }; groups.set(color, g); }
  return g;
}
const center = new THREE.Vector3(0, 0, 0.72);
const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3(), cen = new THREE.Vector3();

function addGeometry(geo, colorFn) {
  const p = geo.getAttribute('position');
  const idx = geo.getIndex();
  for (let i = 0; i < idx.count; i += 3) {
    a.fromBufferAttribute(p, idx.getX(i)); b.fromBufferAttribute(p, idx.getX(i + 1)); c.fromBufferAttribute(p, idx.getX(i + 2));
    ab.subVectors(b, a); ac.subVectors(c, a); n.crossVectors(ab, ac);
    if (n.lengthSq() < 1e-12) continue;
    n.normalize();
    cen.copy(a).add(b).add(c).multiplyScalar(1 / 3);
    if (n.dot(cen.clone().sub(center)) < 0) n.negate();
    const color = colorFn(cen.x, cen.y, cen.z, n.x, n.y, n.z);
    const g = group(color);
    const tri = [];
    for (const v of [a, b, c]) {
      const key = `${v.x.toFixed(3)}|${v.y.toFixed(3)}|${v.z.toFixed(3)}`;
      let idx = g.map.get(key);
      if (idx === undefined) {
        idx = g.vertices.length;
        g.vertices.push({ x: +v.x.toFixed(3), y: +v.y.toFixed(3), z: +v.z.toFixed(3) });
        g.map.set(key, idx);
      }
      tri.push(idx);
    }
    if (tri[0] !== tri[1] && tri[1] !== tri[2] && tri[0] !== tri[2]) g.triangles.push(tri);
  }
}

function bodyColor(x, y, z, nx, ny, nz) {
  const ay = Math.abs(y);
  // the roof itself is always body colour
  if (z > 1.33) return 'body';
  // windscreen: the front upper body panel between cowl and roof
  if (x > 0.08 && x < 0.98 && z > 0.95 && z < 1.33 && ay < 0.68) return 'glass';
  // rear hatch glass: rear/up-facing panel between spoiler and hatch panel
  if (x > -1.76 && x < -0.95 && z > 0.87 && z < 1.34 && ay < 0.58 && nx < -0.20) return 'glassRear';
  // front lower air intake
  if (x > 1.60 && z > 0.20 && z < 0.37 && ay < 0.46 && nx > 0.15) return 'trim';
  // underbody / sills
  if (z < 0.11) return 'trim';
  return 'body';
}

addGeometry(bodyGeo, bodyColor);
addGeometry(headlightGeo, () => 'lightFront');
addGeometry(taillightGeo, () => 'lightRear');
addGeometry(tailAmberGeo, () => 'amber');
addGeometry(trimDetailGeo, () => 'trim');

const parts = [];
for (const [color, g] of groups) {
  if (g.triangles.length) parts.push({ name: `hull-${color}`, type: 'mesh', vertices: g.vertices, triangles: g.triangles, color });
}

// --- overlays for details the simplified shell cannot carry ---------------
function quad(name, color, p0, p1, p2, p3) {
  parts.push({ name, type: 'quad', points: [p0, p1, p2, p3].map((p) => ({ x: p[0], y: p[1], z: p[2] })), color, doubleSided: true });
}
function tri(name, color, p0, p1, p2) {
  parts.push({ name, type: 'tri', points: [p0, p1, p2].map((p) => ({ x: p[0], y: p[1], z: p[2] })), color, doubleSided: true });
}
// Black window pillars and rubber seals. These overlay the simplified shell so
// the glass/body boundary stays clean.
for (const s of [-1, 1]) {
  const suf = s < 0 ? 'l' : 'r';
  // A-pillar
  quad(`a-pillar-${suf}`, 'trim',
    [0.66, s * 0.822, 0.855], [0.58, s * 0.822, 0.855],
    [0.06, s * 0.672, 1.352], [0.14, s * 0.672, 1.352]);
  // B-pillar
  quad(`b-pillar-${suf}`, 'trim',
    [-0.27, s * 0.817, 0.855], [-0.33, s * 0.817, 0.855],
    [-0.33, s * 0.667, 1.352], [-0.27, s * 0.667, 1.352]);
  // C-pillar
  quad(`c-pillar-${suf}`, 'trim',
    [-0.84, s * 0.800, 0.855], [-0.92, s * 0.800, 0.855],
    [-0.92, s * 0.660, 1.352], [-0.84, s * 0.660, 1.352]);
  // beltline rubber seal
  quad(`belt-seal-${suf}`, 'trim',
    [0.66, s * 0.824, 0.850], [-0.96, s * 0.802, 0.850],
    [-0.96, s * 0.802, 0.878], [0.66, s * 0.824, 0.878]);
  // side glass overlays, slightly proud of the shell
  quad(`door-glass-front-${suf}`, 'glass',
    [0.65, s * 0.820, 0.862], [-0.27, s * 0.820, 0.862],
    [-0.27, s * 0.670, 1.320], [0.11, s * 0.670, 1.320]);
  quad(`door-glass-rear-${suf}`, 'glass',
    [-0.33, s * 0.820, 0.862], [-0.86, s * 0.820, 0.862],
    [-0.90, s * 0.670, 1.320], [-0.33, s * 0.670, 1.320]);
  tri(`quarter-glass-${suf}`, 'glassRear',
    [-0.95, s * 0.820, 0.862], [-1.14, s * 0.810, 0.862],
    [-1.08, s * 0.700, 1.120]);
}
// front grille / badge / plate
quad('grille', 'trim', [1.842, -0.31, 0.48], [1.842, 0.31, 0.48], [1.842, 0.31, 0.59], [1.842, -0.31, 0.59]);
quad('badge-front', 'plate', [1.844, -0.06, 0.51], [1.844, 0.06, 0.51], [1.844, 0.06, 0.56], [1.844, -0.06, 0.56]);
quad('plate-front', 'plate', [1.875, -0.22, 0.28], [1.875, 0.22, 0.28], [1.875, 0.22, 0.40], [1.875, -0.22, 0.40]);
quad('fog-l', 'lightFront', [1.86, -0.64, 0.29], [1.86, -0.50, 0.29], [1.86, -0.50, 0.36], [1.86, -0.64, 0.36]);
quad('fog-r', 'lightFront', [1.86, 0.50, 0.29], [1.86, 0.64, 0.29], [1.86, 0.64, 0.36], [1.86, 0.50, 0.36]);
quad('signal-l', 'amber', [1.845, -0.64, 0.43], [1.845, -0.34, 0.43], [1.845, -0.34, 0.49], [1.845, -0.64, 0.49]);
quad('signal-r', 'amber', [1.845, 0.34, 0.43], [1.845, 0.64, 0.43], [1.845, 0.64, 0.49], [1.845, 0.34, 0.49]);
// rear plate / badge
quad('plate-rear', 'plate', [-1.885, -0.22, 0.30], [-1.885, 0.22, 0.30], [-1.885, 0.22, 0.42], [-1.885, -0.22, 0.42]);
quad('badge-rear', 'plate', [-1.88, -0.06, 0.48], [-1.88, 0.06, 0.48], [-1.88, 0.06, 0.53], [-1.88, -0.06, 0.53]);
parts.push({ name: 'antenna', type: 'box', center: { x: -0.22, y: 0, z: 1.44 }, size: { x: 0.018, y: 0.018, z: 0.16 }, color: 'trim' });

const model = {
  version: 1,
  name: 'Lada Kalina Hatch (low-poly)',
  style: 'boxy-pixel-3d',
  dimensions: { length: 3.86, width: 1.68, height: 1.44, wheelbase: 2.47, trackFront: 1.55, trackRear: 1.55, rideHeight: 0.16 },
  colors: {
    body: '#2f7fd6', secondary: '#1f2937', cabin: '#15191d', glass: '#7aa6bf', glassRear: '#5f8fa8',
    trim: '#22272b', lightFront: '#e9f4ff', lightRear: '#ff4a3a', amber: '#ffb54d', wheel: '#23282b', plate: '#d8dadc', accent: '#f2f2f2',
  },
  wheels: { radius: 0.2726, width: 0.18, frontAxleX: 1.15, rearAxleX: -1.32, yOffset: 0.714, segments: 12, color: 'wheel' },
  parts,
};

let bodyTrisOut = 0;
for (const p of parts) if (p.type === 'mesh') bodyTrisOut += p.triangles.length;
console.log(`body mesh triangles ${bodyTrisOut}, parts ${parts.length}`);
console.log('groups:', [...groups].map(([k, v]) => `${k}:${v.triangles.length}`).join(', '));
fs.writeFileSync(OUT, JSON.stringify(model) + '\n', 'utf8');
console.log('wrote', OUT);
