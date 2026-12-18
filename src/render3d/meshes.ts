import * as THREE from 'three';
import { sampleAtS, type Track } from '../track';

/** World (x, height, y) mapping: game X is forward, game Z is up, game Y is screen-right. */
export function v(x: number, z: number, y: number): THREE.Vector3 {
  return new THREE.Vector3(x, z, y);
}

function hash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function buildTerrainMesh(track: Track): THREE.Mesh {
  const t = track.terrain;
  const cols = t.cols;
  const rows = t.rows;
  const count = cols * rows;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const color = new THREE.Color();

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const x = t.x0 + c * t.cell;
      const y = t.y0 + r * t.cell;
      const h = t.heights[i] ?? 0;
      positions[i * 3] = x;
      positions[i * 3 + 1] = h;
      positions[i * 3 + 2] = y;
      const n = hash(x * 0.07, y * 0.07);
      const n2 = hash(x * 0.31, y * 0.31);
      color.setHSL(0.26 + n * 0.03, 0.34 + n2 * 0.12, 0.20 + n * 0.05 + n2 * 0.03);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      // Winding is reversed because threeZ = gameY (not -gameY).
      indices.push(a, d, b, b, d, e);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

const _tnA = new THREE.Vector3();
const _tnB = new THREE.Vector3();
const _tnC = new THREE.Vector3();
const _tnCB = new THREE.Vector3();
const _tnAB = new THREE.Vector3();

/**
 * Editor: after `track.terrain.heights` was patched in place (a relief node
 * was dragged) update only the affected part of the terrain mesh: positions
 * of the cells in the rectangle plus normals of the vertices around them.
 * Normals use the same formula and accumulation order as three's
 * computeVertexNormals, so the patched mesh is identical to a fresh build.
 */
export function updateTerrainRegionMesh(
  mesh: THREE.Mesh,
  track: Track,
  cMin: number,
  cMax: number,
  rMin: number,
  rMax: number,
): void {
  const t = track.terrain;
  const cols = t.cols;
  const rows = t.rows;
  const geo = mesh.geometry as THREE.BufferGeometry;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const pa = pos.array as Float32Array;
  const na = nrm.array as Float32Array;
  const c0 = Math.max(0, Math.min(cols - 1, cMin));
  const c1 = Math.max(0, Math.min(cols - 1, cMax));
  const r0 = Math.max(0, Math.min(rows - 1, rMin));
  const r1 = Math.max(0, Math.min(rows - 1, rMax));
  if (c0 > c1 || r0 > r1) return;

  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const i = (r * cols + c) * 3;
      pa[i] = t.x0 + c * t.cell;
      pa[i + 1] = t.heights[r * cols + c] ?? 0;
      pa[i + 2] = t.y0 + r * t.cell;
    }
  }

  // A vertex normal depends on the faces around it, so one extra ring of
  // vertices has to be refreshed as well. The accumulation mirrors three's
  // computeVertexNormals step by step (same face order, the running sum is
  // rounded to float32 by the normal attribute after every face), so the
  // result is bit-identical to a fresh build.
  const nc0 = Math.max(0, c0 - 1);
  const nc1 = Math.min(cols - 1, c1 + 1);
  const nr0 = Math.max(0, r0 - 1);
  const nr1 = Math.min(rows - 1, r1 + 1);
  for (let r = nr0; r <= nr1; r++) {
    for (let c = nc0; c <= nc1; c++) {
      const vi = r * cols + c;
      na[vi * 3] = 0;
      na[vi * 3 + 1] = 0;
      na[vi * 3 + 2] = 0;
      for (let qr = Math.max(0, r - 1); qr <= Math.min(rows - 2, r); qr++) {
        for (let qc = Math.max(0, c - 1); qc <= Math.min(cols - 2, c); qc++) {
          const a = qr * cols + qc;
          const b = a + 1;
          const d = a + cols;
          const e = d + 1;
          for (let half = 0; half < 2; half++) {
            // Same two triangles and the same winding as buildTerrainMesh:
            // indices.push(a, d, b, b, d, e).
            const i0 = half === 0 ? a : b;
            const i1 = d;
            const i2 = half === 0 ? b : e;
            if (i0 !== vi && i1 !== vi && i2 !== vi) continue;
            _tnA.fromArray(pa, i0 * 3);
            _tnB.fromArray(pa, i1 * 3);
            _tnC.fromArray(pa, i2 * 3);
            _tnCB.subVectors(_tnC, _tnB);
            _tnAB.subVectors(_tnA, _tnB);
            _tnCB.cross(_tnAB);
            na[vi * 3] += _tnCB.x;
            na[vi * 3 + 1] += _tnCB.y;
            na[vi * 3 + 2] += _tnCB.z;
          }
        }
      }
      const nx = na[vi * 3];
      const ny = na[vi * 3 + 1];
      const nz = na[vi * 3 + 2];
      const s = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
      na[vi * 3] *= s;
      na[vi * 3 + 1] *= s;
      na[vi * 3 + 2] *= s;
    }
  }
  pos.needsUpdate = true;
  nrm.needsUpdate = true;
  // Only the patched vertices may have moved out of the bounding sphere; grow
  // it instead of recomputing over the whole grid (raycast/frustum culling).
  const sphere = geo.boundingSphere;
  if (sphere) {
    let radius = sphere.radius;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const i = (r * cols + c) * 3;
        const dx = pa[i] - sphere.center.x;
        const dy = pa[i + 1] - sphere.center.y;
        const dz = pa[i + 2] - sphere.center.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > radius) radius = d;
      }
    }
    sphere.radius = radius;
  }
}

