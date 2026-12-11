/**
 * Input devices: keyboard, gamepad, mouse steering, touch and tilt.
 * Everything is merged into one analogue state, then quantised to an
 * InputFrame once per physics tick.
 */
import { quantize, type InputFrame } from '../sim/input';
import type { Action, Settings } from './settings';

type EdgeAction = 'restart' | 'checkpoint' | 'pause';

export class Input {
  private keys = new Set<string>();
  private padPrev: boolean[] = [];
  private mouse = { x: 0.5, l: false, r: false, inside: false };
  touch = { steer: 0, gas: false, brake: false, drift: false };
  private tilt = 0;
  private tiltOk = false;
  onEdge: (a: EdgeAction) => void = () => {};
  onAnyKey: ((code: string) => boolean) | null = null; // used by rebinding
  onAnyPad: ((btn: number) => boolean) | null = null;
  enabled = true;

  constructor(private settings: () => Settings) {
    window.addEventListener('keydown', (e) => {
      if (isTypingTarget(e.target)) return; // typing a name, chat, code… not driving
      if (this.onAnyKey && this.onAnyKey(e.code)) { e.preventDefault(); return; }
      if (e.code === 'Backquote') return;
      const s = this.settings();
      if (!e.repeat) {
        for (const a of ['restart', 'checkpoint', 'pause'] as EdgeAction[]) if (s.keys[a].includes(e.code)) this.onEdge(a);
      }
      if (Object.values(s.keys).some((l) => l.includes(e.code))) e.preventDefault();
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener('mousemove', (e) => { this.mouse.x = e.clientX / window.innerWidth; this.mouse.inside = true; });
    window.addEventListener('mousedown', (e) => { if ((e.target as HTMLElement).tagName === 'CANVAS') { if (e.button === 0) this.mouse.l = true; if (e.button === 2) this.mouse.r = true; } });
    window.addEventListener('mouseup', (e) => { if (e.button === 0) this.mouse.l = false; if (e.button === 2) this.mouse.r = false; });
    window.addEventListener('contextmenu', (e) => { if ((e.target as HTMLElement).tagName === 'CANVAS') e.preventDefault(); });
    window.addEventListener('deviceorientation', (e) => {
      if (e.beta == null || e.gamma == null) return;
      this.tiltOk = true;
      const ang = (screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0) as number;
      // landscape: beta is the steering axis; portrait: gamma
      let t = ang === 90 ? e.beta : ang === -90 || ang === 270 ? -e.beta : e.gamma;
      this.tilt = Math.max(-1, Math.min(1, t / 22));
    });
  }

  /** iOS needs a user gesture to allow motion sensors. */
  async requestTilt(): Promise<boolean> {
    const DOE = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
    if (DOE?.requestPermission) {
      try { return (await DOE.requestPermission()) === 'granted'; } catch { return false; }
    }
    return true;
  }

  private key(a: Action): boolean {
    for (const c of this.settings().keys[a]) if (this.keys.has(c)) return true;
    return false;
  }

  /** Poll gamepads: returns analogue values and fires edge actions. */
  private pollPad(): { steer: number; thr: number; brk: number; drift: boolean } {
    const out = { steer: 0, thr: 0, brk: 0, drift: false };
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const s = this.settings();
    for (const p of pads) {
      if (!p) continue;
      const ax = p.axes[0] ?? 0;
      if (Math.abs(ax) > 0.12) out.steer += (ax - Math.sign(ax) * 0.12) / 0.88;
      const val = (a: Action) => s.pad[a].reduce((m, i) => Math.max(m, p.buttons[i]?.value ?? 0), 0);
      if (val('steerLeft') > 0.5) out.steer -= 1;
      if (val('steerRight') > 0.5) out.steer += 1;
      out.thr = Math.max(out.thr, val('throttle'));
      out.brk = Math.max(out.brk, val('brake'));
      out.drift ||= val('drift') > 0.5;
      p.buttons.forEach((b, i) => {
        const was = this.padPrev[i] ?? false;
        if (b.pressed && !was) {
          if (this.onAnyPad && this.onAnyPad(i)) return;
          for (const a of ['restart', 'checkpoint', 'pause'] as EdgeAction[]) if (s.pad[a].includes(i)) this.onEdge(a);
        }
        this.padPrev[i] = b.pressed;
      });
    }
    return out;
  }

  /** Call every frame (cheap) so gamepad edge presses aren't missed. */
  frame(): { steer: number; thr: number; brk: number; drift: boolean } {
    const s = this.settings();
    const pad = this.pollPad();
    let steer = pad.steer;
    if (this.key('steerLeft')) steer -= 1;
    if (this.key('steerRight')) steer += 1;
    let thr = Math.max(pad.thr, this.key('throttle') ? 1 : 0);
    let brk = Math.max(pad.brk, this.key('brake') ? 1 : 0);
    let drift = pad.drift || this.key('drift');
    if (s.mouseSteer && this.mouse.inside) {
      steer += Math.max(-1, Math.min(1, (this.mouse.x - 0.5) / 0.25));
      if (this.mouse.l) thr = 1;
      if (this.mouse.r) brk = 1;
    }
    steer += s.tiltSteer && this.tiltOk ? this.tilt : this.touch.steer;
    if (this.touch.gas) thr = 1;
    if (this.touch.brake) brk = 1;
    drift ||= this.touch.drift;
    return { steer: Math.max(-1, Math.min(1, steer)), thr, brk, drift };
  }

  private last = { steer: 0, thr: 0, brk: 0, drift: false };
  sampleFrame() { this.last = this.enabled ? this.frame() : { steer: 0, thr: 0, brk: 0, drift: false }; }
  tickInput(): InputFrame {
    const l = this.last;
    return quantize(l.steer, l.thr, l.brk, l.drift);
  }
}

/** On-screen touch controls: left half drag-to-steer, right side pedals. */
export function mountTouch(root: HTMLElement, input: Input, onButton: (a: EdgeAction) => void): HTMLElement {
  const el = document.createElement('div');
  el.className = 'touch';
  el.innerHTML = `
    <div class="zone"></div>
    <button class="pad gas">GAS</button>
    <button class="pad brk">BRAKE</button>
    <button class="pad drf">DRIFT</button>
    <button class="tbtn t-f">F</button>
    <button class="tbtn t-r">R</button>
    <button class="tbtn t-p">II</button>`;
  root.appendChild(el);
  const zone = el.querySelector('.zone') as HTMLElement;
  let stick: HTMLElement | null = null;
  let id = -1, ox = 0;
  zone.addEventListener('pointerdown', (e) => {
    id = e.pointerId; ox = e.clientX;
    zone.setPointerCapture(id);
    stick = document.createElement('div');
    stick.className = 'stick';
    stick.innerHTML = '<div class="knob"></div>';
    stick.style.left = `${e.clientX}px`;
    stick.style.top = `${e.clientY}px`;
    el.appendChild(stick);
  });
  zone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const dx = Math.max(-60, Math.min(60, e.clientX - ox));
    input.touch.steer = dx / 60;
    const k = stick?.querySelector('.knob') as HTMLElement | null;
    if (k) k.style.transform = `translateX(${dx}px)`;
  });
  const end = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = -1; input.touch.steer = 0;
    stick?.remove(); stick = null;
  };
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);

  const hold = (sel: string, key: 'gas' | 'brake' | 'drift') => {
    const b = el.querySelector(sel) as HTMLElement;
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); input.touch[key] = true; b.classList.add('on'); });
    const up = () => { input.touch[key] = false; b.classList.remove('on'); };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
  };
  hold('.gas', 'gas');
  hold('.brk', 'brake');
  hold('.drf', 'drift');
  (el.querySelector('.t-f') as HTMLElement).addEventListener('pointerdown', () => onButton('restart'));
  (el.querySelector('.t-r') as HTMLElement).addEventListener('pointerdown', () => onButton('checkpoint'));
  (el.querySelector('.t-p') as HTMLElement).addEventListener('pointerdown', () => onButton('pause'));
  return el;
}

/** true when a key press belongs to a text box (names, emails, chat, codes, admin forms) */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return !['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'file'].includes(type);
}
