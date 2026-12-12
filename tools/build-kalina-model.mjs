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
const glassTris = [];
const rearGlassTris = [];
const quarterGlassTris = [];
const headlightTris = [];
const taillightTris = [];
const tailAmberTris = [];
let removedWheels = 0, removedInterior = 0, removedAntenna = 0;

for (const list of componentTris.values()) {
  const b = componentBBox(list);
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, cz = (b.z0 + b.z1) / 2;
  const n = list.length;

  if (insideWheel(cx, cy, cz)) { removedWheels += n; continue; }
  if (cz > 392.5) { removedAntenna += n; continue; }
  // interior / headliner, not needed for the exterior shell
  if (n === 1508 || n === 894) { removedInterior += n; continue; }

  // windscreen (two glass layers)
  if ((n === 792 || n === 268) && b.y0 > -20 && b.y1 < 30 && b.z0 > 360) { glassTris.push(...list); continue; }
  // rear hatch glass
  if (n === 2488 && b.y0 < -40 && b.y1 < -35 && b.z0 > 365) { rearGlassTris.push(...list); continue; }
  // rear quarter windows
  if (n === 6124 && b.y0 < -70 && b.z0 > 360) { quarterGlassTris.push(...list); continue; }
  // headlight lenses
  if (n === 2934 && b.y0 > 55 && b.z0 > 345) { headlightTris.push(...list); continue; }
  // rear bumper: split off the two taillight lenses
  if (n === 3754 && b.y1 < -55 && b.z0 > 335) {
    for (const t of list) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < 3; k++) {
        const vi = stlIndex[t + k] * 3;
        x += stlVerts[vi]; y += stlVerts[vi + 1]; z += stlVerts[vi + 2];
      }
      x /= 3; y /= 3; z /= 3;
      if (Math.abs(x) > 14 && y < -69 && z > 348 && z < 362) taillightTris.push(t);
      else bodyTris.push(t);
    }
    continue;
  }
  // small amber lenses in the rear bumper
  if (n === 230 && b.y0 < -70 && b.z0 > 345) { tailAmberTris.push(...list); continue; }

  bodyTris.push(...list);
}
console.log(`source tris ${triCount}; body ${bodyTris.length / 3}; windscreen ${glassTris.length / 3}; rear glass ${rearGlassTris.length / 3}; headlights ${headlightTris.length / 3}`);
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
const glassGeo = await simplify(glassTris, 220, 'windscreen');
const rearGlassGeo = await simplify(rearGlassTris, 140, 'rear glass');
const quarterGlassGeo = await simplify(quarterGlassTris, 180, 'quarter glass');
const headlightGeo = await simplify(headlightTris, 260, 'headlights');
const taillightGeo = await simplify(taillightTris, 160, 'taillights');
const tailAmberGeo = await simplify(tailAmberTris, 50, 'tail amber');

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
  // side windows, with body-coloured A/B/C pillars between the x bands
  if (z > 0.86 && z < 1.38 && ay > 0.50 && Math.abs(ny) > 0.38) {
    if (x > -0.22 && x < 0.60) return 'glass';
    if (x > -0.84 && x < -0.38) return 'glass';
    if (x > -1.12 && x < -0.84) return 'glassRear';
  }
  // underbody / sills
  if (z < 0.11) return 'trim';
  return 'body';
}

addGeometry(bodyGeo, bodyColor);
addGeometry(glassGeo, () => 'glass');
addGeometry(rearGlassGeo, () => 'glassRear');
addGeometry(quarterGlassGeo, () => 'glassRear');
addGeometry(headlightGeo, () => 'lightFront');
addGeometry(taillightGeo, () => 'lightRear');
addGeometry(tailAmberGeo, () => 'amber');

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
    body: '#2f7fd6', secondary: '#1f2937', cabin: '#15191d', glass: '#8fbad6', glassRear: '#6fb4d1',
    trim: '#22272b', lightFront: '#fff2c8', lightRear: '#ff4a3a', amber: '#ffb54d', wheel: '#23282b', plate: '#d8dadc', accent: '#f2f2f2',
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
