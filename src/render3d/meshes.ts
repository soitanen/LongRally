import * as THREE from 'three';
import { sampleAtS, terrainHeightAt as surfaceHeightAt, type Track } from '../track';

/** World (x, height, y) mapping: game X is forward, game Z is up, game Y is screen-right. */
export function v(x: number, z: number, y: number): THREE.Vector3 {
  return new THREE.Vector3(x, z, y);
}

function hash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/* ---------- Procedural tiling ground textures ---------- */

const TEX_SIZE = 512;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seamlessly tiling value noise (period lattice, smooth interpolation). */
function tileNoise(size: number, period: number, seed: number): Float32Array {
  const rng = mulberry32(seed);
  const lattice = new Float32Array(period * period);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rng();
  const out = new Float32Array(size * size);
  const scale = period / size;
  for (let y = 0; y < size; y++) {
    const fy = y * scale;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    const sy = ty * ty * (3 - 2 * ty);
    const ya = ((y0 % period) + period) % period;
    const yb = (ya + 1) % period;
    for (let x = 0; x < size; x++) {
      const fx = x * scale;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const sx = tx * tx * (3 - 2 * tx);
      const xa = ((x0 % period) + period) % period;
      const xb = (xa + 1) % period;
      const v00 = lattice[ya * period + xa];
      const v10 = lattice[ya * period + xb];
      const v01 = lattice[yb * period + xa];
      const v11 = lattice[yb * period + xb];
      const a = v00 + (v10 - v00) * sx;
      const b = v01 + (v11 - v01) * sx;
      out[y * size + x] = a + (b - a) * sy;
    }
  }
  return out;
}

