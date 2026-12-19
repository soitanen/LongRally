import type { CarState, WheelLoadsInfo } from './physics';
import { clamp } from './math';
import { formatDelta, formatTime, type BestRecord } from './storage';
import { sampleAtS, type PaceNote, type Track } from './track';
import type { CustomTrackMeta } from './custom';

/** Raw player input and the value actually sent to the vehicle model. */
export interface ControlVisual {
  steer: number;
  throttle: number;
  brake: number;
  clutch?: number;
}

export interface HudUpdate {
  car: CarState;
  /** Keyboard/joystick input before assists and pedal ramps. */
  rawControls?: ControlVisual;
  /** Steering/pedals after assists — marked blue on the bars. */
  effectiveControls?: ControlVisual;
  /** Current vertical load per wheel (kg-force) and car mass. */
  wheelLoads?: WheelLoadsInfo;
  s: number;
  time: number;
  surfaceLabel: string;
  /** Grip coefficient of the current surface. */
  grip: number;
  offRoad: boolean;
  gear: number;
  cpDone: number;
  cpTotal: number;
  notes: PaceNote[];
  finishS: number;
  /** Main camera scale, CSS pixels per metre. */
  cameraZoom: number;
  /** Camera direction (movement/track), radians. Used to orient minimap. */
  viewHeading: number;
  /** Active car redline for tacho coloring. */
  redlineRpm: number;
  /** Current terrain altitude under car, metres. */
  altitude?: number;
}

export interface ResultsData {
  track: Track;
  time: number;
  splits: number[];
  compare: BestRecord | null;
  isBest: boolean;
  penalties: number;
}

export interface AssistConfigView {
  enabled: boolean;
  steering: boolean;
  traction: boolean;
  drift: boolean;
  brakes: boolean;
  reverseSpin: boolean;
  yawStability: boolean;
  strengths: { steering: number; traction: number; drift: number; brakes: number };
  reach: number;
  slipStart: number;
}

export interface MenuCarOption {
  id: string;
  label: string;
}

export interface MenuOptions {
  /** Stages saved from the editor, newest first. */
  customTracks: CustomTrackMeta[];
  /** Highlighted custom stage, when the player is looking at one. */
  customSelectedId: string | null;
  /** Selectable cars. */
  cars: MenuCarOption[];
  /** Currently selected car id. */
  selectedCarId: string;
}

const MAP_W = 600;
const MAP_H = 400;
/** The local map shows this many times more world than the main view. */
const MAP_ZOOM_OUT = 7;
const GRIP_SIZE = 240;
const GRIP_TRAIL = 36;

export class Hud {
  private track: Track | null = null;
  private mapCtx: CanvasRenderingContext2D | null = null;
  private gripCtx: CanvasRenderingContext2D | null = null;
  private gripLat = 0;
  private gripLong = 0;
  private gripTrail: number[] = [];
  private cpDone = 0;
  private cpTotal = 0;
  private lastNoteKey = '';
  private toastTimer = 0;
  private deltaTimer = 0;
  private readonly els: Record<string, HTMLElement>;
  private redlineRpm = 6000;

  readonly overlay: HTMLDivElement;
  readonly hud: HTMLDivElement;

  constructor() {
    this.hud = byId('hud') as HTMLDivElement;
    this.overlay = byId('overlay') as HTMLDivElement;
    this.els = {
      stageName: byId('stage-name'),
      stageSeed: byId('stage-seed'),
      stageTime: byId('stage-time'),
      delta: byId('delta'),
      speed: byId('speed'),
      gear: byId('gear'),
      surface: byId('surface'),
      progressFill: byId('progress-fill'),
      progressDist: byId('progress-dist'),
      cpStatus: byId('cp-status'),
      cpLabel: byId('cp-label'),
      noteDir: byId('note-dir'),
      noteSev: byId('note-sev'),
      noteDist: byId('note-dist'),
      noteAfter: byId('note-after'),
      noteChev: byId('note-chev'),
      toast: byId('toast'),
      gripTotal: byId('grip-total'),
      gripCoef: byId('grip-coef'),
      gripAlt: document.getElementById('grip-alt') as HTMLElement,
      gripSurface: byId('grip-surface'),
      assistMaster: byId('assist-master'),
      assistState: byId('assist-state'),
      assistOnSteering: byId('assist-on-steering'),
      assistOnTraction: byId('assist-on-traction'),
      assistOnDrift: byId('assist-on-drift'),
      assistOnBrakes: byId('assist-on-brakes'),
      assistOnReverseSpin: byId('assist-on-reverse-spin'),
      assistOnYawStability: byId('assist-on-yaw-stability'),
      assistValSteering: byId('assist-val-steering'),
      assistValTraction: byId('assist-val-traction'),
      assistValDrift: byId('assist-val-drift'),
      assistValBrakes: byId('assist-val-brakes'),
      assistReach: byId('assist-reach'),
      assistSlip: byId('assist-slip'),
      assistOutSteering: byId('assist-out-steering'),
      assistOutTraction: byId('assist-out-traction'),
      assistOutDrift: byId('assist-out-drift'),
      assistOutBrakes: byId('assist-out-brakes'),
      assistOutReach: byId('assist-out-reach'),
      assistOutSlip: byId('assist-out-slip'),
      cameraName: byId('camera-name'),
      cameraFov: byId('camera-fov'),
      cameraFovVal: byId('camera-fov-val'),
      inputSource: byId('input-source'),
      steerRotor: byId('wheel-rotor'),
      steerRaw: byId('steer-raw-mark'),
      steerEff: byId('steer-eff-mark'),
      clutchFill: byId('pedal-clutch-fill'),
      clutchEff: byId('pedal-clutch-eff'),
      brakeFill: byId('pedal-brake-fill'),
      brakeEff: byId('pedal-brake-eff'),
      throttleFill: byId('pedal-throttle-fill'),
      throttleEff: byId('pedal-throttle-eff'),
      wheelMass: byId('wheel-mass'),
      wheelFlKg: byId('wheel-fl-kg'),
      wheelFrKg: byId('wheel-fr-kg'),
      wheelRlKg: byId('wheel-rl-kg'),
      wheelRrKg: byId('wheel-rr-kg'),
      wheelFlPct: byId('wheel-fl-pct'),
      wheelFrPct: byId('wheel-fr-pct'),
      wheelRlPct: byId('wheel-rl-pct'),
      wheelRrPct: byId('wheel-rr-pct'),
      wheelFlBar: byId('wheel-fl-bar'),
      wheelFrBar: byId('wheel-fr-bar'),
      wheelRlBar: byId('wheel-rl-bar'),
      wheelRrBar: byId('wheel-rr-bar'),
    };

    const minimap = byId('minimap') as HTMLCanvasElement;
    minimap.width = MAP_W;
    minimap.height = MAP_H;
    this.mapCtx = minimap.getContext('2d');

    const grip = byId('grip-circle') as HTMLCanvasElement;
    grip.width = GRIP_SIZE;
    grip.height = GRIP_SIZE;
    this.gripCtx = grip.getContext('2d');
    this.bindAssists();
  }

