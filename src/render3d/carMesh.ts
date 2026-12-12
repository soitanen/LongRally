import * as THREE from 'three';
import type { CarModel, ModelPart, Vec3 } from '../carModel';
import { resolveModelColor } from '../carModel';

export interface CarMesh {
  group: THREE.Group;
  wheels: { mesh: THREE.Object3D; steer: boolean; radius: number }[];
}

const materialCache = new Map<string, THREE.Material>();

function mat(color: string, ghost = false, offset = 0): THREE.Material {
  const key = `${color}|${ghost}|${offset}`;
  const cached = materialCache.get(key);
  if (cached) return cached;
  const m = new THREE.MeshLambertMaterial({
    color,
    transparent: ghost,
    opacity: ghost ? 0.4 : 1,
    side: THREE.DoubleSide,
    polygonOffset: offset !== 0,
    polygonOffsetFactor: offset,
    polygonOffsetUnits: offset,
  });
  materialCache.set(key, m);
  return m;
}

/** Game local (x forward, y right, z up) -> three local (x, z, y). */
function p(v: Vec3): THREE.Vector3 {
  return new THREE.Vector3(v.x, v.z, v.y);
}

function boxGeometry(part: Extract<ModelPart, { type: 'box' }>): THREE.BufferGeometry {
  return new THREE.BoxGeometry(part.size.x, part.size.z, part.size.y);
}

