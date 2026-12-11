/**
 * Trailer render mode: /?trailer=1
 * Quick cuts across places and conditions, the whole field racing at once,
 * the daily board, then an end card. Every shot is a real run driven by the
 * auto-driver on a generated track. Driven frame by frame by
 * scripts/render-video.mjs (frame(i) may load a new track, so it's async).
 */
import * as THREE from 'three';
import { makeBots, type BotRun } from '../sim/bots';
import { DEFAULT_HANDLING } from '../sim/handling.config';
import { buildValidTrack } from '../sim/generator';
import type { LocationId, Mutator } from '../sim/locations';
import { STRIDE } from '../sim/replay';
import type { Q4, V3 } from '../sim/sim';
import type { TrackDef } from '../sim/track';
import { PAINTS, type Renderer } from './renderer';

interface Shot { loc: LocationId; mut: Mutator; seed: number; dur: number; cam: Renderer['camMode']; caption: string; sub?: string; start: number; paint: string; crowd?: number; board?: boolean; title?: boolean }

const SHOTS: Shot[] = [
  { loc: 'beach', mut: 'none', seed: 4242, dur: 2.8, cam: 'drone', caption: '', start: 700, paint: 'harbour', title: true },
  { loc: 'neon', mut: 'night', seed: 7313, dur: 1.9, cam: 'chase', caption: 'NEON NIGHTS', start: 1100, paint: 'night' },
  { loc: 'alpine', mut: 'none', seed: 1907, dur: 1.9, cam: 'chase', caption: 'SNOW + ICE', start: 900, paint: 'ember' },
  { loc: 'outback', mut: 'rain', seed: 5150, dur: 1.9, cam: 'chase', caption: 'RAIN', start: 1000, paint: 'wattle' },
  { loc: 'cbd', mut: 'none', seed: 2718, dur: 1.9, cam: 'trackside', caption: 'CITY STREETS', start: 1300, paint: 'surf' },
  { loc: 'themepark', mut: 'lowgrav', seed: 9001, dur: 1.9, cam: 'chase', caption: 'LOW GRAVITY', start: 800, paint: 'chalk' },
  { loc: 'suburbs', mut: 'none', seed: 3141, dur: 4.4, cam: 'drone', caption: 'RACE EVERYONE', sub: 'every player, all at once', start: 1300, paint: 'harbour', crowd: 14 },
  { loc: 'suburbs', mut: 'none', seed: 3141, dur: 3.2, cam: 'chase', caption: 'BEAT THE DAILY TOP 5', start: 2400, paint: 'harbour', crowd: 14, board: true },
];
const END = 4.2;
const NAMES = ['jaxx_42', 'TurboTilly', 'drift_wombat', 'Mia.apex', 'xkoalakevx'];