/** Road vertex positions: two edge points per sample, always just above the terrain. */
function writeRoadPositions(track: Track, positions: Float32Array, from = 0, to = track.samples.length - 1): void {
  const samples = track.samples;
  for (let i = from; i <= to; i++) {
    const s = samples[i];
    for (let side = 0; side < 2; side++) {
      const sign = side === 0 ? 1 : -1;
      const j = (i * 2 + side) * 3;
      const vx = s.x + s.nx * s.halfWidth * sign;
      const vy = s.y + s.ny * s.halfWidth * sign;
      // The road must always sit above the terrain triangle under it, otherwise
      // terrain pokes through the tarmac at cell corners.
      const ground = terrainHeightAt(track, vx, vy);
      positions[j] = vx;
      positions[j + 1] = Math.max((s.z ?? 0) + 0.045, ground + 0.04);
      positions[j + 2] = vy;
    }
  }
}

export function buildRoadMesh(track: Track): THREE.Mesh {
  const samples = track.samples;
  const n = samples.length;
  const positions = new Float32Array(n * 2 * 3);
  const colors = new Float32Array(n * 2 * 3);
  const color = new THREE.Color();

  for (let i = 0; i < n; i++) {
    const s = samples[i];
    for (let side = 0; side < 2; side++) {
      const j = (i * 2 + side) * 3;
      if (s.surface === 'tarmac') color.setRGB(0.18, 0.18, 0.19);
      else color.setRGB(0.42 + (i % 3) * 0.02, 0.36, 0.24);
      colors[j] = color.r;
      colors[j + 1] = color.g;
      colors[j + 2] = color.b;
    }
  }
  writeRoadPositions(track, positions);

  const indices: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  return new THREE.Mesh(geo, mat);
}

