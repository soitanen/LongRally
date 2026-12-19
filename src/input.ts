export interface Controls {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
  /** Analog gamepad trigger: pass straight through to physics, no pedal ramp. */
  analogThrottle: boolean;
  analogBrake: boolean;
}

const STEER_KEYS_LEFT = ['KeyA', 'ArrowLeft'];
const STEER_KEYS_RIGHT = ['KeyD', 'ArrowRight'];
const THROTTLE_KEYS = ['KeyW', 'ArrowUp'];
const BRAKE_KEYS = ['KeyS', 'ArrowDown'];

export class Input {
  private down = new Set<string>();
  private pressed = new Set<string>();
  private padIndex: number | null = null;

  constructor() {
    window.addEventListener('keydown', (event) => {
      if (
        event.code.startsWith('Arrow') ||
        event.code === 'Space' ||
        event.code === 'Backspace'
      ) {
        event.preventDefault();
      }
      if (!this.down.has(event.code)) this.pressed.add(event.code);
      this.down.add(event.code);
    });

    window.addEventListener('keyup', (event) => {
      this.down.delete(event.code);
    });

    window.addEventListener('blur', () => {
      this.down.clear();
    });

    window.addEventListener('gamepadconnected', (event) => {
      this.padIndex = (event as GamepadEvent).gamepad.index;
    });
    window.addEventListener('gamepaddisconnected', () => {
      this.padIndex = null;
    });
  }

  isDown(code: string): boolean {
    return this.down.has(code);
  }

  wasPressed(code: string): boolean {
    return this.pressed.has(code);
  }

  endFrame(): void {
    this.pressed.clear();
  }

  readControls(): Controls {
    let throttle = 0;
    let brake = 0;
    let steer = 0;
    let handbrake = false;
    let analogThrottle = false;
    let analogBrake = false;

    if (THROTTLE_KEYS.some((k) => this.down.has(k))) throttle = 1;
    if (BRAKE_KEYS.some((k) => this.down.has(k))) brake = 1;
    if (STEER_KEYS_LEFT.some((k) => this.down.has(k))) steer -= 1;
    if (STEER_KEYS_RIGHT.some((k) => this.down.has(k))) steer += 1;
    if (this.down.has('Space')) handbrake = true;

    if (this.padIndex !== null && typeof navigator.getGamepads === 'function') {
      const pad = navigator.getGamepads()[this.padIndex];
      if (pad) {
        const axis = pad.axes[0] ?? 0;
        if (Math.abs(axis) > 0.12) steer = Math.sign(axis) * ((Math.abs(axis) - 0.12) / 0.88);
        const rt = pad.buttons[7]?.value ?? 0;
        const lt = pad.buttons[6]?.value ?? 0;
        if (rt > 0.02) { throttle = rt; analogThrottle = true; }
        if (lt > 0.02) { brake = lt; analogBrake = true; }
        if (pad.buttons[0]?.pressed) { throttle = Math.max(throttle, 1); analogThrottle = false; }
        if (pad.buttons[1]?.pressed) { brake = Math.max(brake, 1); analogBrake = false; }
        if (pad.buttons[4]?.pressed || pad.buttons[5]?.pressed) handbrake = true;
      }
    }

    return {
      throttle,
      brake,
      steer: Math.max(-1, Math.min(1, steer)),
      handbrake,
      analogThrottle,
      analogBrake,
    };
  }
}