export async function startTrailer(renderer: Renderer, loadTrack: (d: TrackDef) => Promise<void>, fps: number) {
  const status = (m: string) => { (window as unknown as { __renderStatus: string }).__renderStatus = m; };
  await document.fonts.load('700 40px "Space Grotesk"').catch(() => null);
  await document.fonts.load('700 40px "JetBrains Mono"').catch(() => null);
  // build every track + a driven run for each shot up front
  const tracks = new Map<string, { def: TrackDef; runs: BotRun[] }>();
  for (const [i, s] of SHOTS.entries()) {
    const key = `${s.loc}-${s.seed}-${s.mut}`;
    if (tracks.has(key)) continue;
    status(`building shot ${i + 1} of ${SHOTS.length}: ${s.loc}`);
    const def = { ...(await buildValidTrack(s.seed, { location: s.loc, mutator: s.mut })), id: 'trailer-' + key };
    const runs = await makeBots(def, s.crowd ?? 1, DEFAULT_HANDLING, true);
    tracks.set(key, { def, runs });
  }
  const W = window.innerWidth, H = window.innerHeight, U = Math.min(W, H) / 720;
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const g = out.getContext('2d')!;
  const gl = renderer.renderer.domElement;
  const font = (w: number, px: number, mono = false) => `${w} ${Math.round(px * U)}px ${mono ? '"JetBrains Mono", monospace' : '"Space Grotesk", sans-serif'}`;
  const wordmark = (cx: number, y: number, size: number) => {
    g.font = font(700, size); g.textAlign = 'left';
    const a = g.measureText('KERB').width, b = g.measureText('DLE').width;
    g.fillStyle = '#f3f1ec'; g.fillText('KERB', cx - (a + b) / 2, y);
    g.fillStyle = '#ff5a1f'; g.fillText('DLE', cx - (a + b) / 2 + a, y);
  };
  const poseAt = (t: { ticks: number; data: Float32Array }, tick: number): { p: V3; q: Q4; speed: number; time: number } => {
    const i = Math.min(t.ticks, Math.max(0, tick)) * STRIDE, a = t.data;
    return { p: { x: a[i], y: a[i + 1], z: a[i + 2] }, q: { x: a[i + 3], y: a[i + 4], z: a[i + 5], w: a[i + 6] }, speed: a[i + 12], time: a[i + 13] };
  };
  const starts: number[] = []; let acc = 0;
  for (const s of SHOTS) { starts.push(acc); acc += s.dur; }
  const total = Math.ceil((acc + END) * fps);
  let loadedKey = '', shotIdx = -1, rot = 0;

  async function frame(f: number): Promise<string> {
    const t = f / fps;
    let si = SHOTS.length - 1;
    for (let i = 0; i < SHOTS.length; i++) if (t >= starts[i] && t < starts[i] + SHOTS[i].dur) { si = i; break; }
    const ending = t >= acc;
    const s = SHOTS[si];
    const key = `${s.loc}-${s.seed}-${s.mut}`;
    const T = tracks.get(key)!;
    if (key !== loadedKey) {
      await loadTrack(T.def);
      loadedKey = key;
      renderer.setGhosts(T.runs.slice(1, 5).map((r, i) => ({ name: NAMES[i], color: PAINTS[(i * 3 + 1) % PAINTS.length].body, opacity: 0.95 })));
      renderer.setCrowd(T.runs.slice(5).map((_, i) => PAINTS[(i * 5 + 2) % PAINTS.length].body));
    }
    const lead = T.runs[0].traj!;
    const local = ending ? s.dur : t - starts[si];
    const tick = Math.min(lead.ticks, s.start + Math.floor(local * 120));
    if (si !== shotIdx) { renderer.setPaint(s.paint); renderer.camMode = s.cam; const p0 = poseAt(lead, tick); renderer.snapCamera(p0.p, p0.q); shotIdx = si; }
    const cur = poseAt(lead, tick), prev = poseAt(lead, tick - Math.round(120 / fps));
    // hide any car sitting on top of the hero car (it would fill the camera)
    const near = (p: V3) => (p.x - cur.p.x) ** 2 + (p.z - cur.p.z) ** 2 < (s.cam === 'chase' ? 49 : 9);
    T.runs.slice(1, 5).forEach((r, i) => { const p = poseAt(r.traj!, tick); renderer.poseGhost(i, near(p.p) ? null : p.p, near(p.p) ? null : p.q, false); });
    T.runs.slice(5).forEach((r, i) => { const p = poseAt(r.traj!, tick); renderer.poseCrowd(i, near(p.p) ? null : p.p, near(p.p) ? null : p.q); });
    rot += cur.speed / fps / 0.36;
    const o = tick * STRIDE, a = lead.data;
    renderer.render(prev, cur, 1, [0, 1, 2, 3].map((k) => ({ susp: a[o + 7 + k], steer: k < 2 ? a[o + 11] : 0, rot, contact: true })), cur.speed, false, 1 / fps, null);
    g.drawImage(gl, 0, 0, W, H);
    g.textAlign = 'center';

    if (ending) {
      const e = (t - acc) / END;
      g.fillStyle = `rgba(13,17,22,${Math.min(0.9, e * 4)})`; g.fillRect(0, 0, W, H);
      const a2 = Math.min(1, e * 3);
      g.globalAlpha = a2;
      wordmark(W / 2, H * 0.4, 110);
      g.textAlign = 'center'; g.fillStyle = '#f3f1ec'; g.font = font(700, 34); g.fillText('A new track every day', W / 2, H * 0.4 + 70 * U);
      g.fillStyle = '#ffd0b8'; g.font = font(500, 28); g.fillText('4 pm AEST · same track for everyone', W / 2, H * 0.4 + 116 * U);
      g.fillStyle = '#ff5a1f'; g.fillRect(W / 2 - 250 * U, H * 0.4 + 170 * U, 500 * U, 84 * U);
      g.fillStyle = '#ffffff'; g.font = font(700, 32); g.fillText('PLAY FREE', W / 2, H * 0.4 + 224 * U);
      g.fillStyle = '#f3f1ec'; g.font = font(700, 30); g.fillText('kerbdle.netlify.app', W / 2, H * 0.4 + 310 * U);
      g.globalAlpha = 1;
    } else if (s.title) {
      const k = Math.min(1, local / 0.5);
      g.fillStyle = 'rgba(13,17,22,.35)'; g.fillRect(0, 0, W, H);
      g.globalAlpha = k;
      wordmark(W / 2, H * 0.42, 120);
      g.textAlign = 'center'; g.fillStyle = '#f3f1ec'; g.font = font(700, 36); g.fillText('ONE NEW TRACK EVERY DAY', W / 2, H * 0.42 + 70 * U);
      g.globalAlpha = 1;
    } else {
      // caption bar
      const k = Math.min(1, local / 0.25);
      const y = H * 0.16;
      g.globalAlpha = k;
      g.font = font(700, 54);
      const tw = g.measureText(s.caption).width;
      g.fillStyle = 'rgba(17,22,28,.85)'; g.fillRect(W / 2 - tw / 2 - 28 * U, y - 62 * U, tw + 56 * U, s.sub ? 118 * U : 84 * U);
      g.fillStyle = '#ff5a1f'; g.fillRect(W / 2 - tw / 2 - 28 * U, y - 62 * U, 8 * U, s.sub ? 118 * U : 84 * U);
      g.fillStyle = '#f3f1ec'; g.fillText(s.caption, W / 2, y);
      if (s.sub) { g.font = font(500, 26); g.fillStyle = '#ffd0b8'; g.fillText(s.sub, W / 2, y + 40 * U); }
      g.globalAlpha = 1;
      if (s.board) {
        // timer + a live top 5
        g.font = font(700, 60, true); g.fillStyle = '#f3f1ec'; g.fillText(Math.max(0, cur.time).toFixed(2), W / 2, H * 0.3);
        const order = T.runs.map((r, i) => ({ n: i < 5 ? NAMES[i] ?? 'you' : `driver${i}`, t: r.time, done: tick >= r.traj!.ticks, pr: poseAt(r.traj!, tick).time })).slice(0, 5);
        const x0 = 24 * U, y0 = H - 236 * U, pw = W - 48 * U;
        g.fillStyle = 'rgba(17,22,28,.85)'; g.fillRect(x0, y0 - 40 * U, pw, 40 * U + 208 * U);
        g.textAlign = 'left'; g.fillStyle = '#ff5a1f'; g.font = font(700, 18); g.fillText('TODAY’S TOP 5', x0 + 16 * U, y0 - 13 * U);
        order.forEach((r, i) => {
          const yy = y0 + i * 40 * U;
          g.fillStyle = '#' + PAINTS[(i * 3 + 1) % PAINTS.length].body.toString(16).padStart(6, '0'); g.fillRect(x0 + 12 * U, yy + 8 * U, 7 * U, 24 * U);
          g.textAlign = 'left'; g.fillStyle = i === 0 ? '#ffd166' : '#f3f1ec'; g.font = font(700, 22); g.fillText(`${i + 1}  ${i === 0 ? 'YOU?' : r.n}`, x0 + 30 * U, yy + 28 * U);
          g.textAlign = 'right'; g.font = font(700, 21, true); g.fillStyle = '#f3f1ec'; g.fillText(r.t.toFixed(3), x0 + pw - 16 * U, yy + 28 * U);
        });
      }
    }
    return out.toDataURL('image/jpeg', 0.9);
  }
  void THREE;
  status('ready');
  (window as unknown as { __render: unknown }).__render = { ready: true, frames: total, fps, cars: 0, frame, meta: { title: 'Kerbdle trailer' } };
}