/** Editor: refresh the road where the terrain below it changed in place. */
export function updateRoadMesh(
  mesh: THREE.Mesh,
  track: Track,
  cMin: number,
  cMax: number,
  rMin: number,
  rMax: number,
): void {
  const t = track.terrain;
  const samples = track.samples;
  const n = samples.length;
  if (n < 2) return;
  const geo = mesh.geometry as THREE.BufferGeometry;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const pa = pos.array as Float32Array;
  const na = nrm.array as Float32Array;
  // Same pad as the editor uses when it re-lays the road on the new heights.
  const pad = 24;
  const wx0 = t.x0 + cMin * t.cell - pad;
  const wx1 = t.x0 + cMax * t.cell + pad;
  const wy0 = t.y0 + rMin * t.cell - pad;
  const wy1 = t.y0 + rMax * t.cell + pad;
  let s0 = n;
  let s1 = -1;
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    if (s.x >= wx0 && s.x <= wx1 && s.y >= wy0 && s.y <= wy1) {
      if (i < s0) s0 = i;
      if (i > s1) s1 = i;
    }
  }
  if (s1 < s0) return;
  writeRoadPositions(track, pa, s0, s1);
  // Normals of the vertices around the changed samples, mirroring three's
  // computeVertexNormals (same triangle order, float32 rounding per face).
  const v0 = Math.max(0, (s0 - 1) * 2);
  const v1 = Math.min(n * 2 - 1, (s1 + 1) * 2 + 1);
  for (let v = v0; v <= v1; v++) {
    na[v * 3] = 0;
    na[v * 3 + 1] = 0;
    na[v * 3 + 2] = 0;
    const si = v >> 1;
    for (let j = Math.max(0, si - 1); j <= Math.min(n - 2, si); j++) {
      const a = j * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      for (let half = 0; half < 2; half++) {
        // Same two triangles and winding as buildRoadMesh: (a, c, b), (b, c, d).
        const i0 = half === 0 ? a : b;
        const i1 = c;
        const i2 = half === 0 ? b : d;
        if (i0 !== v && i1 !== v && i2 !== v) continue;
        _tnA.fromArray(pa, i0 * 3);
        _tnB.fromArray(pa, i1 * 3);
        _tnC.fromArray(pa, i2 * 3);
        _tnCB.subVectors(_tnC, _tnB);
        _tnAB.subVectors(_tnA, _tnB);
        _tnCB.cross(_tnAB);
        na[v * 3] += _tnCB.x;
        na[v * 3 + 1] += _tnCB.y;
        na[v * 3 + 2] += _tnCB.z;
      }
    }
    const nx = na[v * 3];
    const ny = na[v * 3 + 1];
    const nz = na[v * 3 + 2];
    const scale = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    na[v * 3] *= scale;
    na[v * 3 + 1] *= scale;
    na[v * 3 + 2] *= scale;
  }
  pos.needsUpdate = true;
  nrm.needsUpdate = true;
  const sphere = geo.boundingSphere;
  if (sphere) {
    let radius = sphere.radius;
    for (let v = v0; v <= v1; v++) {
      const dx = pa[v * 3] - sphere.center.x;
      const dy = pa[v * 3 + 1] - sphere.center.y;
      const dz = pa[v * 3 + 2] - sphere.center.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > radius) radius = d;
    }
    sphere.radius = radius;
  }
}

/** Line grid following the terrain heights, for the editor's raw-relief view. */
export function buildTerrainWire(track: Track): THREE.LineSegments {
  const t = track.terrain;
  const step = Math.max(1, Math.floor(40 / t.cell));
  const positions: number[] = [];
  const at = (c: number, r: number) => {
    const x = t.x0 + c * t.cell;
    const y = t.y0 + r * t.cell;
    const h = t.heights[Math.min(t.rows - 1, r) * t.cols + Math.min(t.cols - 1, c)] ?? 0;
    return [x, h + 0.06, y] as const;
  };
  for (let r = 0; r < t.rows; r += step) {
    for (let c = 0; c < t.cols - 1; c++) {
      const a = at(c, r);
      const b = at(c + 1, r);
      positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
  }
  for (let c = 0; c < t.cols; c += step) {
    for (let r = 0; r < t.rows - 1; r++) {
      const a = at(c, r);
      const b = at(c, r + 1);
      positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x102010, transparent: true, opacity: 0.55 }));
  lines.visible = false;
  return lines;
}

