export type Vec3 = { x: number; y: number; z: number };

/** Rigid cockpit camera anchor: local x forward, y right, z up from ground. */
export interface CarCameras {
  hood?: Vec3;
  dash?: Vec3;
}

export type CarModel = {
  version?: number;
  name?: string;
  style?: string;
  /** Per-car hood/dashboard camera positions (from car.json). */
  cameras?: CarCameras;
  dimensions?: {
    length?: number;
    width?: number;
    height?: number;
    wheelbase?: number;
    trackFront?: number;
    trackRear?: number;
    rideHeight?: number;
  };
  colors?: Record<string, string>;
  wheels?: {
    radius?: number;
    width?: number;
    frontAxleX?: number;
    rearAxleX?: number;
    yOffset?: number;
    segments?: number;
    color?: string;
  };
  parts?: ModelPart[];
  // legacy/simple fields
  bodyColor?: string;
  cabinColor?: string;
  darkColor?: string;
  length?: number;
  width?: number;
  height?: number;
  wheelRadius?: number;
  wheelWidth?: number;
  wheelBase?: number;
  rideHeight?: number;
};

export type ModelPart =
  | { name?: string; type: 'box'; center: Vec3; size: Vec3; color?: string; topColor?: string }
  | { name?: string; type: 'cylinder'; center: Vec3; radius: number; length: number; axis?: 'x'|'y'|'z'; segments?: number; color?: string }
  | { name?: string; type: 'wedge'; center: Vec3; size: Vec3; taper: { axis: 'x'|'y'; side: 'top'|'bottom'|'left'|'right'|'front'|'rear'; amount: number }; color?: string; topColor?: string }
  | { name?: string; type: 'quad'; points: [Vec3,Vec3,Vec3,Vec3]; color?: string; doubleSided?: boolean }
  | { name?: string; type: 'tri'; points: [Vec3,Vec3,Vec3]; color?: string; doubleSided?: boolean }
  // Arbitrary indexed triangle mesh, one material/color per part. This keeps
  // detailed low-poly shapes to a single draw call instead of one mesh per tri.
  | { name?: string; type: 'mesh'; vertices: Vec3[]; triangles: [number,number,number][]; color?: string };

function isNum(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v); }
function vec3(v: any, fb: Vec3): Vec3 {
  return { x: isNum(v?.x)?v.x:fb.x, y: isNum(v?.y)?v.y:fb.y, z: isNum(v?.z)?v.z:fb.z };
}

export function normalizeCarCameras(raw: any): CarCameras | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const read = (v: any): Vec3 | undefined =>
    v && isNum(v.x) && isNum(v.y) && isNum(v.z) ? { x: v.x, y: v.y, z: v.z } : undefined;
  const out: CarCameras = {};
  const hood = read(raw.hood);
  const dash = read(raw.dash);
  if (hood) out.hood = hood;
  if (dash) out.dash = dash;
  return out.hood || out.dash ? out : undefined;
}

export function normalizeCarModel(raw: any): CarModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const m: CarModel = { ...raw };
  if (Array.isArray(raw.parts)) {
    const parts: ModelPart[] = [];
    for (const p of raw.parts) {
      if (!p || typeof p !== 'object') continue;
      if (p.type === 'box' && p.center && p.size) {
        parts.push({ name: p.name, type: 'box', center: vec3(p.center,{x:0,y:0,z:0}), size: vec3(p.size,{x:1,y:1,z:1}), color: p.color, topColor: p.topColor });
      } else if (p.type === 'cylinder' && p.center && isNum(p.radius) && isNum(p.length)) {
        parts.push({ name: p.name, type: 'cylinder', center: vec3(p.center,{x:0,y:0,z:0}), radius: p.radius, length: p.length, axis: p.axis ?? 'y', segments: Math.max(6, Math.min(16, Math.floor(p.segments ?? 8))), color: p.color });
      } else if (p.type === 'wedge' && p.center && p.size && p.taper) {
        parts.push({ name: p.name, type: 'wedge', center: vec3(p.center,{x:0,y:0,z:0}), size: vec3(p.size,{x:1,y:1,z:1}), taper: { axis: p.taper.axis === 'y' ? 'y':'x', side: p.taper.side ?? 'top', amount: isNum(p.taper.amount)?p.taper.amount:0.3 }, color: p.color, topColor: p.topColor });
      } else if (p.type === 'quad' && Array.isArray(p.points) && p.points.length === 4) {
        parts.push({ name:p.name, type:'quad', points: p.points.map((q:any)=>vec3(q,{x:0,y:0,z:0})) as [Vec3,Vec3,Vec3,Vec3], color:p.color, doubleSided: !!p.doubleSided });
      } else if (p.type === 'tri' && Array.isArray(p.points) && p.points.length === 3) {
        parts.push({ name:p.name, type:'tri', points: p.points.map((q:any)=>vec3(q,{x:0,y:0,z:0})) as [Vec3,Vec3,Vec3], color:p.color, doubleSided: !!p.doubleSided });
      } else if (p.type === 'mesh' && Array.isArray(p.vertices) && Array.isArray(p.triangles)) {
        const vertices = p.vertices.map((q:any)=>vec3(q,{x:0,y:0,z:0}));
        const triangles: [number,number,number][] = [];
        if (vertices.length > 0) {
          for (const t of p.triangles) {
            if (!Array.isArray(t) || t.length < 3) continue;
            const a = Math.floor(Number(t[0])), b = Math.floor(Number(t[1])), c = Math.floor(Number(t[2]));
            if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) continue;
            if (a < 0 || b < 0 || c < 0 || a >= vertices.length || b >= vertices.length || c >= vertices.length) continue;
            triangles.push([a, b, c]);
          }
        }
        if (triangles.length > 0) parts.push({ name: p.name, type: 'mesh', vertices, triangles, color: p.color });
      }
    }
    m.parts = parts;
  }
  return m;
}

export function resolveModelColor(model: CarModel | undefined, key: string | undefined, fallback: string): string {
  if (!key) return fallback;
  if (key.startsWith('#') || key.startsWith('rgb') || key.startsWith('hsl')) return key;
  const fromMap = model?.colors?.[key];
  if (fromMap) return fromMap;
  // common aliases
  if (key === 'body') return model?.bodyColor ?? model?.colors?.body ?? fallback;
  if (key === 'cabin' || key === 'glass') return model?.cabinColor ?? model?.colors?.cabin ?? fallback;
  if (key === 'trim' || key === 'dark' || key === 'wheel') return model?.darkColor ?? model?.colors?.trim ?? fallback;
  return fallback;
}
