export type Vec3 = { x: number; y: number; z: number };

export type CarModel = {
  version?: number;
  name?: string;
  style?: string;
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
  | { name?: string; type: 'tri'; points: [Vec3,Vec3,Vec3]; color?: string; doubleSided?: boolean };

function isNum(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v); }
function vec3(v: any, fb: Vec3): Vec3 {
  return { x: isNum(v?.x)?v.x:fb.x, y: isNum(v?.y)?v.y:fb.y, z: isNum(v?.z)?v.z:fb.z };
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