export function buildTrees(track: Track): THREE.Group {
  const group = new THREE.Group();
  const trees = track.trees;
  if (!trees.length) return group;

  const trunkGeo = new THREE.CylinderGeometry(0.12, 0.18, 1, 5);
  const crownGeo = new THREE.ConeGeometry(1, 1, 6);
  const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6b4a2f });
  const crownMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
  const crowns = new THREE.InstancedMesh(crownGeo, crownMat, trees.length);
  crowns.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(trees.length * 3), 3);

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const color = new THREE.Color();

  for (let i = 0; i < trees.length; i++) {
    const t = trees[i];
    const x = t.x;
    const y = t.y;
    const h = terrainHeightAt(track, x, y);
    const r = Math.max(0.6, t.r);
    const trunkH = r * 1.4;
    const crownH = r * 2.8;

    pos.set(x, h + trunkH * 0.5, y);
    scale.set(1, trunkH, 1);
    m.compose(pos, q, scale);
    trunks.setMatrixAt(i, m);

    pos.set(x, h + trunkH + crownH * 0.42, y);
    scale.set(r * 0.9, crownH, r * 0.9);
    m.compose(pos, q, scale);
    crowns.setMatrixAt(i, m);

    if (t.kind === 0) color.setHSL(0.30, 0.42, 0.16 + t.tone * 0.08);
    else color.setHSL(0.22, 0.38, 0.18 + t.tone * 0.08);
    crowns.setColorAt(i, color);
  }

  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;
  if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
  group.add(trunks, crowns);
  return group;
}