  /** Current values from the assist panel; emitted on every change. */
  getAssistConfig(): AssistConfigView {
    const num = (el: HTMLElement) => Number((el as HTMLInputElement).value);
    return {
      enabled: this.assistEnabled,
      steering: (this.els.assistOnSteering as HTMLInputElement).checked,
      traction: (this.els.assistOnTraction as HTMLInputElement).checked,
      drift: (this.els.assistOnDrift as HTMLInputElement).checked,
      brakes: (this.els.assistOnBrakes as HTMLInputElement).checked,
      reverseSpin: (this.els.assistOnReverseSpin as HTMLInputElement).checked,
      yawStability: (this.els.assistOnYawStability as HTMLInputElement).checked,
      strengths: {
        steering: num(this.els.assistValSteering),
        traction: num(this.els.assistValTraction),
        drift: num(this.els.assistValDrift),
        brakes: num(this.els.assistValBrakes),
      },
      reach: num(this.els.assistReach),
      slipStart: num(this.els.assistSlip),
    };
  }

  /** Apply a config coming from debug hooks and keep the sliders in sync. */
  applyAssistConfig(config: Partial<AssistConfigView>): void {
    if (config.enabled !== undefined) {
      this.assistEnabled = config.enabled;
      for (const el of [
        this.els.assistOnSteering, this.els.assistOnTraction, this.els.assistOnDrift, this.els.assistOnBrakes,
        this.els.assistOnReverseSpin, this.els.assistOnYawStability,
      ]) (el as HTMLInputElement).checked = config.enabled;
    }
    const setCheck = (el: HTMLElement, value: boolean | undefined) => {
      if (value !== undefined) (el as HTMLInputElement).checked = value;
    };
    const setRange = (el: HTMLElement, value: number | undefined) => {
      if (value !== undefined) (el as HTMLInputElement).value = String(value);
    };
    setCheck(this.els.assistOnSteering, config.steering);
    setCheck(this.els.assistOnTraction, config.traction);
    setCheck(this.els.assistOnDrift, config.drift);
    setCheck(this.els.assistOnBrakes, config.brakes);
    setCheck(this.els.assistOnReverseSpin, config.reverseSpin);
    setCheck(this.els.assistOnYawStability, config.yawStability);
    setRange(this.els.assistValSteering, config.strengths?.steering);
    setRange(this.els.assistValTraction, config.strengths?.traction);
    setRange(this.els.assistValDrift, config.strengths?.drift);
    setRange(this.els.assistValBrakes, config.strengths?.brakes);
    setRange(this.els.assistReach, config.reach);
    setRange(this.els.assistSlip, config.slipStart);
    this.emitAssistConfig();
  }

  private assistEnabled = false;

  /** Keep the camera FOV widget in sync with the active preset. */
  setCameraMode(mode: number, fov: number): void {
    const names = ['Погоня', 'Дальняя', 'Капот', 'Дашборд'];
    this.els.cameraName.textContent = names[mode] ?? `Камера ${mode + 1}`;
    (this.els.cameraFov as HTMLInputElement).value = String(Math.round(fov));
    this.els.cameraFovVal.textContent = `${Math.round(fov)}°`;
  }

  private emitAssistConfig(): void {
    (this.els.assistOutSteering as HTMLOutputElement).textContent = Number((this.els.assistValSteering as HTMLInputElement).value).toFixed(2);
    (this.els.assistOutTraction as HTMLOutputElement).textContent = Number((this.els.assistValTraction as HTMLInputElement).value).toFixed(2);
    (this.els.assistOutDrift as HTMLOutputElement).textContent = Number((this.els.assistValDrift as HTMLInputElement).value).toFixed(2);
    (this.els.assistOutBrakes as HTMLOutputElement).textContent = Number((this.els.assistValBrakes as HTMLInputElement).value).toFixed(2);
    (this.els.assistOutReach as HTMLOutputElement).textContent = Number((this.els.assistReach as HTMLInputElement).value).toFixed(2);
    (this.els.assistOutSlip as HTMLOutputElement).textContent = Number((this.els.assistSlip as HTMLInputElement).value).toFixed(2);
    this.els.assistMaster.textContent = this.assistEnabled ? 'ВЫКЛЮЧИТЬ ВСЕ' : 'ВКЛЮЧИТЬ ВСЕ';
    this.els.assistState.textContent = this.assistEnabled ? 'ВКЛ' : 'ВЫКЛ';
    this.els.assistState.className = this.assistEnabled ? 'assist-state on' : 'assist-state';
    this.hud.dispatchEvent(new CustomEvent('assistconfig', { detail: this.getAssistConfig() }));
  }

