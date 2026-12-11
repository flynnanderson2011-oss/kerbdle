/**
 * Replays = the track id + physics version + every tick's input.
 * Inputs change rarely, so they're run-length encoded: a typical 40 s run
 * (4,800 ticks) packs to well under 2 KB, small enough for a share link.
 *
 * Because the sim is deterministic, re-running these inputs reproduces the
 * run exactly — which is what ghosts, the replay viewer, the server-side
 * validator and the daily video renderer all rely on.
 */
import { type InputFrame, sameInput } from './input';
import { Sim } from './sim';
import type { Handling } from './handling.config';
import type { TrackDef } from './track';

export interface Replay {
  v: 1;
  trackId: string;
  physics: string;
  /** official finish time (s) when the run finished, else null */
  time: number | null;
  frames: InputFrame[];
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(str: string): Uint8Array {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** RLE: [varint runLength][steer int8][throttle][brake][drift] … */
export function encodeFrames(frames: InputFrame[]): string {
  const out: number[] = [];
  let i = 0;
  while (i < frames.length) {
    let j = i + 1;
    while (j < frames.length && sameInput(frames[i], frames[j])) j++;
    let run = j - i;
    while (run >= 0x80) { out.push((run & 0x7f) | 0x80); run >>>= 7; }
    out.push(run);
    const f = frames[i];
    out.push((f.steer + 256) & 255, f.throttle, f.brake, f.drift);
    i = j;
  }
  return b64url(new Uint8Array(out));
}

export function decodeFrames(data: string): InputFrame[] {
  const b = unb64url(data);
  const frames: InputFrame[] = [];
  let i = 0;
  while (i < b.length) {
    let run = 0, shift = 0;
    for (;;) { const x = b[i++]; run |= (x & 0x7f) << shift; if (!(x & 0x80)) break; shift += 7; }
    const s = b[i++];
    const f: InputFrame = { steer: s > 127 ? s - 256 : s, throttle: b[i++], brake: b[i++], drift: b[i++] };
    for (let k = 0; k < run; k++) frames.push(f);
  }
  return frames;
}

export function serializeReplay(r: Replay): string {
  return JSON.stringify({ v: 1, t: r.trackId, p: r.physics, time: r.time, d: encodeFrames(r.frames) });
}

export function parseReplay(json: string): Replay {
  const o = JSON.parse(json);
  return { v: 1, trackId: o.t, physics: o.p, time: o.time ?? null, frames: decodeFrames(o.d) };
}

/** Compact form for share links: trackId~physics~time~data */
export function replayToLink(r: Replay): string {
  return [encodeURIComponent(r.trackId), encodeURIComponent(r.physics), r.time ?? '', encodeFrames(r.frames)].join('~');
}
export function replayFromLink(s: string): Replay {
  const [t, p, time, d] = s.split('~');
  return { v: 1, trackId: decodeURIComponent(t), physics: decodeURIComponent(p), time: time ? Number(time) : null, frames: decodeFrames(d) };
}

/**
 * Per-tick recording of a run for ghosts and the replay viewer.
 * 14 floats per tick: pos(3) quat(4) wheels susp(4) steer, speed, raceTime
 */
export const STRIDE = 14;
export interface Trajectory { ticks: number; data: Float32Array; finishTime: number | null; splits: number[] }

export async function simulateTrajectory(def: TrackDef, h: Handling, frames: InputFrame[], yieldEvery = 600): Promise<Trajectory> {
  const sim = await Sim.create(def, h);
  const data = new Float32Array((frames.length + 1) * STRIDE);
  const put = (t: number) => {
    const { p, q } = sim.carPose();
    const w = sim.wheels();
    data.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w, w[0].susp, w[1].susp, w[2].susp, w[3].susp, w[0].steer, sim.speed(), sim.raceTime], t * STRIDE);
  };
  put(0);
  for (let i = 0; i < frames.length; i++) {
    sim.step(frames[i]);
    put(i + 1);
    if (yieldEvery && i % yieldEvery === yieldEvery - 1) await new Promise((r) => setTimeout(r, 0));
  }
  const res: Trajectory = { ticks: frames.length, data, finishTime: sim.phase === 'finished' ? sim.finishTime : null, splits: [...sim.splits] };
  sim.free();
  return res;
}
