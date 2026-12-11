/** Player settings, saved in localStorage. */

export type Action = 'steerLeft' | 'steerRight' | 'throttle' | 'brake' | 'drift' | 'restart' | 'checkpoint' | 'pause';

export const ACTION_LABELS: Record<Action, string> = {
  steerLeft: 'Steer left',
  steerRight: 'Steer right',
  throttle: 'Accelerate',
  brake: 'Brake / reverse',
  drift: 'Drift',
  restart: 'Full restart',
  checkpoint: 'Checkpoint restart',
  pause: 'Pause',
};

export interface Settings {
  keys: Record<Action, string[]>;
  pad: Record<Action, number[]>;
  quality: 'low' | 'medium' | 'high';
  cameraDistance: number;
  fov: number;
  units: 'kmh' | 'mph';
  colourblind: boolean;
  reducedMotion: boolean;
  mouseSteer: boolean;
  touchMode: 'auto' | 'on' | 'off';
  tiltSteer: boolean;
  ghosts: boolean;
  nameTags: boolean;
  volMaster: number;
  volMusic: number;
  volSfx: number;
  volEngine: number;
}

export const DEFAULT_SETTINGS: Settings = {
  keys: {
    steerLeft: ['KeyA', 'ArrowLeft'],
    steerRight: ['KeyD', 'ArrowRight'],
    throttle: ['KeyW', 'ArrowUp'],
    brake: ['KeyS', 'ArrowDown'],
    drift: ['Space'],
    restart: ['KeyF'],
    checkpoint: ['KeyR'],
    pause: ['Escape'],
  },
  // Standard gamepad layout: 0=A 1=B 2=X 3=Y 6=LT 7=RT 8=View/Back 9=Menu/Start
  pad: {
    steerLeft: [14],
    steerRight: [15],
    throttle: [7, 0],
    brake: [6, 2],
    drift: [1],
    restart: [3],
    checkpoint: [8],
    pause: [9],
  },
  quality: 'medium',
  cameraDistance: 1,
  fov: 68,
  units: 'kmh',
  colourblind: false,
  reducedMotion: false,
  mouseSteer: false,
  touchMode: 'auto',
  tiltSteer: false,
  ghosts: true,
  nameTags: true,
  volMaster: 0.8,
  volMusic: 0.6,
  volSfx: 0.8,
  volEngine: 0.7,
};

const KEY = 'kerble.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw);
      return { ...DEFAULT_SETTINGS, ...s, keys: { ...DEFAULT_SETTINGS.keys, ...s.keys }, pad: { ...DEFAULT_SETTINGS.pad, ...s.pad } };
    }
  } catch { /* storage blocked */ }
  return structuredClone(DEFAULT_SETTINGS);
}

export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

export function keyLabel(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  const map: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: 'Space', Escape: 'Esc', ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl' };
  return map[code] ?? code;
}

export function padLabel(i: number): string {
  return ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'L3', 'R3', 'D↑', 'D↓', 'D←', 'D→'][i] ?? `B${i}`;
}

/** Local personal bests (Phase 4 moves these to the server). */
export interface LocalPB { time: number; splits: number[]; version: string }
export function loadPB(trackId: string): LocalPB | null {
  try { const r = localStorage.getItem(`kerble.pb.${trackId}`); return r ? JSON.parse(r) : null; } catch { return null; }
}
export function savePB(trackId: string, pb: LocalPB) {
  try { localStorage.setItem(`kerble.pb.${trackId}`, JSON.stringify(pb)); } catch { /* ignore */ }
}
