/** In-race HUD (plain DOM). */
import type { TrackGeometry } from '../sim/track';
import type { Settings } from './settings';

export function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  const ss = s.toFixed(3).padStart(6, '0');
  return m > 0 ? `${m}:${ss}` : s.toFixed(3);
}

export function fmtDelta(d: number): string {
  const sign = d < 0 ? '−' : '+';
  return `${sign}${Math.abs(d).toFixed(3)}`;
}

export class Hud {
  el: HTMLElement;
  private timer: HTMLElement;
  private cp: HTMLElement;
  private speedVal: HTMLElement;
  private speedUnit: HTMLElement;
  private arc: SVGPathElement;
  private splits: HTMLElement;
  private count: HTMLElement;
  private tags: HTMLElement;
  private map: HTMLCanvasElement;
  private mapBg: HTMLCanvasElement | null = null;
  private splitTimer = 0;
  private countTimer = 0;
  private bounds = { x0: 0, z0: 0, k: 1, ox: 0, oy: 0 };

  constructor(root: HTMLElement, private settings: () => Settings) {
    this.el = document.createElement('div');
    this.el.className = 'hud hidden';
    this.el.innerHTML = `
      <div class="tags"></div>
      <div class="timer">0.000</div>
      <div class="cp-count">0 / 0</div>
      <div class="splits"></div>
      <div class="countdown hidden"></div>
      <canvas class="minimap" width="300" height="300"></canvas>
      <div class="speed">
        <svg viewBox="0 0 150 110"><path d="M 15 95 A 62 62 0 1 1 135 95" fill="none" stroke="rgba(255,255,255,.15)" stroke-width="5"/>
        <path class="arc" d="M 15 95 A 62 62 0 1 1 135 95" fill="none" stroke="var(--accent)" stroke-width="5" pathLength="100" stroke-dasharray="0 100"/></svg>
        <div class="val">0</div><div class="unit">KM/H</div>
      </div>`;
    root.appendChild(this.el);
    const q = <T extends Element>(s: string) => this.el.querySelector(s) as T;
    this.timer = q('.timer');
    this.cp = q('.cp-count');
    this.speedVal = q('.speed .val');
    this.speedUnit = q('.speed .unit');
    this.arc = q('.arc');
    this.splits = q('.splits');
    this.count = q('.countdown');
    this.tags = q('.tags');
    this.map = q('.minimap');
  }

  show(on: boolean) { this.el.classList.toggle('hidden', !on); }

  setTrack(track: TrackGeometry) {
    const S = track.samples;
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (const s of S) { x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); z0 = Math.min(z0, s.z); z1 = Math.max(z1, s.z); }
    const W = 300, pad = 26;
    const k = Math.min((W - pad * 2) / (x1 - x0), (W - pad * 2) / (z1 - z0));
    // north-up with screen-right = world -x (matches the chase camera's "right")
    this.bounds = { x0, z0, k, ox: (W - (x1 - x0) * k) / 2, oy: (W - (z1 - z0) * k) / 2 };
    const bg = document.createElement('canvas');
    bg.width = bg.height = W;
    const c = bg.getContext('2d')!;
    c.lineCap = 'round'; c.lineJoin = 'round';
    const path = () => { c.beginPath(); S.forEach((s, i) => { const [x, y] = this.proj(s.x, s.z); if (i === 0 || s.gap) c.moveTo(x, y); else c.lineTo(x, y); }); };
    c.strokeStyle = 'rgba(0,0,0,.5)'; c.lineWidth = 14; path(); c.stroke();
    c.strokeStyle = '#f3f1ec'; c.lineWidth = 7; path(); c.stroke();
    const accent = track.def.accent;
    track.gates.forEach((g, i) => {
      const [x, y] = this.proj(g.x, g.z);
      c.fillStyle = i === 0 || i === track.gates.length - 1 ? '#11161c' : accent;
      c.strokeStyle = '#fff'; c.lineWidth = 3;
      c.beginPath(); c.arc(x, y, 9, 0, Math.PI * 2); c.fill(); c.stroke();
    });
    this.mapBg = bg;
  }

  private proj(x: number, z: number): [number, number] {
    const b = this.bounds;
    // flip x so the map matches the driver's left/right when heading north
    const W = 300;
    return [W - (b.ox + (x - b.x0) * b.k), W - (b.oy + (z - b.z0) * b.k)];
  }

  update(time: number, nextGate: number, gateCount: number, speedMs: number, carX: number, carZ: number, heading: number, dt: number) {
    this.timer.textContent = time.toFixed(3);
    this.cp.textContent = `${Math.min(nextGate - 1, gateCount - 2)} / ${gateCount - 2}`;
    const mph = this.settings().units === 'mph';
    const v = Math.abs(speedMs) * (mph ? 2.23694 : 3.6);
    this.speedVal.textContent = `${Math.round(v)}`;
    this.speedUnit.textContent = mph ? 'MPH' : 'KM/H';
    const frac = Math.min(1, Math.abs(speedMs) / 45);
    this.arc.setAttribute('stroke-dasharray', `${(frac * 100).toFixed(1)} 100`);

    if (this.splitTimer > 0) { this.splitTimer -= dt; if (this.splitTimer <= 0) this.splits.style.opacity = '0'; }
    if (this.countTimer > 0) { this.countTimer -= dt; if (this.countTimer <= 0) this.count.classList.add('hidden'); }

    const c = this.map.getContext('2d')!;
    c.clearRect(0, 0, 300, 300);
    if (this.mapBg) c.drawImage(this.mapBg, 0, 0);
    const [x, y] = this.proj(carX, carZ);
    c.save();
    c.translate(x, y);
    c.rotate(heading); // heading: 0 = north (+z)
    c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#ff5a1f';
    c.strokeStyle = '#11161c'; c.lineWidth = 3;
    c.beginPath(); c.moveTo(0, -13); c.lineTo(9, 10); c.lineTo(0, 5); c.lineTo(-9, 10); c.closePath(); c.fill(); c.stroke();
    c.restore();
  }

  countdown(text: string, go = false) {
    this.count.textContent = text;
    this.count.classList.remove('hidden');
    this.count.classList.toggle('go', go);
    this.countTimer = go ? 0.8 : 1.1;
  }

  hideCountdown() { this.count.classList.add('hidden'); }

  showSplit(vsPb: number | null, vsTarget: number | null, targetLabel: string, clean: boolean) {
    const row = (label: string, d: number | null) =>
      d == null ? '' : `<div class="row"><span class="lbl">${label}</span><span class="${d <= 0 ? 'good' : 'bad'}">${fmtDelta(d)}</span>${label === 'PB' && clean ? '<span class="clean">CLEAN</span>' : ''}</div>`;
    let html = row('PB', vsPb) + row(targetLabel, vsTarget);
    if (vsPb == null && clean) html = `<div class="row"><span class="clean">CLEAN</span></div>` + html;
    this.splits.innerHTML = html;
    this.splits.style.opacity = html ? '1' : '0';
    this.splitTimer = 2;
  }

  clearSplits() { this.splits.style.opacity = '0'; this.splitTimer = 0; }

  setTags(practice: boolean, mutator: string | null) {
    this.tags.innerHTML = (practice ? '<span class="tag practice">PRACTICE</span>' : '') + (mutator ? `<span class="tag">${mutator}</span>` : '');
  }
}