  private bindAssists(): void {
    this.els.cameraFov.addEventListener('input', () => {
      const fov = Number((this.els.cameraFov as HTMLInputElement).value);
      this.els.cameraFovVal.textContent = `${fov}°`;
      this.hud.dispatchEvent(new CustomEvent('camerafov', { detail: fov }));
    });
    const toggles = [
      this.els.assistOnSteering, this.els.assistOnTraction, this.els.assistOnDrift, this.els.assistOnBrakes,
      this.els.assistOnReverseSpin, this.els.assistOnYawStability,
    ];
    this.els.assistMaster.addEventListener('click', () => {
      const enabled = !this.assistEnabled;
      for (const el of toggles) (el as HTMLInputElement).checked = enabled;
      this.assistEnabled = enabled;
      this.emitAssistConfig();
    });
    for (const el of toggles) {
      el.addEventListener('input', () => {
        this.assistEnabled = toggles.some((t) => (t as HTMLInputElement).checked);
        this.emitAssistConfig();
      });
    }
    for (const el of [
      this.els.assistValSteering, this.els.assistValTraction, this.els.assistValDrift, this.els.assistValBrakes,
      this.els.assistReach, this.els.assistSlip,
    ]) {
      el.addEventListener('input', () => this.emitAssistConfig());
    }
    this.emitAssistConfig();
  }

  setStage(track: Track): void {
    this.track = track;
    this.cpTotal = track.checkpoints.length;
    this.cpDone = 0;
    this.els.stageName.textContent = track.name;
    this.els.stageSeed.textContent = track.customId ? 'своя' : `#${track.seed}`;
    this.lastNoteKey = '';
  }

  setHudVisible(visible: boolean): void {
    this.hud.classList.toggle('hidden', !visible);
  }

  resetRun(): void {
    this.cpDone = 0;
    this.lastNoteKey = '';
    this.els.stageTime.textContent = '0:00.00';
    this.els.delta.textContent = '';
    this.els.delta.className = 'delta';
    this.els.noteDir.textContent = '?';
    this.els.noteSev.textContent = '';
    this.els.noteDist.textContent = '';
    this.els.noteAfter.textContent = '';
    this.els.speed.textContent = '0';
    this.els.progressFill.style.width = '0%';
    this.gripLat = 0;
    this.gripLong = 0;
    this.gripTrail.length = 0;
    this.hideToast();
    window.clearTimeout(this.deltaTimer);
  }

  /** Steering wheel angle and pedal bars: orange = input, blue = physics. */
  private updateControlsVisual(raw?: ControlVisual, effective?: ControlVisual): void {
    const r = raw ?? { steer: 0, throttle: 0, brake: 0, clutch: 0 };
    const e = effective ?? r;
    const rawAngle = (clamp(r.steer, -1, 1) * 135).toFixed(1);
    const effAngle = (clamp(e.steer, -1, 1) * 135).toFixed(1);
    this.els.steerRotor.setAttribute('transform', `rotate(${rawAngle} 50 50)`);
    this.els.steerRaw.setAttribute('transform', `rotate(${rawAngle} 50 50)`);
    const corrected = Math.abs(e.steer - r.steer) > 0.015;
    this.els.steerEff.style.opacity = corrected ? '1' : '0';
    if (corrected) this.els.steerEff.setAttribute('transform', `rotate(${effAngle} 50 50)`);

    const pedal = (fill: HTMLElement, mark: HTMLElement, rawValue: number, effValue: number) => {
      const pct = (v: number) => `${(clamp(Math.abs(v), 0, 1) * 100).toFixed(1)}%`;
      fill.style.width = pct(rawValue);
      mark.style.left = pct(effValue);
    };
    pedal(this.els.clutchFill, this.els.clutchEff, r.clutch ?? 0, e.clutch ?? 0);
    pedal(this.els.brakeFill, this.els.brakeEff, r.brake, e.brake);
    pedal(this.els.throttleFill, this.els.throttleEff, r.throttle, e.throttle);
    this.els.inputSource.textContent = 'ИГРОК';
  }

  /** Wheel load panel: kg-force rounded to 1 kg, percent of car mass on each bar. */
  private updateWheelLoads(loads?: WheelLoadsInfo): void {
    if (!loads) return;
    const mass = Math.max(1, loads.mass);
    this.els.wheelMass.textContent = `${Math.round(mass)} кг`;
    const cells: Array<[HTMLElement, HTMLElement, HTMLElement]> = [
      [this.els.wheelFlKg, this.els.wheelFlPct, this.els.wheelFlBar],
      [this.els.wheelFrKg, this.els.wheelFrPct, this.els.wheelFrBar],
      [this.els.wheelRlKg, this.els.wheelRlPct, this.els.wheelRlBar],
      [this.els.wheelRrKg, this.els.wheelRrPct, this.els.wheelRrBar],
    ];
    for (let i = 0; i < 4; i++) {
      const kg = Math.max(0, loads.wheels[i] ?? 0);
      const pct = (kg / mass) * 100;
      const [kgEl, pctEl, barEl] = cells[i];
      kgEl.textContent = `${Math.round(kg)} кг`;
      pctEl.textContent = `${Math.round(pct)}%`;
      // Bar scale: 0–50 % of car mass fills the column (rest load ~25 % = half).
      barEl.style.height = `${Math.min(100, (pct / 50) * 100).toFixed(1)}%`;
    }
  }