export function buildProps(track: Track): THREE.Group {
  const group = new THREE.Group();
  const props = track.props;
  if (!props.length) return group;

  const rockGeo = new THREE.DodecahedronGeometry(0.6, 0);
  const bushGeo = new THREE.SphereGeometry(0.5, 6, 4);
  const poleGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 5);
  const rockMat = new THREE.MeshLambertMaterial({ color: 0x8a8a82 });
  const bushMat = new THREE.MeshLambertMaterial({ color: 0x3f5a2a });
  const poleMat = new THREE.MeshLambertMaterial({ color: 0x8a7a5a });

  const rocks = props.filter((p) => p.kind === 'rock');
  const bushes = props.filter((p) => p.kind === 'bush');
  const poles = props.filter((p) => p.kind === 'pole');

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, items: typeof props, kind: string) => {
    if (!items.length) return;
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const pos = new THREE.Vector3();
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      const h = terrainHeightAt(track, p.x, p.y);
      if (kind === 'pole') {
        pos.set(p.x, h + p.size * 0.5, p.y);
        scale.set(1, p.size, 1);
      } else {
        pos.set(p.x, h + p.size * 0.35, p.y);
        scale.set(p.size, p.size * 0.7, p.size);
      }
      m.compose(pos, q, scale);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
  };

  add(rockGeo, rockMat, rocks, 'rock');
  add(bushGeo, bushMat, bushes, 'bush');
  add(poleGeo, poleMat, poles, 'pole');

  // Hand-placed objects: village houses, spectators, parked cars.
  const houses = props.filter((p) => p.kind === 'house');
  if (houses.length) {
    const body = new THREE.InstancedMesh(
      new THREE.BoxGeometry(6, 4, 5),
      new THREE.MeshLambertMaterial({ color: 0xd9c9a8 }),
      houses.length,
    );
    const roofGeo = new THREE.ConeGeometry(4.7, 2.6, 4);
    // A 4-sided cone starts with corners on the axes; rotate it so its faces
    // line up with the house walls instead of sitting diagonally.
    roofGeo.rotateY(Math.PI / 4);
    const roof = new THREE.InstancedMesh(
      roofGeo,
      new THREE.MeshLambertMaterial({ color: 0x8a3f32 }),
      houses.length,
    );
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const pos = new THREE.Vector3();
    for (let i = 0; i < houses.length; i++) {
      const p = houses[i];
      const h = terrainHeightAt(track, p.x, p.y);
      const s = Math.max(0.5, p.size);
      const sx = s * (p.scaleX ?? 1), sy = s * (p.scaleY ?? 1), sz = s * (p.scaleZ ?? 1);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -(p.heading ?? 0));
      pos.set(p.x, h + 2 * sy, p.y);
      scale.set(sx, sy, sz);
      m.compose(pos, q, scale);
      body.setMatrixAt(i, m);
      pos.set(p.x, h + 4 * sy + 1.3 * sy, p.y);
      scale.set(sx, sy, sz);
      m.compose(pos, q, scale);
      roof.setMatrixAt(i, m);
    }
    body.instanceMatrix.needsUpdate = true;
    roof.instanceMatrix.needsUpdate = true;
    body.castShadow = true;
    const houseIndices = houses.map((p) => props.indexOf(p));
    body.userData.propIndices = houseIndices;
    roof.userData.propIndices = houseIndices;
    group.add(body, roof);
  }

  const spectators = props.filter((p) => p.kind === 'spectator');
  if (spectators.length) {
    const mesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.22, 0.3, 1.7, 5),
      new THREE.MeshLambertMaterial({ color: 0xe0b060 }),
      spectators.length,
    );
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const pos = new THREE.Vector3();
    for (let i = 0; i < spectators.length; i++) {
      const p = spectators[i];
      const h = terrainHeightAt(track, p.x, p.y);
      const s = Math.max(0.5, p.size);
      const sx = s * (p.scaleX ?? 1), sy = s * (p.scaleY ?? 1), sz = s * (p.scaleZ ?? 1);
      pos.set(p.x, h + 0.85 * sy, p.y);
      scale.set(sx, sy, sz);
      m.compose(pos, q, scale);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.userData.propIndices = spectators.map((p) => props.indexOf(p));
    group.add(mesh);
  }

  const cars = props.filter((p) => p.kind === 'car');
  if (cars.length) {
    const body = new THREE.InstancedMesh(
      new THREE.BoxGeometry(4.2, 1.5, 1.6),
      new THREE.MeshLambertMaterial({ color: 0x6f8ba8 }),
      cars.length,
    );
    const cabin = new THREE.InstancedMesh(
      new THREE.BoxGeometry(2, 0.7, 1.35),
      new THREE.MeshLambertMaterial({ color: 0x2f3a44 }),
      cars.length,
    );
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const pos = new THREE.Vector3();
    for (let i = 0; i < cars.length; i++) {
      const p = cars[i];
      const h = terrainHeightAt(track, p.x, p.y);
      const s = Math.max(0.5, p.size);
      const sx = s * (p.scaleX ?? 1), sy = s * (p.scaleY ?? 1), sz = s * (p.scaleZ ?? 1);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -(p.heading ?? 0));
      pos.set(p.x, h + 0.75 * sy, p.y);
      scale.set(sx, sy, sz);
      m.compose(pos, q, scale);
      body.setMatrixAt(i, m);
      pos.set(p.x, h + 1.5 * sy, p.y);
      m.compose(pos, q, scale);
      cabin.setMatrixAt(i, m);
    }
    body.instanceMatrix.needsUpdate = true;
    cabin.instanceMatrix.needsUpdate = true;
    body.castShadow = true;
    const carIndices = cars.map((p) => props.indexOf(p));
    body.userData.propIndices = carIndices;
    cabin.userData.propIndices = carIndices;
    group.add(body, cabin);
  }
  return group;
}

/** Square board side, metres (rally stage signs are about 70 cm). */
const STAGE_SIGN_SIZE = 0.7;

