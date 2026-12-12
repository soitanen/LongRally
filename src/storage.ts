export interface GhostFrame {
  t: number;
  x: number;
  y: number;
  h: number;
  /** Optional body pose captured for the post-stage replay. */
  z?: number;
  pitch?: number;
  roll?: number;
  steer?: number;
  /** Engine/speed/gear snapshot for the post-stage replay audio and HUD. */
  rpm?: number;
  spd?: number;
  gear?: number;
}

export interface BestRecord {
  time: number;
  splits: number[];
  ghost: GhostFrame[];
}

const PREFIX = 'longrally.best.v1.';

/** Custom stages are keyed by their string id so their records never collide with seeds. */
export type RecordKey = string | number;

export function loadBest(seed: RecordKey): BestRecord | null {
  try {
    const raw = localStorage.getItem(PREFIX + seed);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BestRecord>;
    if (typeof parsed.time !== 'number' || !Array.isArray(parsed.splits) || !Array.isArray(parsed.ghost)) {
      return null;
    }
    return {
      time: parsed.time,
      splits: parsed.splits.filter((v): v is number => typeof v === 'number'),
      ghost: parsed.ghost.filter(
        (f): f is GhostFrame =>
          !!f && typeof f.t === 'number' && typeof f.x === 'number' && typeof f.y === 'number' && typeof f.h === 'number',
      ),
    };
  } catch {
    return null;
  }
}

export function saveBest(seed: RecordKey, record: BestRecord): void {
  try {
    localStorage.setItem(PREFIX + seed, JSON.stringify(record));
  } catch {
    // Storage can be full or disabled; the run still counts for this session.
  }
}

/** Remove the saved best and ghost when a custom stage is deleted. */
export function clearBest(seed: RecordKey): void {
  try {
    localStorage.removeItem(PREFIX + seed);
  } catch {
    // Storage can be disabled; nothing to clear then.
  }
}

export function formatTime(seconds: number, decimals = 2): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds * 100) / 100;
  const minutes = Math.floor(total / 60);
  const rest = total - minutes * 60;
  const whole = Math.floor(rest);
  const frac = Math.round((rest - whole) * 100);
  const fracStr = frac === 100 ? '00' : String(frac).padStart(2, '0');
  const secs = frac === 100 ? whole + 1 : whole;
  return decimals === 2
    ? `${minutes}:${String(secs).padStart(2, '0')}.${fracStr}`
    : `${minutes}:${String(secs).padStart(2, '0')}`;
}

export function formatDelta(seconds: number): string {
  const sign = seconds < 0 ? '−' : '+';
  return `${sign}${Math.abs(seconds).toFixed(2)}`;
}