function wedgeGeometry(part: Extract<ModelPart, { type: 'wedge' }>): THREE.BufferGeometry {
  const { x: sx, y: sy, z: sz } = part.size;
  const amount = Math.max(0, Math.min(0.95, part.taper?.amount ?? 0.4));
  const axis = part.taper?.axis ?? 'x';
  const side = part.taper?.side ?? 'top';
  const corners: Vec3[] = [
    { x: -sx / 2, y: -sy / 2, z: 0 }, { x: -sx / 2, y: -sy / 2, z: sz },
    { x: -sx / 2, y: sy / 2, z: 0 }, { x: -sx / 2, y: sy / 2, z: sz },
    { x: sx / 2, y: -sy / 2, z: 0 }, { x: sx / 2, y: -sy / 2, z: sz },
    { x: sx / 2, y: sy / 2, z: 0 }, { x: sx / 2, y: sy / 2, z: sz },
  ].map((c) => {
    const o = { ...c };
    if (axis === 'x' && side === 'top' && o.z > sz * 0.5 && o.x > 0) {
      const t = (o.x + sx / 2) / sx;
      o.z = sz * (1 - t * amount);
    } else if (axis === 'x' && side === 'bottom' && o.z < sz * 0.5 && o.x > 0) {
      const t = (o.x + sx / 2) / sx;
      o.z = sz * t * amount;
    }
    return o;
  });
  const faces = [
    [0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4],
    [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6],
  ];
  const positions: number[] = [];
  for (const f of faces) {
    for (let i = 1; i < f.length - 1; i++) {
      for (const idx of [f[0], f[i], f[i + 1]]) {
        const c = corners[idx];
        positions.push(c.x, c.z, c.y);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

function cylinderGeometry(part: Extract<ModelPart, { type: 'cylinder' }>): { geo: THREE.BufferGeometry; rotation: THREE.Euler } {
  const geo = new THREE.CylinderGeometry(part.radius, part.radius, part.length, part.segments ?? 8);
  const rotation = new THREE.Euler();
  if (part.axis === 'y') rotation.x = Math.PI / 2;
  else if (part.axis === 'x') rotation.z = Math.PI / 2;
  return { geo, rotation };
}

function polyGeometry(points: Vec3[]): THREE.BufferGeometry {
  const positions: number[] = [];
  for (let i = 1; i < points.length - 1; i++) {
    for (const pt of [points[0], points[i], points[i + 1]]) positions.push(pt.x, pt.z, pt.y);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

export function buildCarMesh(model: CarModel | undefined, ghost = false, colorOverride?: string): CarMesh {
  const group = new THREE.Group();
  const wheels: CarMesh['wheels'] = [];
  const colorOf = (key?: string, fallback = '#d85a3a') =>
    key === 'body' && colorOverride ? colorOverride : resolveModelColor(model, key, colorOverride ?? fallback);

  // Small overlapping details (bumpers, lamps, spoilers) sit almost coplanar
  // with the body box; bias their depth so they don't z-fight.
  const detailOffset = (part: ModelPart) => {
    const name = (part.name ?? '').toLowerCase();
    return /bumper|light|lamp|spoiler|plate|mirror|trim|grill|grille/.test(name) ? -2 : 0;
  };
  const addPart = (part: ModelPart) => {
    const color = colorOf((part as any).color);
    const offset = detailOffset(part);
    if (part.type === 'box') {
      const mesh = new THREE.Mesh(boxGeometry(part), mat(color, ghost, offset));
      // box.center.z is the bottom face, matching the model spec.
      mesh.position.set(part.center.x, part.center.z + part.size.z / 2, part.center.y);
      group.add(mesh);
    } else if (part.type === 'wedge') {
      const mesh = new THREE.Mesh(wedgeGeometry(part), mat(color, ghost, offset));
      mesh.position.set(part.center.x, part.center.z, part.center.y);
      group.add(mesh);
    } else if (part.type === 'cylinder') {
      const { geo, rotation } = cylinderGeometry(part);
      const mesh = new THREE.Mesh(geo, mat(color, ghost, offset));
      mesh.rotation.copy(rotation);
      mesh.position.set(part.center.x, part.center.z, part.center.y);
      group.add(mesh);
    } else if (part.type === 'quad' || part.type === 'tri') {
      const mesh = new THREE.Mesh(polyGeometry(part.points as Vec3[]), mat(color, ghost, offset));
      group.add(mesh);
    } else if (part.type === 'mesh') {
      const positions: number[] = [];
      for (const tri of part.triangles) {
        for (const idx of tri) {
          const v = part.vertices[idx];
          if (!v) continue;
          positions.push(v.x, v.z, v.y);
        }
      }
      if (positions.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geo.computeVertexNormals();
        const mesh = new THREE.Mesh(geo, mat(color, ghost, offset));
        group.add(mesh);
      }
    }
  };

  if (model?.parts?.length) {
    for (const part of model.parts) addPart(part);
  } else {
    // Simple fallback shape if no model is available.
    const body = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.62, 1.55), mat(colorOf('body'), ghost));
    body.position.set(-0.1, 0.63, 0);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.7, 1.25), mat(colorOf('cabin', '#7fb6d6'), ghost));
    cabin.position.set(-0.35, 1.27, 0);
    group.add(body, cabin);
  }

  const mw = model?.wheels;
  const radius = mw?.radius ?? model?.wheelRadius ?? 0.3;
  const width = mw?.width ?? model?.wheelWidth ?? 0.24;
  const frontX = mw?.frontAxleX ?? ((model?.wheelBase ?? 2.4) / 2);
  const rearX = mw?.rearAxleX ?? -((model?.wheelBase ?? 2.4) / 2);
  const yOff = mw?.yOffset ?? 0.7;
  const segments = mw?.segments ?? 10;
  const wheelColor = colorOf(mw?.color ?? 'wheel', '#23282b');
  const wheelGeo = new THREE.CylinderGeometry(radius, radius, width, segments);
  // Bake the axle into the geometry (Z = across the car), so spinning the mesh
  // about Z rotates around the transverse axle, not the vertical axis.
  wheelGeo.rotateX(Math.PI / 2);

  for (const [axleX, steer] of [[frontX, true], [rearX, false]] as [number, boolean][]) {
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(axleX, radius, side * yOff);
      const mesh = new THREE.Mesh(wheelGeo, mat(wheelColor, ghost));
      pivot.add(mesh);
      group.add(pivot);
      wheels.push({ mesh: pivot, steer, radius });
    }
  }

  return { group, wheels };
}

export function animateWheels(wheels: CarMesh['wheels'], steer: number, speed: number, dt: number): void {
  for (const w of wheels) {
    w.mesh.rotation.y = w.steer ? -steer * 0.6 : 0;
    const child = w.mesh.children[0] as THREE.Mesh;
    if (child) child.rotation.z -= (speed * dt) / Math.max(0.05, w.radius);
  }
}

