/**
 * Math helpers used by the vehicle model.
 *
 * The vehicle spec uses Unity-style semantics: `lerp` is clamped, `moveTowards`
 * never overshoots and `inverseLerp` returns a normalised 0..1 position.
 * Keep these separate from `src/math.ts` so the physics stays deterministic
 * and does not accidentally inherit the game's unclamped `lerp`.
 */

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Clamped lerp, matching Unity's Mathf.Lerp. */
export function lerp(a: number, b: number, t: number): number {
  const k = clamp01(t);
  return a + (b - a) * k;
}

/** Unclamped lerp — only used where extrapolation is explicitly wanted. */
export function lerpUnclamped(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function inverseLerp(a: number, b: number, v: number): number {
  if (a === b) return 0;
  return clamp01((v - a) / (b - a));
}

/** Move `current` towards `target` by at most `maxDelta`. */
export function moveTowards(current: number, target: number, maxDelta: number): number {
  const d = target - current;
  if (Math.abs(d) <= maxDelta) return target;
  return current + Math.sign(d) * maxDelta;
}

export function signPos(v: number): number {
  return v >= 0 ? 1 : -1;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = inverseLerp(edge0, edge1, x);
  return t * t * (3 - 2 * t);
}

/** Exponential smoothing, frame-rate independent. */
export function damp(a: number, b: number, lambda: number, dt: number): number {
  return lerp(a, b, 1 - Math.exp(-lambda * dt));
}

/** Fade from `a` to `b` as assist strength `s` goes 0..1. */
export function fade(a: number, b: number, s: number): number {
  return s >= 1 ? b : lerp(a, b, s);
}

export function wrapAngle(a: number): number {
  const tau = Math.PI * 2;
  a = (a + Math.PI) % tau;
  if (a < 0) a += tau;
  return a - Math.PI;
}

/**
 * Cubic Hermite key: `[time, value, outTangent]` (optionally `[time, value,
 * outTangent, inTangent]`). Tangents are per unit of `time`.
 */
export type CurveKey = [number, number, number?, number?];

/** Cubic Hermite curve used for tire grip and torque curves. */
export class Curve {
  readonly keys: CurveKey[];

  constructor(keys: CurveKey[]) {
    this.keys = keys.slice().sort((a, b) => a[0] - b[0]);
  }

  at(t: number): number {
    const keys = this.keys;
    if (!keys.length) return 0;
    if (t <= keys[0][0]) return keys[0][1];
    if (t >= keys[keys.length - 1][0]) return keys[keys.length - 1][1];

    let i = 1;
    while (i < keys.length && keys[i][0] < t) i++;
    const a = keys[i - 1];
    const b = keys[i];
    const dt = b[0] - a[0];
    if (dt <= 0) return b[1];
    const s = (t - a[0]) / dt;
    const m0 = a[2] ?? 0;
    const m1 = b[3] ?? b[2] ?? 0;
    const s2 = s * s;
    const s3 = s2 * s;
    return (
      (2 * s3 - 3 * s2 + 1) * a[1] +
      (s3 - 2 * s2 + s) * dt * m0 +
      (-2 * s3 + 3 * s2) * b[1] +
      (s3 - s2) * dt * m1
    );
  }

  /** Peak key value (the spec uses the key, not a sampled maximum). */
  peakValue(): number {
    let best = this.keys.length ? this.keys[0][1] : 0;
    for (const k of this.keys) if (k[1] > best) best = k[1];
    return best;
  }

  /** Time of the highest key. */
  peakTime(): number {
    let bestKey = this.keys[0];
    for (const k of this.keys) if (k[1] > bestKey[1]) bestKey = k;
    return bestKey ? bestKey[0] : 0;
  }

  /** Peak value and the input where it occurs, sampled on [lo, hi]. */
  peak(lo: number, hi: number, samples = 64): { t: number; value: number } {
    let bt = lo;
    let bv = this.at(lo);
    for (let i = 1; i <= samples; i++) {
      const t = lerp(lo, hi, i / samples);
      const v = this.at(t);
      if (v > bv) {
        bv = v;
        bt = t;
      }
    }
    return { t: bt, value: bv };
  }
}

/** A curve whose values are uniformly scaled — used for surface grip. */
export class ScaledCurve extends Curve {
  constructor(private readonly source: Curve, private readonly scale: number) {
    super(source.keys);
  }

  at(t: number): number {
    return this.source.at(t) * this.scale;
  }

  peakValue(): number {
    return this.source.peakValue() * this.scale;
  }
}

/** Build a curve from `[rpm, value]` points with monotone tangents. */
export function curveFromPoints(points: readonly [number, number][]): Curve {
  const keys: CurveKey[] = points.map((p, i) => {
    const prev = points[i - 1];
    const next = points[i + 1];
    let m = 0;
    if (prev && next) m = (next[1] - prev[1]) / Math.max(1, next[0] - prev[0]);
    else if (next) m = (next[1] - p[1]) / Math.max(1, next[0] - p[0]);
    else if (prev) m = (p[1] - prev[1]) / Math.max(1, p[0] - prev[0]);
    return [p[0], p[1], m, m];
  });
  return new Curve(keys);
}
