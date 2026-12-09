import type { CarState } from './physics';
import { clamp } from './math';
import { formatDelta, formatTime, type BestRecord } from './storage';
import { sampleAtS, type PaceNote, type Track } from './track';
import type { CustomTrackMeta } from './custom';

export interface HudUpdate {
  car: CarState;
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
}

export interface ResultsData {
  track: Track;
  time: number;
  splits: number[];
  compare: BestRecord | null;
  isBest: boolean;
  penalties: number;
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
      gripSurface: byId('grip-surface'),
    };

    const minimap = byId('minimap') as HTMLCanvasElement;
    minimap.width = MAP_W;
    minimap.height = MAP_H;
    this.mapCtx = minimap.getContext('2d');

    const grip = byId('grip-circle') as HTMLCanvasElement;
    grip.width = GRIP_SIZE;
    grip.height = GRIP_SIZE;
    this.gripCtx = grip.getContext('2d');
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

  update(info: HudUpdate): void {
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
      this.els.progressDist.textContent = `${(Math.min(info.s, track.length) / 1000).toFixed(1)} / ${(track.length / 1000).toFixed(1)} ??`;
    }

    if (this.cpDone !== info.cpDone) this.cpDone = info.cpDone;
    const cpText = info.cpTotal > 0 ? `?? ${this.cpDone}/${info.cpTotal}` : '?? ???';
    if (this.els.cpStatus.textContent !== cpText) this.els.cpStatus.textContent = cpText;
    if (this.els.cpLabel.textContent !== cpText) this.els.cpLabel.textContent = cpText;

    this.updateNote(info.notes, info.s, info.finishS);
    this.updateGrip(info.car, info.grip, info.surfaceLabel);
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
                <button class="track-pick" type="button" data-track="${escapeHtml(meta.id)}" title="\u041e\u0442\u043a\u0440\u044b\u0442\u044c \u00ab${escapeHtml(meta.name)}\u00bb">
                  <b>${escapeHtml(meta.name)}</b>
                  <span>${(meta.length / 1000).toFixed(2)} \u043a\u043c \u00b7 ${meta.gravelPct}% \u0433\u0440.</span>
                </button>
                <button class="track-del" type="button" data-delete-track="${escapeHtml(meta.id)}" title="\u0423\u0434\u0430\u043b\u0438\u0442\u044c">\u2715</button>
              </div>`,
          )
          .join('')
      : '<div class="tracks-empty">\u0421\u0432\u043e\u0438\u0445 \u0442\u0440\u0430\u0441\u0441 \u043f\u043e\u043a\u0430 \u043d\u0435\u0442 \u2014 \u0441\u043e\u0431\u0435\u0440\u0438\u0442\u0435 \u043f\u0435\u0440\u0432\u0443\u044e \u0432 \u0440\u0435\u0434\u0430\u043a\u0442\u043e\u0440\u0435.</div>';

    this.overlay.innerHTML = `
      <div class="screen menu-screen">
        <div class="brand">
          <div class="brand-kicker">\u0421\u041f\u0415\u0426\u0423\u0427\u0410\u0421\u0422\u041e\u041a \u041d\u0410 \u0412\u0420\u0415\u041c\u042f</div>
          <h1>LONG<span>RALLY</span></h1>
          <div class="brand-sub">
            \u041e\u0434\u0438\u043d \u0441\u043f\u0435\u0446\u0443\u0447\u0430\u0441\u0442\u043e\u043a \u0434\u043b\u0438\u043d\u043e\u0439 ${(track.length / 1000).toFixed(1)} \u043a\u043c, \u0431\u0435\u0437 \u0441\u043e\u043f\u0435\u0440\u043d\u0438\u043a\u043e\u0432 \u0438 \u0442\u0440\u0430\u0444\u0438\u043a\u0430.
            \u0427\u0438\u0442\u0430\u0439 \u0441\u0442\u0435\u043d\u043e\u0433\u0440\u0430\u043c\u043c\u0443 \u2014 \u0433\u043e\u043d\u0438 \u0430\u043a\u043a\u0443\u0440\u0430\u0442\u043d\u043e \u0438 \u043d\u0435 \u043f\u0440\u043e\u043f\u0443\u0441\u0442\u0438 \u043a\u043e\u043d\u0442\u0440\u043e\u043b\u044c\u043d\u044b\u0435 \u0442\u043e\u0447\u043a\u0438.
          </div>
        </div>
        <div class="stage-card">
          <div class="stage-card-head">
            <span class="tag">${custom ? '\u0421\u0412\u041e\u042f' : '\u0421\u0423 1'}</span>
            <span class="stage-title">${escapeHtml(track.name)}</span>
            <span class="seed">${custom ? '\u0438\u0437 \u0440\u0435\u0434\u0430\u043a\u0442\u043e\u0440\u0430' : `seed ${track.seed}`}</span>
          </div>
          <div class="stage-stats">
            <div><b>${(track.length / 1000).toFixed(1)}</b><span>\u0434\u043b\u0438\u043d\u0430<br />\u0441\u043f\u0435\u0446\u0443\u0447\u0430\u0441\u0442\u043a\u0430</span></div>
            <div><b>${track.notes.length}</b><span>\u043f\u043e\u0432\u043e\u0440\u043e\u0442\u043e\u0432<br />\u0432 \u0441\u0442\u0435\u043d\u043e\u0433\u0440\u0430\u043c\u043c\u0435</span></div>
            <div><b>${gravelPct}%</b><span>\u0433\u0440\u0430\u0432\u0438\u0439</span></div>
            <div><b>${tarmacPct}%</b><span>\u0430\u0441\u0444\u0430\u043b\u044c\u0442</span></div>
          </div>
                              <div class="best-line">
            ${best ? `?????? ?????: <b>${formatTime(best.time)}</b> ? ??????? ?? ??????` : '??????? ??????? ??? ???'}
          </div>
        </div>
        <div class="car-select">
          <div class="tracks-head"><span>\\u0410\\u0432\\u0442\\u043e\\u043c\\u043e\\u0431\\u0438\\u043b\\u044c</span></div>
          <div class="car-row">
            ${options.cars.map((car) => `
              <button class="car-pick${car.id === options.selectedCarId ? ' active' : ''}" type="button" data-car="${escapeHtml(car.id)}">${escapeHtml(car.label)}</button>
            `).join('')}
          </div>
        </div>
        <div class="custom-tracks">
          <div class="tracks-head">
            <span>\u041c\u043e\u0438 \u0442\u0440\u0430\u0441\u0441\u044b${options.customTracks.length ? ` \u00b7 ${options.customTracks.length}` : ''}</span>
            <button class="tracks-link" type="button" data-import-track>+ \u0417\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044c \u0444\u0430\u0439\u043b \u0442\u0440\u0430\u0441\u0441\u044b</button>
            <input type="file" id="import-track-file" accept=".json,.longrally-track.json,application/json" hidden />
            <a class="tracks-link" href="./editor.html">+ \u0421\u043e\u0431\u0440\u0430\u0442\u044c \u0441\u0432\u043e\u044e</a>
          </div>
          <div class="tracks-row">${chips}</div>
        </div>
        <div class="controls">
          ${ctrl('\u0413\u0430\u0437', ['W', '\u2191'])}
          ${ctrl('\u0422\u043e\u0440\u043c\u043e\u0437 / \u043d\u0430\u0437\u0430\u0434', ['S', '\u2193'])}
          ${ctrl('\u0420\u0443\u043b\u044c', ['A', 'D'])}
          ${ctrl('\u0420\u0443\u0447\u043d\u0438\u043a', ['Space'])}
          ${ctrl('\u041d\u0430 \u0442\u0440\u0430\u0441\u0441\u0443 (+5 \u0441)', ['C'])}
          ${ctrl('\u0420\u0435\u0441\u0442\u0430\u0440\u0442', ['R'])}
          ${ctrl('\u041f\u0430\u0443\u0437\u0430', ['Esc'])}
          ${ctrl('\u0417\u0432\u0443\u043a', ['M'])}
        </div>
        <div class="start-hint pulse">\u041d\u0430\u0436\u043c\u0438\u0442\u0435 <kbd>Enter</kbd> \u0438\u043b\u0438 \u043a\u043b\u0438\u043a\u043d\u0438\u0442\u0435, \u0447\u0442\u043e\u0431\u044b \u0432\u044b\u0439\u0442\u0438 \u043d\u0430 \u0441\u0442\u0430\u0440\u0442</div>
        <div class="menu-foot">${custom ? `\u0421\u0432\u043e\u044f \u0442\u0440\u0430\u0441\u0441\u0430 \u00b7 ${track.customId}` : `\u0421\u0433\u0435\u043d\u0435\u0440\u0438\u0440\u043e\u0432\u0430\u043d\u043d\u044b\u0439 \u043c\u0430\u0440\u0448\u0440\u0443\u0442 \u00b7 ?seed=${track.seed}`} \u00b7 \u043b\u0443\u0447\u0448\u0438\u0439 \u0440\u0435\u0437\u0443\u043b\u044c\u0442\u0430\u0442 \u0441\u043e\u0445\u0440\u0430\u043d\u044f\u0435\u0442\u0441\u044f \u0432 \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0435</div>
      </div>
    `;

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

  showLoading(text = '\u0417\u0430\u0433\u0440\u0443\u0437\u043a\u0430 \u0441\u043f\u0435\u0446\u0443\u0447\u0430\u0441\u0442\u043a\u0430\u2026'): void {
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
        <div class="countdown-label">${go ? '\u0421\u0422\u0410\u0420\u0422' : '\u041f\u0420\u0418\u0413\u041e\u0422\u041e\u0412\u042c\u0422\u0415\u0421\u042c'}</div>
        <div class="countdown-num${go ? ' go' : ''}">${label}</div>
      </div>
    `;
  }

  showPause(time: number): void {
    this.overlay.dataset.mode = 'pause';
    this.overlay.innerHTML = `
      <div class="screen card-screen">
        <div class="kicker">\u0417\u0410\u0415\u0417\u0414 \u041e\u0421\u0422\u0410\u041d\u041e\u0412\u041b\u0415\u041d</div>
        <h2>\u041f\u0410\u0423\u0417\u0410</h2>
        <div class="sub">\u0412\u0440\u0435\u043c\u044f: ${formatTime(time)}</div>
        <div class="result-actions"><kbd>Esc</kbd> \u043f\u0440\u043e\u0434\u043e\u043b\u0436\u0438\u0442\u044c \u00b7 <kbd>R</kbd> \u043d\u0430\u0447\u0430\u0442\u044c \u0437\u0430\u043d\u043e\u0432\u043e</div>
      </div>
    `;
  }

  showResults(data: ResultsData): void {
    const { track, time, splits, compare, isBest, penalties } = data;
    this.overlay.dataset.mode = 'results';
    const diff = compare ? time - compare.time : null;
    const diffClass = diff === null ? 'neutral' : diff <= 0 ? 'good' : 'bad';
    const diffText =
      diff === null
        ? '\u041f\u0435\u0440\u0432\u044b\u0439 \u0440\u0435\u0437\u0443\u043b\u044c\u0442\u0430\u0442 \u043d\u0430 \u0442\u0440\u0430\u0441\u0441\u0435'
        : diff <= 0
          ? `${formatDelta(diff)} \u043a \u043b\u0443\u0447\u0448\u0435\u043c\u0443 \u0432\u0440\u0435\u043c\u0435\u043d\u0438`
          : `${formatDelta(diff)} \u043a \u043b\u0443\u0447\u0448\u0435\u043c\u0443 \u0432\u0440\u0435\u043c\u0435\u043d\u0438`;

    const rows: string[] = [];
    splits.forEach((split, i) => {
      const prev = compare?.splits[i];
      const delta = prev !== undefined ? split - prev : null;
      rows.push(`
        <tr>
          <td>\u041a\u041f ${i + 1}</td>
          <td>${formatTime(split)}</td>
          <td class="delta-cell ${delta === null ? '' : delta <= 0 ? 'good-text' : 'bad-text'}">
            ${delta === null ? '' : formatDelta(delta)}
          </td>
        </tr>
      `);
    });
    const finishDelta = compare ? time - compare.time : null;
    rows.push(`
      <tr>
        <td>\u0424\u0438\u043d\u0438\u0448</td>
        <td>${formatTime(time)}</td>
        <td class="delta-cell ${finishDelta === null ? '' : finishDelta <= 0 ? 'good-text' : 'bad-text'}">
          ${finishDelta === null ? '' : formatDelta(finishDelta)}
        </td>
      </tr>
    `);

    this.overlay.innerHTML = `
      <div class="screen card-screen">
        <div class="kicker">${track.customId ? '\u0421\u0412\u041e\u042f \u0422\u0420\u0410\u0421\u0421\u0410' : '\u0421\u0423 1'} \u00b7 ${escapeHtml(track.name)}</div>
        <h2>\u0424\u0418\u041d\u0418\u0428</h2>
        <div class="result-time">${formatTime(time)}</div>
        <div class="result-diff ${diffClass}">${diffText}</div>
        <table class="splits">${rows.join('')}</table>
        <div class="result-note">
          ${isBest ? '\u041d\u043e\u0432\u044b\u0439 \u043b\u0443\u0447\u0448\u0438\u0439 \u0440\u0435\u0437\u0443\u043b\u044c\u0442\u0430\u0442 \u2014 \u043f\u0440\u0438\u0437\u0440\u0430\u043a \u0441\u043e\u0445\u0440\u0430\u043d\u0451\u043d.' : compare ? `\u041b\u0443\u0447\u0448\u0435\u0435 \u0432\u0440\u0435\u043c\u044f: ${formatTime(compare.time)}` : ''}
          ${penalties > 0 ? ` \u00b7 \u0448\u0442\u0440\u0430\u0444 ${penalties} \u0441` : ''}
        </div>
        <div class="result-actions">
          <kbd>R</kbd> \u0435\u0449\u0451 \u0440\u0430\u0437 \u00b7 <kbd>N</kbd> \u043d\u043e\u0432\u044b\u0439 \u0441\u043f\u0435\u0446\u0443\u0447\u0430\u0441\u0442\u043e\u043a \u00b7 <kbd>Enter</kbd> \u0432 \u043c\u0435\u043d\u044e
        </div>
      </div>
    `;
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

    let dir: 'L' | 'R' | 'F' = 'F';
    let severity = '';
    let distance = '';
    let after = '';
    let color = 'var(--good)';

    if (!note) {
      dir = 'F';
      distance = `${Math.max(0, Math.round((finishS - s) / 10) * 10)} \u043c`;
      after = '\u0434\u043e \u0444\u0438\u043d\u0438\u0448\u0430';
    } else {
      const distM = Math.max(0, note.s - s);
      dir = note.dir > 0 ? 'R' : 'L';
      severity = String(note.severity);
      if (distM < 4) distance = '\u0412\u0425\u041e\u0414';
      else distance = `${Math.max(10, Math.round(distM / 10) * 10)} \u043c`;
      after = next ? `\u0437\u0430\u0442\u0435\u043c ${next.dir > 0 ? '\u041f' : '\u041b'}${next.severity}` : '\u0437\u0430\u0442\u0435\u043c \u0444\u0438\u043d\u0438\u0448';
      color =
        note.severity >= 6
          ? '#ff6b57'
          : note.severity === 5
            ? '#ff9a4a'
            : note.severity >= 3
              ? '#ffd166'
              : '#8fe0a6';
    }

    const key = `${dir}${severity}|${distance}|${after}|${idx}`;
    if (key === this.lastNoteKey) return;
    this.lastNoteKey = key;

    if (dir === 'F') {
      this.els.noteDir.textContent = '\u041f\u0420\u042f\u041c\u041e';
      this.els.noteSev.textContent = '';
      this.els.noteChev.className = 'note-chev finish';
    } else {
      this.els.noteDir.textContent = dir === 'R' ? '\u041f' : '\u041b';
      this.els.noteSev.textContent = severity;
      this.els.noteChev.className = `note-chev ${dir === 'R' ? 'right' : 'left'}`;
    }
    this.els.noteDist.textContent = distance;
    this.els.noteAfter.textContent = after;
    this.els.noteChev.style.setProperty('--note-color', color);
    this.hud.querySelector('.hud-note')?.setAttribute('style', `--note-color: ${color}`);
  }

  private updateGrip(car: CarState, grip: number, surfaceLabel: string): void {
    const ctx = this.gripCtx;
    if (!ctx) return;

    const mu = Math.max(0.2, grip);
    const total = Math.hypot(car.gLat, car.gLong);
    const ratio = total / mu;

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

    // Dial face and the half-load reference ring.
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

    // The ring itself is the surface's grip limit.
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(243, 235, 217, 0.46)';
    ctx.stroke();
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
      const x0 = cx + clamp(this.gripTrail[(i - 1) * 2] / mu, -1.3, 1.3) * r;
      const y0 = cy - clamp(this.gripTrail[(i - 1) * 2 + 1] / mu, -1.3, 1.3) * r;
      const x1 = cx + clamp(this.gripTrail[i * 2] / mu, -1.3, 1.3) * r;
      const y1 = cy - clamp(this.gripTrail[i * 2 + 1] / mu, -1.3, 1.3) * r;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.lineWidth = 0.8 + a * 2.8;
      ctx.strokeStyle = `rgba(255, 154, 74, ${(a * a * 0.5).toFixed(3)})`;
      ctx.stroke();
    }

    const dotX = cx + clamp(this.gripLat / mu, -1.3, 1.3) * r;
    const dotY = cy - clamp(this.gripLong / mu, -1.3, 1.3) * r;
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
    ctx.fillText('x1000 ??/???', cx, cy + r * 0.38);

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
