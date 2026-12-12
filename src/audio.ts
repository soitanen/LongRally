import { clamp } from './math';

/** Tiny synth: engine rumble, tyre noise and UI beeps. No audio files needed. */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private oscA: OscillatorNode | null = null;
  private oscB: OscillatorNode | null = null;
  private sub: OscillatorNode | null = null;
  private noiseGain: GainNode | null = null;
  private noiseFilter: BiquadFilterNode | null = null;
  private muted = false;
  private ready = false;
  private noiseBuffer: AudioBuffer | null = null;

  ensure(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;

    const ctx = new Ctor();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.8;
    master.connect(ctx.destination);
    this.master = master;

    // Engine: two detuned saws plus a sub sine through a lowpass.
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 620;
    filter.Q.value = 0.9;

    const gain = ctx.createGain();
    gain.gain.value = 0;
    filter.connect(gain);
    gain.connect(master);

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.value = 70;
    const oscB = ctx.createOscillator();
    oscB.type = 'sawtooth';
    oscB.frequency.value = 103;
    oscB.detune.value = 7;

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.value = 35;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.35;

    oscA.connect(filter);
    oscB.connect(filter);
    sub.connect(subGain);
    subGain.connect(filter);
    oscA.start();
    oscB.start();
    sub.start();

    // Tyres and wind: filtered white noise.
    const length = Math.floor(ctx.sampleRate * 2);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      last = last * 0.62 + white * 0.38;
      data[i] = last;
    }
    this.noiseBuffer = buffer;

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.frequency.value = 900;
    noiseFilter.Q.value = 0.7;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0;
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(master);
    noise.start();

    this.engineFilter = filter;
    this.engineGain = gain;
    this.oscA = oscA;
    this.oscB = oscB;
    this.sub = sub;
    this.noiseGain = noiseGain;
    this.noiseFilter = noiseFilter;
    this.ready = true;
  }

  get isReady(): boolean {
    return this.ready;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.8, this.ctx.currentTime, 0.05);
    }
    return this.muted;
  }

  update(params: {
    speed: number;
    throttle: number;
    brake: number;
    roughness: number;
    slip: number;
    /** Real engine RPM (e.g. 850..6000) or normalized 0..1. */
    rpm: number;
    paused: boolean;
    /** Replay spatialisation: distance attenuation and Doppler pitch shift. */
    spatial?: { distance: number; doppler: number };
  }): void {
    if (!this.ready || !this.ctx) return;
    const { speed, throttle, roughness, slip, paused } = params;
    const attenuation = params.spatial
      ? clamp(1 / (1 + params.spatial.distance / 12), 0.06, 1)
      : 1;
    const doppler = params.spatial ? clamp(params.spatial.doppler, 0.85, 1.15) : 1;
    // Accept both real rpm and legacy normalized rpm.
    const realRpm = params.rpm > 10 ? params.rpm : 800 + params.rpm * 5200;
    const rpmNorm = clamp((realRpm - 800) / 5200, 0, 1);
    const t = this.ctx.currentTime;
    const speedNorm = clamp(speed / 45, 0, 1);

    // 4-cylinder-ish base frequency derived from RPM.
    // 6000 rpm / 60 * 2 (4-cyl fires twice per rev) = 200 Hz fundamental; use lower for cabin rumble.
    const freq = (28 + realRpm * 0.018 + throttle * 6) * doppler;
    this.oscA?.frequency.setTargetAtTime(freq, t, 0.06);
    this.oscB?.frequency.setTargetAtTime(freq * 2.01, t, 0.06);
    this.sub?.frequency.setTargetAtTime(freq * 0.5, t, 0.08);
    this.engineFilter?.frequency.setTargetAtTime(
      (260 + rpmNorm * 900 + throttle * 700 + roughness * 80) * doppler,
      t,
      0.08,
    );
    this.engineGain?.gain.setTargetAtTime(
      (paused ? 0.004 : 0.012 + throttle * 0.045 + rpmNorm * 0.018 + (throttle < 0.05 ? rpmNorm * 0.008 : 0)) * attenuation,
      t,
      0.07,
    );

    const tyreNoise = clamp(speedNorm * 0.85 + slip * 0.9, 0, 1) * roughness;
    this.noiseGain?.gain.setTargetAtTime(
      (paused ? 0 : 0.004 + tyreNoise * 0.055 + speedNorm * 0.008) * attenuation,
      t,
      0.08,
    );
    this.noiseFilter?.frequency.setTargetAtTime(
      450 + speedNorm * 1000 + roughness * 700,
      t,
      0.12,
    );
  }

  beep(freq: number, duration: number, volume = 0.16, type: OscillatorType = 'sine'): void {
    if (!this.ready || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(volume, ctx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start();
    osc.stop(ctx.currentTime + duration + 0.03);
  }

  countdownTick(go: boolean): void {
    this.beep(go ? 880 : 520, go ? 0.3 : 0.12, go ? 0.2 : 0.12, go ? 'triangle' : 'square');
  }

  checkpoint(): void {
    this.beep(980, 0.1, 0.12, 'triangle');
    window.setTimeout(() => this.beep(1320, 0.12, 0.1, 'triangle'), 90);
  }

  splitGain(): void {
    this.beep(760, 0.09, 0.1, 'triangle');
  }

  splitLoss(): void {
    this.beep(320, 0.14, 0.11, 'square');
  }

  finish(): void {
    const notes = [523, 659, 784, 1046];
    notes.forEach((freq, i) => {
      window.setTimeout(() => this.beep(freq, 0.26, 0.13, 'triangle'), i * 120);
    });
  }

  penalty(): void {
    this.beep(190, 0.22, 0.14, 'sawtooth');
  }
}