function stageSignTexture(background: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // White square board with a coloured circular field and a dark rim.
  ctx.fillStyle = '#f4f4ef';
  ctx.fillRect(0, 0, 256, 256);
  ctx.beginPath();
  ctx.arc(128, 128, 108, 0, Math.PI * 2);
  ctx.fillStyle = background;
  ctx.fill();
  ctx.lineWidth = 13;
  ctx.strokeStyle = '#1e1e1c';
  ctx.stroke();

  // Chequered flag, slightly skewed to suggest a flag flying from its pole.
  ctx.save();
  ctx.transform(1, 0, -0.34, 1, 0, 0);
  const left = 74;
  const top = 72;
  const cell = 27;
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 4; col++) {
      ctx.fillStyle = (row + col) % 2 === 0 ? '#151515' : '#ffffff';
      ctx.fillRect(left + col * cell, top + row * cell, cell, cell);
    }
  }
  ctx.restore();
  ctx.strokeStyle = '#151515';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(182, 62);
  ctx.lineTo(100, 196);
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Rally finish markings: a yellow chequered-flag warning about 100 m before
 * the finish and red finish boards exactly at the finish line, one on each
 * side of the road, facing oncoming cars.
 */
export function buildStageSigns(track: Track): THREE.Group {
  const group = new THREE.Group();
  if (!track.samples.length || track.finishS <= track.startS + 25) return group;

  const warningS = Math.max(track.startS + 10, track.finishS - 100);
  const signs: Array<{ s: number; texture: THREE.CanvasTexture }> = [
    { s: warningS, texture: stageSignTexture('#ffdc1a') },
    { s: track.finishS, texture: stageSignTexture('#e0281c') },
  ];

  const boardGeo = new THREE.PlaneGeometry(STAGE_SIGN_SIZE, STAGE_SIGN_SIZE);
  const frameGeo = new THREE.BoxGeometry(STAGE_SIGN_SIZE + 0.05, STAGE_SIGN_SIZE + 0.05, 0.04);
  const frameMat = new THREE.MeshLambertMaterial({ color: 0x30302c });
  const legGeo = new THREE.CylinderGeometry(0.022, 0.022, 1.05, 5);
  const legMat = new THREE.MeshLambertMaterial({ color: 0xd84432 });

  for (const entry of signs) {
    const sm = sampleAtS(track, entry.s);
    const heading = Math.atan2(sm.dirY, sm.dirX);
    const nx = -sm.dirY;
    const ny = sm.dirX;
    const offset = sm.halfWidth + 1.8;
    for (const side of [-1, 1]) {
      const x = sm.x + nx * offset * side;
      const y = sm.y + ny * offset * side;
      const sign = new THREE.Group();
      sign.position.set(x, terrainHeightAt(track, x, y), y);
      // Board faces back along the stage, toward the approaching car.
      sign.rotation.y = -heading - Math.PI / 2;

      const frame = new THREE.Mesh(frameGeo, frameMat);
      frame.position.set(0, 1.02, -0.03);
      const board = new THREE.Mesh(boardGeo, new THREE.MeshBasicMaterial({
        map: entry.texture,
        side: THREE.DoubleSide,
      }));
      board.position.set(0, 1.02, 0);
      sign.add(frame, board);

      for (const legSide of [-1, 1]) {
        const leg = new THREE.Mesh(legGeo, legMat);
        leg.position.set(legSide * 0.19, 0.5, -0.03);
        leg.rotation.z = legSide * 0.3;
        sign.add(leg);
      }
      group.add(sign);
    }
  }
  return group;
}

export function terrainHeightAt(track: Track, x: number, y: number): number {
  const t = track.terrain;
  const fx = (x - t.x0) / t.cell;
  const fy = (y - t.y0) / t.cell;
  const c0 = Math.max(0, Math.min(t.cols - 1, Math.floor(fx)));
  const r0 = Math.max(0, Math.min(t.rows - 1, Math.floor(fy)));
  const c1 = Math.min(t.cols - 1, c0 + 1);
  const r1 = Math.min(t.rows - 1, r0 + 1);
  const tx = Math.max(0, Math.min(1, fx - c0));
  const ty = Math.max(0, Math.min(1, fy - r0));
  const h00 = t.heights[r0 * t.cols + c0] ?? 0;
  const h10 = t.heights[r0 * t.cols + c1] ?? 0;
  const h01 = t.heights[r1 * t.cols + c0] ?? 0;
  const h11 = t.heights[r1 * t.cols + c1] ?? 0;
  return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
}

