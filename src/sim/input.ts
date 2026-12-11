/**
 * One tick of player input, quantised to small integers so replays are tiny
 * and every machine feeds the sim exactly the same numbers.
 */
export interface InputFrame {
  /** -100 (full left) .. 100 (full right) */
  steer: number;
  /** 0..100 */
  throttle: number;
  /** 0..100 */
  brake: number;
  /** 0 or 1 */
  drift: number;
}

export const ZERO_INPUT: InputFrame = { steer: 0, throttle: 0, brake: 0, drift: 0 };

export function quantize(steer: number, throttle: number, brake: number, drift: boolean): InputFrame {
  const q = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v * 100)));
  return { steer: q(steer, -100, 100), throttle: q(throttle, 0, 100), brake: q(brake, 0, 100), drift: drift ? 1 : 0 };
}

export function sameInput(a: InputFrame, b: InputFrame): boolean {
  return a.steer === b.steer && a.throttle === b.throttle && a.brake === b.brake && a.drift === b.drift;
}

/** Pack to 4 bytes per tick (steer int8, throttle, brake, drift). Used by replays in Phase 3. */
export function packInputs(frames: InputFrame[]): Uint8Array {
  const out = new Uint8Array(frames.length * 4);
  frames.forEach((f, i) => {
    out[i * 4] = (f.steer + 256) & 255;
    out[i * 4 + 1] = f.throttle;
    out[i * 4 + 2] = f.brake;
    out[i * 4 + 3] = f.drift;
  });
  return out;
}

export function unpackInputs(buf: Uint8Array): InputFrame[] {
  const frames: InputFrame[] = [];
  for (let i = 0; i + 3 < buf.length; i += 4) {
    const s = buf[i];
    frames.push({ steer: s > 127 ? s - 256 : s, throttle: buf[i + 1], brake: buf[i + 2], drift: buf[i + 3] });
  }
  return frames;
}