function paintTexture(
  size: number,
  paint: (x: number, y: number, rng: () => number) => [number, number, number],
  anisotropy: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const rng = mulberry32(0x9e3779b9);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b] = paint(x, y, rng);
      const i = (y * size + x) * 4;
      img.data[i] = Math.max(0, Math.min(255, r));
      img.data[i + 1] = Math.max(0, Math.min(255, g));
      img.data[i + 2] = Math.max(0, Math.min(255, b));
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = anisotropy;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Low-frequency RGB noise used to vary tint and break texture repetition. */
function makeMacroTexture(anisotropy: number): THREE.CanvasTexture {
  const S = 128;
  const r = tileNoise(S, 3, 811);
  const g = tileNoise(S, 7, 823);
  const b = tileNoise(S, 13, 839);
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    img.data[i * 4] = Math.round(r[i] * 255);
    img.data[i * 4 + 1] = Math.round(g[i] * 255);
    img.data[i * 4 + 2] = Math.round(b[i] * 255);
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = anisotropy;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export interface GroundTextures {
  grass: THREE.CanvasTexture;
  dirt: THREE.CanvasTexture;
  forest: THREE.CanvasTexture;
  gravel: THREE.CanvasTexture;
  tarmac: THREE.CanvasTexture;
  macro: THREE.CanvasTexture;
}

/** Small seamless procedural textures tiled in world metres (no assets). */
export function buildGroundTextures(anisotropy: number): GroundTextures {
  const S = TEX_SIZE;
  const tex = (seed: number, paint: (n1: number, n2: number, n3: number, fleck: number, x: number, y: number) => [number, number, number]) => {
    const n1 = tileNoise(S, 6, seed);
    const n2 = tileNoise(S, 22, seed + 1);
    const n3 = tileNoise(S, 64, seed + 2);
    const rng = mulberry32(seed + 99);
    return paintTexture(S, (x, y) => {
      const i = y * S + x;
      return paint(n1[i], n2[i], n3[i], rng(), x, y);
    }, anisotropy);
  };

  const grass = tex(101, (n1, n2, n3, fleck) => {
    const v = 0.5 * n1 + 0.3 * n2 + 0.2 * n3;
    let r = 44 + v * 34;
    let g = 78 + v * 52;
    let b = 26 + v * 22;
    // Sun-dried patches and darker lush patches.
    if (n1 < 0.34) {
      const t = (0.34 - n1) / 0.34;
      r += 26 * t; g += 12 * t; b -= 2 * t;
    }
    if (n2 > 0.7) { g += (n2 - 0.7) * 30; r -= (n2 - 0.7) * 8; }
    if (fleck > 0.985) { r += 24; g += 26; b += 6; }
    else if (fleck < 0.012) { r -= 10; g -= 14; b -= 5; }
    return [r, g, b];
  });

  const dirt = tex(211, (n1, n2, n3) => {
    const v = 0.45 * n1 + 0.3 * n2 + 0.25 * n3;
    let r = 112 + (v - 0.5) * 46;
    let g = 88 + (v - 0.5) * 38;
    let b = 58 + (v - 0.5) * 30;
    if (n3 > 0.64) { const t = (n3 - 0.64) * 2.4; r += 34 * t; g += 28 * t; b += 18 * t; }
    else if (n3 < 0.36) { const t = (0.36 - n3) * 2.4; r -= 30 * t; g -= 24 * t; b -= 16 * t; }
    return [r, g, b];
  });

  const forest = tex(307, (n1, n2, n3, fleck) => {
    const v = 0.45 * n1 + 0.3 * n2 + 0.25 * n3;
    let r = 40 + v * 26;
    let g = 54 + v * 26;
    let b = 24 + v * 16;
    if (fleck > 0.975) { r += 34; g += 22; b += 4; }
    else if (fleck < 0.02) { r -= 12; g -= 14; b -= 7; }
    return [r, g, b];
  });

  const gravel = tex(409, (n1, n2, n3, fleck) => {
    let base = 128 + (n1 - 0.5) * 26 + (n2 - 0.5) * 18;
    if (n3 > 0.6) base += (n3 - 0.6) * 120;
    else if (n3 < 0.38) base -= (0.38 - n3) * 110;
    if (n2 > 0.74) base += 20; // dusty wheel tracks / lighter stones
    const r = base + 10;
    const g = base - 2;
    const b = base - 22;
    const speck = fleck > 0.988 ? 34 : fleck < 0.01 ? -26 : 0;
    return [r + speck, g + speck, b + speck];
  });

  const tarmac = tex(503, (n1, n2, n3, fleck) => {
    let base = 56 + (n1 - 0.5) * 14 + (n2 - 0.5) * 12 + (n3 - 0.5) * 20;
    if (n2 > 0.72) base += (n2 - 0.72) * 46;
    const speck = fleck > 0.992 ? 30 : fleck < 0.012 ? -22 : 0;
    return [base + speck, base + speck, base + 4 + speck];
  });

  return { grass, dirt, forest, gravel, tarmac, macro: makeMacroTexture(anisotropy) };
}

export function disposeGroundTextures(tex: GroundTextures | null): void {
  if (!tex) return;
  tex.grass.dispose();
  tex.dirt.dispose();
  tex.forest.dispose();
  tex.gravel.dispose();
  tex.tarmac.dispose();
  tex.macro.dispose();
}

/** World-space splat weights: [dirt shoulder, forest floor]; the rest is grass. */
function splatAtXZ(track: Track, x: number, y: number): [number, number] {
  const t = track.terrain;
  const edit = t.edit;
  if (!edit) return [0, 0];
  const c = Math.max(0, Math.min(t.cols - 1, Math.round((x - t.x0) / t.cell)));
  const r = Math.max(0, Math.min(t.rows - 1, Math.round((y - t.y0) / t.cell)));
  const idx = r * t.cols + c;
  const d = edit.dist[idx];
  const hw = edit.roadW[idx];
  const edge = hw + 1.2;
  const dirt = 1 - smooth01((d - edge) / 11);
  let forest = smooth01((d - 26) / 38);
  const n = 0.6 * valueNoise(x / 170, y / 170) + 0.4 * valueNoise(x / 47, y / 47);
  forest *= smooth01((n - 0.48) / 0.18);
  forest *= 1 - dirt;
  return [dirt, forest];
}

function smooth01(t: number): number {
  const v = Math.max(0, Math.min(1, t));
  return v * v * (3 - 2 * v);
}

function valueNoise(x: number, y: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const tx = x - x0, ty = y - y0;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const a = hash(x0, y0), b = hash(x0 + 1, y0);
  const c = hash(x0, y0 + 1), d = hash(x0 + 1, y0 + 1);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

/** Shared terrain material: tiles world-space textures and blends splat weights. */
export function createTerrainMaterial(tex: GroundTextures): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.96,
    metalness: 0,
  });
  mat.userData.shared = true;
  mat.customProgramCacheKey = () => 'longrally-terrain-splat-v2';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.tGrass = { value: tex.grass };
    shader.uniforms.tDirt = { value: tex.dirt };
    shader.uniforms.tForest = { value: tex.forest };
    shader.uniforms.tMacro = { value: tex.macro };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec2 aSplat;\nvarying vec3 vGW;\nvarying vec2 vGSplat;\nvarying float vGDist;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvGW = (modelMatrix * vec4(position, 1.0)).xyz;\nvGSplat = aSplat;\nvGDist = length((modelViewMatrix * vec4(position, 1.0)).xyz);',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        [
          '#include <common>',
          'uniform sampler2D tGrass;',
          'uniform sampler2D tDirt;',
          'uniform sampler2D tForest;',
          'uniform sampler2D tMacro;',
          'varying vec3 vGW;',
          'varying vec2 vGSplat;',
          'varying float vGDist;',
          'mat2 lrRot(float a) { float c = cos(a); float s = sin(a); return mat2(c, -s, s, c); }',
        ].join('\n'),
      )
      .replace(
        '#include <map_fragment>',
        [
          'vec2 wuv = vGW.xz;',
          // Positive mip bias at distance kills shimmering in motion.
          'float lod = clamp(vGDist / 130.0, 0.0, 2.0);',
          'vec3 m1 = texture2D(tMacro, wuv / 230.0).rgb;',
          'vec3 m2 = texture2D(tMacro, wuv / 43.0 + vec2(0.37, 0.21)).rgb;',
          // Grass: three rotated/scaled samples so the 3 m tile never reads as a grid.
          'vec3 g1 = texture2D(tGrass, lrRot(0.0) * wuv / 2.6, lod).rgb;',
          'vec3 g2 = texture2D(tGrass, lrRot(0.73) * wuv / 5.7, lod).rgb;',
          'vec3 g3 = texture2D(tGrass, lrRot(2.14) * wuv / 15.0, lod + 0.5).rgb;',
          'vec3 grass = mix(g1, g2, 0.38 + 0.28 * m1.b);',
          'grass *= 0.78 + 0.42 * g3.g;',
          // Large patches: lush dark green vs sun-dried olive.
          'vec3 lush = vec3(0.84, 1.05, 0.80);',
          'vec3 dry = vec3(1.22, 1.05, 0.68);',
          'float dryness = smoothstep(0.40, 0.74, m1.g + 0.28 * (m2.r - 0.5));',
          'grass *= mix(lush, dry, 0.85 * dryness);',
          'vec3 dirt = mix(texture2D(tDirt, lrRot(0.40) * wuv / 2.1, lod).rgb, texture2D(tDirt, lrRot(1.70) * wuv / 4.9, lod).rgb, 0.42);',
          'dirt *= 0.84 + 0.32 * m2.g;',
          'vec3 forest = mix(texture2D(tForest, lrRot(0.20) * wuv / 2.5, lod).rgb, texture2D(tForest, lrRot(1.90) * wuv / 6.1, lod).rgb, 0.42);',
          'forest *= 0.80 + 0.38 * m1.r;',
          // Natural uneven grass/dirt patches even far from the road.
          'float meadow = smoothstep(0.62, 0.78, m2.r) * 0.45;',
          'float dw = clamp(max(vGSplat.x, meadow), 0.0, 1.0);',
          'float fw = clamp(vGSplat.y, 0.0, 1.0);',
          'vec3 ground = mix(grass, dirt, dw);',
          'ground = mix(ground, forest, fw);',
          'diffuseColor.rgb *= ground;',
        ].join('\n'),
      );
  };
  return mat;
}