  update(info: HudUpdate): void {
    this.updateControlsVisual(info.rawControls, info.effectiveControls);
    this.updateWheelLoads(info.wheelLoads);
    this.els.stageTime.textContent = formatTime(info.time);
    this.els.speed.textContent = String(Math.round(Math.hypot(info.car.vx, info.car.vy) * 3.6));
    const gearLabel = info.car.gear < 0 ? 'R' : info.car.gear === 0 ? 'N' : String(info.car.gear);
    this.els.gear.textContent = gearLabel;
    const gearBig = document.getElementById('gear-big');
    if (gearBig) gearBig.textContent = gearLabel;
    this.els.surface.textContent = info.surfaceLabel;
    this.els.surface.classList.toggle('offroad', info.offRoad);
    this.redlineRpm = info.redlineRpm || this.redlineRpm;
    const rpm = Math.max(0, info.car.rpm);
    const trpm = document.getElementById('tacho-rpm');
    if (trpm) trpm.textContent = String(Math.round(rpm));
    this.drawTacho(rpm);

    const track = this.track;
    if (track) {
      const pct = Math.max(0, Math.min(100, (info.s / track.length) * 100));
      this.els.progressFill.style.width = `${pct.toFixed(2)}%`;
      this.els.progressDist.textContent = `${(Math.min(info.s, track.length) / 1000).toFixed(1)} / ${(track.length / 1000).toFixed(1)} км`;
    }

    if (this.cpDone !== info.cpDone) this.cpDone = info.cpDone;
    const cpText = info.cpTotal > 0 ? `КП ${this.cpDone}/${info.cpTotal}` : 'КП нет';
    if (this.els.cpStatus.textContent !== cpText) this.els.cpStatus.textContent = cpText;
    if (this.els.cpLabel.textContent !== cpText) this.els.cpLabel.textContent = cpText;

    this.updateNote(info.notes, info.s, info.finishS);
    this.updateGrip(info.car, info.grip, info.surfaceLabel);
    if (this.els.gripAlt) this.els.gripAlt.textContent = `H: ${(info.altitude ?? 0).toFixed(1)} м`;
    this.drawMinimap(info);
  }

