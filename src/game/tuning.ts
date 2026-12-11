/**
 * Live handling tuning panel (admin only — toggled with the ` key, or the
 * TUNE button when the URL has ?admin=1). Phase 4 ties this to the admin role.
 */
import { DEFAULT_HANDLING, HANDLING_RANGES, type Handling } from '../sim/handling.config';
import { physicsVersion } from '../sim/sim';

/** Values baked into the physics world when it's built — changing them restarts the run. */
export const REBUILD_KEYS = new Set<keyof Handling>([
  'gravity', 'mass', 'comHeight', 'inertiaPitch', 'inertiaYaw', 'inertiaRoll',
  'suspensionRest', 'suspensionTravel', 'suspensionStiffness', 'suspensionCompression', 'suspensionRelaxation',
  'wheelRadius', 'tyreFriction', 'tyreSideStiffness', 'wallFriction', 'wallBounce',
]);

const STORE = 'kerble.tuning.v1';

export function loadTuning(): Handling {
  try {
    const r = localStorage.getItem(STORE);
    if (r) return { ...DEFAULT_HANDLING, ...JSON.parse(r) };
  } catch { /* ignore */ }
  return { ...DEFAULT_HANDLING };
}

export class TuningPanel {
  el: HTMLElement;
  private live: HTMLElement;
  private rebuildTimer = 0;

  constructor(root: HTMLElement, private h: Handling, private onLive: () => void, private onRebuild: () => void) {
    this.el = document.createElement('div');
    this.el.className = 'tuning hidden';
    root.appendChild(this.el);
    this.el.innerHTML = `<h3>Handling tuner</h3>
      <div class="live">—</div>
      <div class="btn-row" style="margin-bottom:10px">
        <button class="btn small" data-a="copy">Copy config</button>
        <button class="btn small" data-a="reset">Reset all</button>
        <button class="btn small" data-a="close">Close</button>
      </div>
      <div class="note" style="font-size:11px;margin:0 0 8px">↻ = rebuilds physics (restarts your run). Everything else is live. Changes are saved on this device.</div>
      <div class="params"></div>`;
    this.live = this.el.querySelector('.live')!;
    const list = this.el.querySelector('.params')!;
    for (const k of Object.keys(HANDLING_RANGES) as (keyof Handling)[]) {
      const [min, max, step] = HANDLING_RANGES[k];
      const row = document.createElement('div');
      row.className = 'p' + (REBUILD_KEYS.has(k) ? ' rebuild' : '');
      row.innerHTML = `<div class="top"><b>${k}</b><i>${this.h[k]}</i></div><input type="range" min="${min}" max="${max}" step="${step}" value="${this.h[k]}">`;
      const inp = row.querySelector('input')!;
      const val = row.querySelector('i')!;
      const mark = () => row.classList.toggle('changed', this.h[k] !== DEFAULT_HANDLING[k]);
      mark();
      inp.addEventListener('input', () => {
        (this.h as Record<string, number>)[k] = Number(inp.value);
        val.textContent = inp.value;
        mark();
        this.save();
        if (REBUILD_KEYS.has(k)) {
          clearTimeout(this.rebuildTimer);
          this.rebuildTimer = window.setTimeout(() => this.onRebuild(), 350);
        } else this.onLive();
      });
      // stop sliders stealing driving keys
      inp.addEventListener('keydown', (e) => e.preventDefault());
      list.appendChild(row);
    }
    this.el.addEventListener('click', (e) => {
      const a = (e.target as HTMLElement).dataset.a;
      if (a === 'close') this.toggle(false);
      if (a === 'reset') {
        Object.assign(this.h, DEFAULT_HANDLING);
        this.save();
        this.el.querySelectorAll('.p').forEach((row, i) => {
          const k = Object.keys(HANDLING_RANGES)[i] as keyof Handling;
          (row.querySelector('input') as HTMLInputElement).value = String(this.h[k]);
          row.querySelector('i')!.textContent = String(this.h[k]);
          row.classList.remove('changed');
        });
        this.onRebuild();
      }
      if (a === 'copy') {
        const body = (Object.keys(DEFAULT_HANDLING) as (keyof Handling)[]).map((k) => `  ${k}: ${this.h[k]},`).join('\n');
        const text = `// paste over DEFAULT_HANDLING in src/sim/handling.config.ts\n{\n${body}\n}`;
        navigator.clipboard?.writeText(text).then(
          () => ((e.target as HTMLElement).textContent = 'Copied ✓'),
          () => window.prompt('Copy this:', text),
        );
      }
    });
  }

  private save() {
    try { localStorage.setItem(STORE, JSON.stringify(this.h)); } catch { /* ignore */ }
  }

  get open() { return !this.el.classList.contains('hidden'); }
  toggle(on = !this.open) { this.el.classList.toggle('hidden', !on); }

  updateLive(info: { speed: number; fwd: number; lat: number; grounded: number; drifting: boolean; grass: number }) {
    if (!this.open) return;
    this.live.innerHTML = `speed ${(info.speed * 3.6).toFixed(0)} km/h · fwd ${info.fwd.toFixed(1)} m/s · slip ${info.lat.toFixed(1)} m/s<br>wheels down ${info.grounded}/4 · ${info.drifting ? 'DRIFT' : 'grip'} · grass ${(info.grass * 100).toFixed(0)}%<br>physics ${physicsVersion(this.h)}`;
  }
}