export function buildTerrainMesh(track: Track, material: THREE.Material): THREE.Mesh {
  const t = track.terrain;
  const cols = t.cols;
  const rows = t.rows;
  const count = cols * rows;
  const positions = new Float32Array(count * 3);
  const splat = new Float32Array(count * 2);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const x = t.x0 + c * t.cell;
      const y = t.y0 + r * t.cell;
      positions[i * 3] = x;
      positions[i * 3 + 1] = t.heights[i] ?? 0;
      positions[i * 3 + 2] = y;
      const [dirt, forest] = splatAtXZ(track, x, y);
      splat[i * 2] = dirt;
      splat[i * 2 + 1] = forest;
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
  geo.setAttribute('aSplat', new THREE.BufferAttribute(splat, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, material);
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

/** Locally refined meshes drawn over the coarse 10 m terrain grid. */
export function buildTerrainPatches(
  track: Track,
  material: THREE.Material,
): THREE.Group {
  const group = new THREE.Group();
  const patches = track.terrain.patches;
  if (!patches?.length) return group;
  for (const p of patches) {
    const count = p.cols * p.rows;
    const positions = new Float32Array(count * 3);
    const splat = new Float32Array(count * 2);
    for (let r = 0; r < p.rows; r++) {
      for (let c = 0; c < p.cols; c++) {
        const i = r * p.cols + c;
        const x = p.x0 + c * p.cell;
        const y = p.y0 + r * p.cell;
        positions[i * 3] = x;
        // Tiny lift keeps the finer patch above the coarse triangles underneath.
        positions[i * 3 + 1] = (p.heights[i] ?? 0) + 0.035;
        positions[i * 3 + 2] = y;
        const [dirt, forest] = splatAtXZ(track, x, y);
        splat[i * 2] = dirt;
        splat[i * 2 + 1] = forest;
      }
    }
    const indices: number[] = [];
    for (let r = 0; r < p.rows - 1; r++) {
      for (let c = 0; c < p.cols - 1; c++) {
        const a = r * p.cols + c;
        const b = a + 1;
        const d = a + p.cols;
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aSplat', new THREE.BufferAttribute(splat, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/** World-space two-layer road texture with macro variation against tiling. */
function applyRoadTiling(
  mat: THREE.MeshStandardMaterial,
  map: THREE.Texture,
  macro: THREE.Texture,
  tile: number,
): void {
  mat.customProgramCacheKey = () => `longrally-road-${tile}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.tRoad = { value: map };
    shader.uniforms.tMacro = { value: macro };
    shader.uniforms.uRoadTile = { value: tile };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGW;\nvarying float vGDist;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvGW = (modelMatrix * vec4(position, 1.0)).xyz;\nvGDist = length((modelViewMatrix * vec4(position, 1.0)).xyz);',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform sampler2D tRoad;\nuniform sampler2D tMacro;\nuniform float uRoadTile;\nvarying vec3 vGW;\nvarying float vGDist;\nmat2 lrRot(float a) { float c = cos(a); float s = sin(a); return mat2(c, -s, s, c); }',
      )
      .replace(
        '#include <map_fragment>',
        [
          'vec2 wuv = vGW.xz;',
          'float lod = clamp(vGDist / 120.0, 0.0, 2.0);',
          'vec3 m1 = texture2D(tMacro, wuv / 170.0).rgb;',
          'vec3 m2 = texture2D(tMacro, wuv / 37.0 + vec2(0.4, 0.2)).rgb;',
          'vec3 a = texture2D(tRoad, lrRot(0.25) * wuv / uRoadTile, lod).rgb;',
          'vec3 b = texture2D(tRoad, lrRot(1.65) * wuv / (uRoadTile * 2.6), lod).rgb;',
          'vec3 road = mix(a, b, 0.40 + 0.20 * m1.r);',
          'road *= 0.80 + 0.36 * (0.55 * m1.g + 0.45 * m2.g);',
          'diffuseColor.rgb *= road;',
        ].join('\n'),
      );
  };
}

/**
 * Road ribbon: a textured decal strip that follows the terrain surface. UVs
 * are in metres and two rotated samples plus macro noise hide tile repetition;
 * outer vertices fade to transparent so the edges blend into the dirt shoulder.
 */
export function buildRoadRibbon(track: Track, tex: GroundTextures): THREE.Group {
  const group = new THREE.Group();
  const samples = track.samples;
  const n = samples.length;
  if (n < 2) return group;
  const CROSS = [-1.16, -1.0, 1.0, 1.16];
  const ALPHA = [0, 1, 1, 0];
  const materials: Record<string, THREE.MeshStandardMaterial> = {
    gravel: new THREE.MeshStandardMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      roughness: 0.97,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    tarmac: new THREE.MeshStandardMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      roughness: 0.86,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
  };
  applyRoadTiling(materials.gravel, tex.gravel, tex.macro, 2.4);
  applyRoadTiling(materials.tarmac, tex.tarmac, tex.macro, 4.0);

  let runStart = 0;
  const buildRun = (from: number, to: number, surface: string): void => {
    if (to - from < 1) return;
    const rows = to - from + 1;
    const positions = new Float32Array(rows * CROSS.length * 3);
    const uvs = new Float32Array(rows * CROSS.length * 2);
    const colors = new Float32Array(rows * CROSS.length * 4);
    for (let k = 0; k < rows; k++) {
      const sm = samples[from + k];
      const tile = surface === 'tarmac' ? 4.0 : 2.4;
      for (let j = 0; j < CROSS.length; j++) {
        const vi = k * CROSS.length + j;
        const off = CROSS[j] * sm.halfWidth;
        const vx = sm.x + sm.nx * off;
        const vy = sm.y + sm.ny * off;
        positions[vi * 3] = vx;
        positions[vi * 3 + 1] = surfaceHeightAt(track.terrain, vx, vy) + 0.08;
        positions[vi * 3 + 2] = vy;
        uvs[vi * 2] = off / tile;
        uvs[vi * 2 + 1] = sm.s / tile;
        colors[vi * 4] = 1;
        colors[vi * 4 + 1] = 1;
        colors[vi * 4 + 2] = 1;
        colors[vi * 4 + 3] = ALPHA[j];
      }
    }
    const indices: number[] = [];
    for (let k = 0; k < rows - 1; k++) {
      for (let j = 0; j < CROSS.length - 1; j++) {
        const a = k * CROSS.length + j;
        const b = a + 1;
        const c = a + CROSS.length;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, materials[surface] ?? materials.gravel);
    mesh.receiveShadow = true;
    mesh.renderOrder = 2;
    group.add(mesh);
  };

  for (let i = 1; i < n; i++) {
    if (samples[i].surface !== samples[runStart].surface) {
      buildRun(runStart, i, samples[runStart].surface);
      runStart = i;
    }
  }
  buildRun(runStart, n - 1, samples[runStart].surface);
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

/** Same surface the physics uses; kept here for the renderer's callers. */
export function terrainHeightAt(track: Track, x: number, y: number): number {
  return surfaceHeightAt(track.terrain, x, y);
}

