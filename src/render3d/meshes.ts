import * as THREE from 'three';
import type { Track } from '../track';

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

export function buildRoadMesh(track: Track): THREE.Mesh {
  const samples = track.samples;
  const n = samples.length;
  const positions = new Float32Array(n * 2 * 3);
  const colors = new Float32Array(n * 2 * 3);
  const color = new THREE.Color();

  for (let i = 0; i < n; i++) {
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
      if (s.surface === 'tarmac') color.setRGB(0.18, 0.18, 0.19);
      else color.setRGB(0.42 + (i % 3) * 0.02, 0.36, 0.24);
      colors[j] = color.r;
      colors[j + 1] = color.g;
      colors[j + 2] = color.b;
    }
  }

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