  showMenu(track: Track, best: BestRecord | null, options: MenuOptions): void {
    this.overlay.dataset.mode = 'menu';
    const gravel = track.samples.filter((s) => s.surface === 'gravel').length;
    const gravelPct = Math.round((gravel / track.samples.length) * 100);
    const tarmacPct = 100 - gravelPct;
    const custom = track.customId !== undefined;
    const chips = options.customTracks.length
      ? options.customTracks
          .map(
            (meta) => `
              <div class="track-chip${meta.id === options.customSelectedId ? ' active' : ''}">
                <button class="track-pick" type="button" data-track="${escapeHtml(meta.id)}" title="Открыть «${escapeHtml(meta.name)}»">
                  <b>${escapeHtml(meta.name)}</b>
                  <span>${(meta.length / 1000).toFixed(2)} км · ${meta.gravelPct}% гравия</span>
                </button>
                <button class="track-del" type="button" data-delete-track="${escapeHtml(meta.id)}" title="Удалить">✕</button>
              </div>`,
          )
          .join('')
      : '<div class="tracks-empty">Своих трасс пока нет — соберите свою в редакторе.</div>';

    this.overlay.innerHTML = `
      <div class="screen menu-screen">
        <div class="brand">
          <div class="brand-kicker">СПЕЦУЧАСТОК НА ВРЕМЯ</div>
          <h1>LONG<span>RALLY</span></h1>
          <div class="brand-sub">
            Один спецучасток длиной ${(track.length / 1000).toFixed(1)} км, без соперников и трафика.
            Читай стенограмму — гони аккуратно и не пропусти контрольные точки.
          </div>
        </div>
        <div class="stage-card">
          <div class="stage-card-head">
            <span class="tag">${custom ? 'СВОЯ' : 'СУ 1'}</span>
            <span class="stage-title">${escapeHtml(track.name)}</span>
            <span class="seed">${custom ? 'из редактора' : `seed ${track.seed}`}</span>
          </div>
          <div class="stage-stats">
            <div><b>${(track.length / 1000).toFixed(1)}</b><span>длина<br />спецучастка</span></div>
            <div><b>${track.notes.length}</b><span>поворотов<br />в стенограмме</span></div>
            <div><b>${gravelPct}%</b><span>гравий</span></div>
            <div><b>${tarmacPct}%</b><span>асфальт</span></div>
          </div>
          <div class="best-line">
            ${best ? `Лучшее время: <b>${formatTime(best.time)}</b> — призрак на трассе` : 'Лучшего времени ещё нет'}
          </div>
        </div>
        <div class="car-select">
          <div class="tracks-head"><span>Автомобиль</span></div>
          <div class="car-row">
            ${options.cars.map((car) => `
              <button class="car-pick${car.id === options.selectedCarId ? ' active' : ''}" type="button" data-car="${escapeHtml(car.id)}">${escapeHtml(car.label)}</button>
            `).join('')}
          </div>
        </div>
        <div class="custom-tracks">
          <div class="tracks-head">
            <span>Мои трассы${options.customTracks.length ? ` (${options.customTracks.length})` : ''}</span>
            <button class="tracks-link" type="button" data-new-random>🎲 Случайная трасса</button>
            <button class="tracks-link" type="button" data-import-track>+ Загрузить файл трассы</button>
            <input type="file" id="import-track-file" accept=".json,.longrally-track.json,application/json" hidden />
            <a class="tracks-link" href="./editor.html">+ Создать новую</a>
          </div>
          <div class="tracks-row">${chips}</div>
        </div>
        <div class="controls">
          ${ctrl('Газ', ['W', '↑'])}
          ${ctrl('Тормоз / назад', ['S', '↓'])}
          ${ctrl('Руль', ['A', 'D'])}
          ${ctrl('Ручник', ['Space'])}
          ${ctrl('На трассу (+5 с)', ['C'])}
          ${ctrl('Рестарт', ['R'])}
          ${ctrl('Пауза / меню', ['Esc', 'Tab'])}
          ${ctrl('Звук', ['M'])}
        </div>
        <div class="start-hint pulse">Нажмите <kbd>Enter</kbd> или кликните, чтобы выйти на старт</div>
        <div class="menu-foot">${custom ? `Своя трасса · ${track.customId}` : `Сгенерированный маршрут · seed=${track.seed}`} · лучший результат сохраняется в браузере</div>
      </div>
    `;

    this.overlay.querySelector<HTMLButtonElement>('[data-new-random]')?.addEventListener('click', () => {
      this.overlay.dispatchEvent(new CustomEvent('newrandomtrack'));
    });
    this.overlay.querySelector<HTMLButtonElement>('[data-import-track]')?.addEventListener('click', () => {
      (this.overlay.querySelector<HTMLInputElement>('#import-track-file'))?.click();
    });
    this.overlay.querySelector<HTMLInputElement>('#import-track-file')?.addEventListener('change', (event) => {
      const input = event.currentTarget as HTMLInputElement;
      const file = input.files?.[0];
      input.value = '';
      if (file) this.overlay.dispatchEvent(new CustomEvent('importtrackfile', { detail: file }));
    });
    this.overlay.querySelectorAll<HTMLButtonElement>('[data-track]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const id = button.dataset.track;
        button.blur();
        if (id) this.overlay.dispatchEvent(new CustomEvent('picktrack', { detail: id }));
      });
    });
    this.overlay.querySelectorAll<HTMLButtonElement>('[data-delete-track]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const id = button.dataset.deleteTrack;
        button.blur();
        if (id) this.overlay.dispatchEvent(new CustomEvent('deletetrack', { detail: id }));
      });
    });
    this.overlay.querySelectorAll<HTMLButtonElement>('[data-car]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const id = button.dataset.car;
        button.blur();
        if (id) this.overlay.dispatchEvent(new CustomEvent('pickcar', { detail: id }));
      });
    });
  }

  showLoading(text = 'Загрузка спецучастка…'): void {
    this.overlay.dataset.mode = 'loading';
    this.overlay.innerHTML = `
      <div class="screen loading-screen">
        <div class="loading-ring"></div>
        <div class="loading-text">${text}</div>
      </div>
    `;
  }

  showCountdown(label: string, go: boolean): void {
    this.overlay.dataset.mode = 'countdown';
    this.overlay.innerHTML = `
      <div class="screen countdown-screen">
        <div class="countdown-label">${go ? 'СТАРТ' : 'ПРИГОТОВЬТЕСЬ'}</div>
        <div class="countdown-num${go ? ' go' : ''}">${label}</div>
      </div>
    `;
  }

            showPause(time: number): void {
    this.overlay.dataset.mode = 'pause';
    this.overlay.innerHTML = `
      <div class="screen card-screen">
        <div class="kicker">ЗАЕЗД ОСТАНОВЛЕН</div>
        <h2>ПАУЗА</h2>
        <div class="sub">Время: ${formatTime(time)}</div>
        <div class="result-actions">
          <button class="primary" id="btn-resume" type="button">Продолжить (Esc)</button>
          <button id="btn-restart-pause" type="button">Заново (R)</button>
          <button id="btn-menu-pause" type="button">В меню (Tab)</button>
        </div>
      </div>
    `;
    this.overlay.querySelector('#btn-resume')?.addEventListener('click', () => { this.overlay.dispatchEvent(new CustomEvent('resume')); });
    this.overlay.querySelector('#btn-restart-pause')?.addEventListener('click', () => { this.overlay.dispatchEvent(new CustomEvent('restart')); });
    this.overlay.querySelector('#btn-menu-pause')?.addEventListener('click', () => { this.overlay.dispatchEvent(new CustomEvent('menu')); });
  }

    showResults(data: ResultsData): void {
    const { track, time, splits, compare, isBest, penalties } = data;
    this.overlay.dataset.mode = 'results';
    const diff = compare ? time - compare.time : null;
    const diffClass = diff === null ? 'neutral' : diff <= 0 ? 'good' : 'bad';
    const diffText = diff === null ? 'Первый результат на трассе' : diff <= 0 ? `${formatDelta(diff)} к лучшему времени` : `+${formatDelta(diff).replace('+', '')} к лучшему времени`;
    const rows = track.checkpoints.map((cp, i) => {
        const t = splits[i]; const ref = compare?.splits[i];
        const d = t !== undefined && ref !== undefined ? t - ref : null;
        const cls = d === null ? '' : d <= 0 ? 'good' : 'bad';
        return `<tr><td>КП ${i + 1}</td><td>${t === undefined ? '—' : formatTime(t)}</td><td class="${cls}">${d === null ? '—' : formatDelta(d)}</td></tr>`;
      }).join('');
    const penaltyRow = penalties ? `<div class="penalty">Штраф: +${penalties.toFixed(1)} с (возврат на трассу)</div>` : '';
    this.overlay.innerHTML = `<div class="screen card-screen results-screen">
        <div class="kicker">${track.customId ? 'СВОЯ ТРАССА' : 'СУ 1'} · ${escapeHtml(track.name)}</div>
        <h2>ФИНИШ</h2>
        <div class="finish-time ${isBest ? 'best' : ''}">${formatTime(time)}</div>
        <div class="finish-diff ${diffClass}">${diffText}</div>
        ${penaltyRow}
        <table class="splits"><thead><tr><th></th><th>время</th><th>дельта</th></tr></thead><tbody>${rows}<tr class="finish-row"><td>Финиш</td><td>${formatTime(time)}</td><td class="${diffClass}">${diff === null ? '—' : formatDelta(diff)}</td></tr></tbody></table>
        <div class="result-actions"><button class="primary" id="btn-restart" type="button">Ещё раз (R)</button><button id="btn-menu" type="button">В меню (Tab)</button>${!track.customId ? `<button id="btn-new" type="button">Новый СУ (N)</button>` : ''}</div>
        <div class="best-note">${isBest ? 'Новый лучший результат — призрак сохранён.' : compare ? `Лучшее время: ${formatTime(compare.time)}` : ''}</div>
      </div>`;
    this.overlay.querySelector('#btn-restart')?.addEventListener('click', () => { this.overlay.dispatchEvent(new CustomEvent('restart')); });
    this.overlay.querySelector('#btn-menu')?.addEventListener('click', () => { this.overlay.dispatchEvent(new CustomEvent('menu')); });
    this.overlay.querySelector('#btn-new')?.addEventListener('click', () => { this.overlay.dispatchEvent(new CustomEvent('newstage')); });
  }

  hideOverlay(): void {
    this.overlay.dataset.mode = '';
    this.overlay.innerHTML = '';
  }

  showSplitInfo(label: string, splitTime: number, delta: number | null): void {
    window.clearTimeout(this.deltaTimer);
    const base = `${label} ${formatTime(splitTime)}`;
    if (delta === null) {
      this.els.delta.textContent = base;
      this.els.delta.className = 'delta';
    } else {
      this.els.delta.textContent = `${base} ${formatDelta(delta)}`;
      this.els.delta.className = `delta ${delta <= 0 ? 'good' : 'bad'}`;
    }
    this.deltaTimer = window.setTimeout(() => {
      this.els.delta.textContent = '';
      this.els.delta.className = 'delta';
    }, 4200);
  }

  clearSplitInfo(): void {
    window.clearTimeout(this.deltaTimer);
    this.els.delta.textContent = '';
    this.els.delta.className = 'delta';
  }

  showToast(text: string, tone: 'info' | 'warn' = 'info'): void {
    const toast = this.els.toast;
    toast.textContent = text;
    toast.className = `toast show ${tone === 'warn' ? 'warn' : ''}`;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.hideToast(), 2200);
  }

  private hideToast(): void {
    window.clearTimeout(this.toastTimer);
    this.els.toast.className = 'toast';
  }

  private updateNote(notes: PaceNote[], s: number, finishS: number): void {
    let idx = notes.findIndex((note) => s < note.s + Math.max(24, note.lengthM * 0.72));
    const isFinish = idx < 0;
    const note = isFinish ? null : notes[idx];
    const next = !isFinish ? notes[idx + 1] : undefined;

    let html = '';
    let color = 'var(--good)';

    if (!note) {
      const toFinish = Math.max(0, Math.round((finishS - s) / 10) * 10);
      html = `<span class="note-num">${toFinish}</span> <span class="note-num">Финиш</span>`;
      color = 'var(--good)';
    } else {
      const distM = Math.max(0, Math.round((note.s - s) / 10) * 10);
      const cur = `${note.dir > 0 ? 'Пр' : 'Лв'}${note.severity}`;
      if (next) {
        const exitS = note.s + (note.lengthM ?? 0);
        const gap = Math.max(0, Math.round((next.s - exitS) / 10) * 10);
        const nxt = `${next.dir > 0 ? 'Пр' : 'Лв'}${next.severity}`;
        html = `<span class="note-num">${distM}</span> <span class="note-turn">${cur}</span> <span class="note-num">${gap}</span> <span class="note-turn">${nxt}</span>`;
      } else {
        const toFinish = Math.max(0, Math.round((finishS - (note.s + (note.lengthM ?? 0))) / 10) * 10);
        html = `<span class="note-num">${distM}</span> <span class="note-turn">${cur}</span> <span class="note-num">${toFinish}</span> <span class="note-num">Финиш</span>`;
      }

      color =
        note.severity >= 7
          ? '#ff6b57'
          : note.severity >= 5
            ? '#ff9a4a'
            : note.severity >= 3
              ? '#ffd166'
              : '#8fe0a6';
    }

    const key = `${html}|${idx}`;
    if (key === this.lastNoteKey) return;
    this.lastNoteKey = key;

    // Arrow removed by request; keep single-line pace note format.
    this.els.noteDir.textContent = '';
    this.els.noteSev.textContent = '';
    this.els.noteChev.className = 'note-chev finish';
    this.els.noteChev.style.display = 'none';
    this.els.noteDist.innerHTML = html;
    this.els.noteAfter.textContent = '';
    this.hud.querySelector('.hud-note')?.setAttribute('style', `--note-color: ${color}`);
  }

  private updateGrip(car: CarState, grip: number, surfaceLabel: string): void {
    const ctx = this.gripCtx;
    if (!ctx) return;

    const mu = Math.max(0.2, grip);
    const total = Math.hypot(car.gLat, car.gLong);
    const ratio = total / mu;
    // Outer ring is fixed at 1.0 g so grip drop on low-mu surfaces is visible.
    const gScale = 1.0;
    const toR = (g: number) => clamp(g / gScale, -1.3, 1.3) * r;

    // Light smoothing so the dot reads clearly at 60 fps; the raw physics
    // values are sampled every step and would otherwise jitter.
    this.gripLat += (car.gLat - this.gripLat) * 0.5;
    this.gripLong += (car.gLong - this.gripLong) * 0.5;
    this.gripTrail.push(this.gripLat, this.gripLong);
    if (this.gripTrail.length > GRIP_TRAIL * 2) {
      this.gripTrail.splice(0, this.gripTrail.length - GRIP_TRAIL * 2);
    }

    const size = GRIP_SIZE;
    const cx = size / 2;
    const cy = size / 2;
    const r = size * 0.36;
    ctx.clearRect(0, 0, size, size);

    // Dial face and the 0.5 g reference ring.
    const face = ctx.createRadialGradient(cx, cy, r * 0.12, cx, cy, r);
    face.addColorStop(0, 'rgba(255, 255, 255, 0.06)');
    face.addColorStop(1, 'rgba(255, 255, 255, 0.012)');
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = face;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.5, 0, Math.PI * 2);
    ctx.setLineDash([4, 7]);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(243, 235, 217, 0.16)';
    ctx.stroke();
    ctx.setLineDash([]);

    // Crosshair.
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(243, 235, 217, 0.13)';
    ctx.beginPath();
    ctx.moveTo(cx - r * 1.14, cy);
    ctx.lineTo(cx + r * 1.14, cy);
    ctx.moveTo(cx, cy - r * 1.14);
    ctx.lineTo(cx, cy + r * 1.14);
    ctx.stroke();

    // Outer ring = 1.0 g reference (fixed).
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(243, 235, 217, 0.46)';
    ctx.stroke();

    // Current surface grip limit ring (helps see grip drop vs 1g).
    const gripR = r * clamp(mu / gScale, 0.15, 1.3);
    ctx.beginPath();
    ctx.arc(cx, cy, gripR, 0, Math.PI * 2);
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = ratio > 1.01 ? 'rgba(255, 107, 87, 0.55)' : 'rgba(255, 190, 118, 0.38)';
    ctx.stroke();
    ctx.setLineDash([]);

    if (ratio > 1.01) {
      ctx.beginPath();
      ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255, 107, 87, 0.35)';
      ctx.stroke();
    }

    // Axis hints: up = throttle, down = brakes, sides = cornering.
    ctx.fillStyle = 'rgba(243, 235, 217, 0.46)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 14px "Segoe UI", system-ui, sans-serif';
    ctx.fillText('ГАЗ', cx, cy - r - 13);
    ctx.fillText('ТОРМОЗ', cx, cy + r + 15);
    ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
    ctx.fillText('Л', cx - r - 13, cy);
    ctx.fillText('П', cx + r + 13, cy);

    // Recent load trail, oldest points fade out.
    const n = this.gripTrail.length / 2;
    for (let i = 1; i < n; i++) {
      const a = i / n;
      const x0 = cx + toR(this.gripTrail[(i - 1) * 2]);
      const y0 = cy - toR(this.gripTrail[(i - 1) * 2 + 1]);
      const x1 = cx + toR(this.gripTrail[i * 2]);
      const y1 = cy - toR(this.gripTrail[i * 2 + 1]);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.lineWidth = 0.8 + a * 2.8;
      ctx.strokeStyle = `rgba(255, 154, 74, ${(a * a * 0.5).toFixed(3)})`;
      ctx.stroke();
    }

    const dotX = cx + toR(this.gripLat);
    const dotY = cy - toR(this.gripLong);
    const dotColor = ratio > 1.01 ? '#ff6b57' : ratio > 0.85 ? '#ffbe76' : '#74dc96';
    ctx.save();
    ctx.shadowColor = dotColor;
    ctx.shadowBlur = 15;
    ctx.beginPath();
    ctx.arc(dotX, dotY, 8, 0, Math.PI * 2);
    ctx.fillStyle = dotColor;
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(dotX, dotY, 3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(24, 18, 11, 0.72)';
    ctx.fill();

    this.els.gripTotal.textContent = `${total.toFixed(2)} g`;
    this.els.gripTotal.className =
      ratio > 1.01 ? 'grip-total over' : ratio > 0.85 ? 'grip-total hot' : 'grip-total';
    this.els.gripCoef.textContent = `μ = ${mu.toFixed(2)}`;
    this.els.gripSurface.textContent = surfaceLabel;
  }

  private drawTacho(rpm: number): void {
    const canvas = document.getElementById('tacho') as HTMLCanvasElement | null;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    const cx = W / 2;
    const cy = H * 0.56;
    const r = W * 0.40;
    ctx.clearRect(0, 0, W, H);

    const maxRpm = 8000;
    const redFrom = clamp(this.redlineRpm, 5000, 7900);
    const startA = Math.PI * 0.78; // left-bottom
    const endA = Math.PI * 2.22;   // right-bottom (sweep 1.44*pi)
    const sweep = endA - startA;
    const rpmToA = (v: number) => startA + clamp(v / maxRpm, 0, 1) * sweep;

    // face
    ctx.beginPath();
    ctx.arc(cx, cy, r + 10, startA - 0.15, endA + 0.15);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 18;
    ctx.lineCap = 'butt';
    ctx.stroke();

    // red zone
    ctx.beginPath();
    ctx.arc(cx, cy, r + 2, rpmToA(redFrom), rpmToA(8000));
    ctx.strokeStyle = 'rgba(255,70,50,0.35)';
    ctx.lineWidth = 14;
    ctx.stroke();

    // ticks
    for (let v = 0; v <= 8000; v += 200) {
      const a = rpmToA(v);
      const major = v % 1000 === 0;
      const inner = r - (major ? 16 : 9);
      const outer = r + (major ? 4 : 0);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
      ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
      ctx.strokeStyle = v >= redFrom ? '#ff6b57' : (major ? 'rgba(243,235,217,0.85)' : 'rgba(243,235,217,0.35)');
      ctx.lineWidth = major ? 2.5 : 1.2;
      ctx.stroke();
      if (major) {
        const lr = r - 30;
        ctx.fillStyle = v >= redFrom ? '#ff7a66' : 'rgba(243,235,217,0.85)';
        ctx.font = '700 18px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(v / 1000), cx + Math.cos(a) * lr, cy + Math.sin(a) * lr);
      }
    }

    // label
    ctx.fillStyle = 'rgba(243,235,217,0.45)';
    ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('x1000 об/мин', cx, cy + r * 0.38);

    // needle
    const needleA = rpmToA(rpm);
    // trail arc
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, startA, needleA);
    ctx.strokeStyle = rpm > redFrom ? '#ff6b57' : '#ff9a4a';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(needleA);
    ctx.beginPath();
    ctx.moveTo(-18, 0);
    ctx.lineTo(r - 6, 0);
    ctx.strokeStyle = rpm > redFrom ? '#ff6b57' : '#ffbe76';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    // hub
    ctx.beginPath();
    ctx.arc(cx, cy, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#1b2116';
    ctx.fill();
    ctx.strokeStyle = '#ff9a4a';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  private drawMinimap(info: HudUpdate): void {
    const ctx = this.mapCtx;
    const track = this.track;
    if (!ctx || !track) return;

    const car = info.car;
    // Orient minimap by direction of movement (track), same as main camera.
    const viewHeading = Number.isFinite(info.viewHeading) ? info.viewHeading : car.heading;
    // The panel is small, so show ~7x more world than the main camera sees.
    const mainWidth = window.innerWidth / Math.max(4, info.cameraZoom);
    const worldWidth = clamp(mainWidth * MAP_ZOOM_OUT, 400, 900);
    const scale = MAP_W / worldWidth;
    const cx = MAP_W / 2;
    const cy = MAP_H / 2;
    const halfW = worldWidth / 2;
    const halfH = MAP_H / (2 * scale);
    // World -> minimap coords, rotated so movement direction is UP.
    const toMap = (x: number, y: number) => {
      const dx = x - car.x;
      const dy = y - car.y;
      const c = Math.cos(-viewHeading - Math.PI / 2);
      const s = Math.sin(-viewHeading - Math.PI / 2);
      return { x: cx + (dx * c - dy * s) * scale, y: cy + (dx * s + dy * c) * scale };
    };
    const visible = (x: number, y: number) => {
      const m = toMap(x, y);
      return m.x > -30 && m.x < MAP_W + 30 && m.y > -30 && m.y < MAP_H + 30;
    };

    ctx.clearRect(0, 0, MAP_W, MAP_H);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-viewHeading - Math.PI / 2);
    ctx.translate(-car.x * scale, -car.y * scale);

    // Light 50 m grid for a sense of scale.
    const grid = 50;
    ctx.beginPath();
    const gx0 = Math.ceil((car.x - halfW * 1.6) / grid) * grid;
    for (let gx = gx0; gx <= car.x + halfW * 1.6; gx += grid) {
      const x = gx * scale;
      ctx.moveTo(x, (car.y - halfH * 1.6) * scale);
      ctx.lineTo(x, (car.y + halfH * 1.6) * scale);
    }
    const gy0 = Math.ceil((car.y - halfH * 1.6) / grid) * grid;
    for (let gy = gy0; gy <= car.y + halfH * 1.6; gy += grid) {
      const y = gy * scale;
      ctx.moveTo((car.x - halfW * 1.6) * scale, y);
      ctx.lineTo((car.x + halfW * 1.6) * scale, y);
    }
    ctx.strokeStyle = 'rgba(243, 235, 217, 0.055)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Road segments near the car, split by surface.
    const outline = new Path2D();
    const gravel = new Path2D();
    const tarmac = new Path2D();
    const samples = track.samples;
    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      if (!visible(a.x, a.y) && !visible(b.x, b.y)) continue;
      const ax = a.x * scale;
      const ay = a.y * scale;
      const bx = b.x * scale;
      const by = b.y * scale;
      outline.moveTo(ax, ay);
      outline.lineTo(bx, by);
      const path = a.surface === 'tarmac' ? tarmac : gravel;
      path.moveTo(ax, ay);
      path.lineTo(bx, by);
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Keep the road readable even when the scale is far out.
    const roadWidth = Math.max(7.6 * scale, 10);
    ctx.strokeStyle = 'rgba(8, 12, 7, 0.85)';
    ctx.lineWidth = roadWidth + 5;
    ctx.stroke(outline);
    ctx.strokeStyle = '#d8c39b';
    ctx.lineWidth = roadWidth;
    ctx.stroke(gravel);
    ctx.strokeStyle = '#9a9a92';
    ctx.stroke(tarmac);

    // Start, checkpoints and finish.
    const start = sampleAtS(track, track.startS);
    if (visible(start.x, start.y)) {
      ctx.beginPath();
      ctx.arc(start.x * scale, start.y * scale, 9, 0, Math.PI * 2);
      ctx.fillStyle = '#74dc96';
      ctx.fill();
      ctx.strokeStyle = 'rgba(8, 12, 7, 0.85)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    for (const cp of track.checkpoints) {
      const sample = sampleAtS(track, cp);
      if (!visible(sample.x, sample.y)) continue;
      ctx.beginPath();
      ctx.arc(sample.x * scale, sample.y * scale, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#ff9a4a';
      ctx.fill();
      ctx.strokeStyle = 'rgba(8, 12, 7, 0.85)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    const finish = sampleAtS(track, track.finishS);
    if (visible(finish.x, finish.y)) {
      const fx = finish.x * scale;
      const fy = finish.y * scale;
      const cell = 6;
      for (let i = 0; i < 2; i++) {
        for (let j = 0; j < 2; j++) {
          ctx.fillStyle = (i + j) % 2 === 0 ? '#f3ebd9' : '#1b2116';
          ctx.fillRect(fx - cell + i * cell, fy - cell + j * cell, cell, cell);
        }
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(fx - cell, fy - cell, cell * 2, cell * 2);
    }
    ctx.restore();

    // North marker rotates with the map.
    const northA = -viewHeading - Math.PI / 2;
    const nx = cx + Math.cos(northA) * (MAP_H * 0.36);
    const ny = cy + Math.sin(northA) * (MAP_H * 0.36);
    ctx.fillStyle = 'rgba(243, 235, 217, 0.55)';
    ctx.font = '700 18px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('С', nx, ny);

    // Car: fixed at centre, points by its actual heading relative to map.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(car.heading - viewHeading);
    ctx.beginPath();
    ctx.moveTo(0, -16);
    ctx.lineTo(-9, 9);
    ctx.lineTo(0, 5);
    ctx.lineTo(9, 9);
    ctx.closePath();
    ctx.fillStyle = '#f6f2e8';
    ctx.fill();
    ctx.strokeStyle = 'rgba(8, 12, 7, 0.85)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Camera/view frame.
    const mainHeight = mainWidth * (window.innerHeight / Math.max(1, window.innerWidth));
    const frameW = Math.min(MAP_W, mainWidth * scale);
    const frameH = Math.min(MAP_H, mainHeight * scale);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(cx - frameW / 2, cy - frameH / 2, frameW, frameH);
  }

}

function ctrl(label: string, keys: string[]): string {
  return `<div class="ctrl"><span class="keys">${keys.map((k) => `<kbd>${k}</kbd>`).join('')}</span><span>${label}</span></div>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}


function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error('Missing element: ' + id);
  return el;
}
