/**
 * Broadcast mode for the daily "top 100 at once" video: /?render=YYYY-MM-DD
 *
 * Loads that day's track and the top runs' replays, re-simulates every one
 * (so the video can only show runs that really happen with this physics),
 * then exposes window.__render.frame(i) which draws frame i deterministically
 * and returns a JPEG data URL. scripts/render-top100.mjs drives it and pipes
 * the frames into ffmpeg.
 */
import { DEFAULT_HANDLING } from '../sim/handling.config';
import { STRIDE, parseReplay, simulateTrajectory, type Trajectory } from '../sim/replay';
import type { Q4, V3 } from '../sim/sim';
import type { TrackDef } from '../sim/track';
import { api } from '../net/supa';
import { paintCatalog, type Renderer } from './renderer';
import { LOCATIONS } from '../sim/locations';

interface Car { rank: number; name: string; time: number; traj: Trajectory; color: number }
const POINTS = [100, 90, 82, 75, 69, 64, 60, 56, 53, 50];

export async function startBroadcast(day: string, renderer: Renderer, getDef: (day: string) => Promise<TrackDef>, loadTrack: (d: TrackDef) => Promise<void>, opts: { n: number; fps: number }) {
  const status = (m: string) => { (window as unknown as { __renderStatus: string }).__renderStatus = m; };
  status('loading track');
  const def = await getDef(day);
  await loadTrack(def);
  status('loading board');
  const rows = await api.board(def.id, opts.n);
  const cars: Car[] = [];
  for (const r of rows.slice(0, opts.n)) {
    status(`re-simulating ${cars.length + 1} of ${rows.length}`);
    const raw = await api.replay(r.run_id).catch(() => null);
    if (!raw) continue;
    const rep = parseReplay(raw);
    const traj = await simulateTrajectory(def, DEFAULT_HANDLING, rep.frames, 0);
    if (traj.finishTime == null) continue;
    const pc = paintCatalog.get(r.paint)?.body ?? '#2f7fe0';
    cars.push({ rank: r.rank, name: r.username, time: traj.finishTime, traj, color: typeof pc === 'number' ? pc : parseInt(String(pc).replace('#', ''), 16) });
  }
  cars.sort((a, b) => a.time - b.time);
  if (!cars.length) { status('no runs'); (window as unknown as { __render: unknown }).__render = { ready: true, frames: 0, empty: true }; return; }

  // car 0 drives the "main" car (the camera follows the winner); the rest are drawn as solid ghosts
  renderer.setPaint(rows.find((r) => r.username === cars[0].name)?.paint ?? 'harbour');
  renderer.setGhosts(cars.slice(1).map((c, i) => ({ name: `${i + 2}. ${c.name}`, color: c.color, opacity: 0.92 })));

  const raceTicks = Math.max(...cars.map((c) => c.traj.ticks));
  const raceFrames = Math.ceil((raceTicks / 120 + 1.5) * opts.fps);
  const resultFrames = 7 * opts.fps;
  const W = 1280, H = 720;
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const g = out.getContext('2d')!;
  const gl = renderer.renderer.domElement;
  const place = def.placeName;
  const loc = LOCATIONS[def.location]?.label ?? '';

  const poseAt = (t: Trajectory, tick: number): { p: V3; q: Q4; speed: number; time: number } => {
    const i = Math.min(t.ticks, Math.max(0, tick)) * STRIDE, d = t.data;
    return { p: { x: d[i], y: d[i + 1], z: d[i + 2] }, q: { x: d[i + 3], y: d[i + 4], z: d[i + 5], w: d[i + 6] }, speed: d[i + 12], time: d[i + 13] };
  };
  let rot = 0;
  let lastF = -2;

  function frame(f: number): string {
    if (f < raceFrames) {
      const tick = Math.floor((f / opts.fps) * 120);
      const lead = poseAt(cars[0].traj, tick), prevLead = poseAt(cars[0].traj, tick - Math.round(120 / opts.fps));
      if (f !== lastF + 1) renderer.snapCamera(lead.p, lead.q);
      lastF = f;
      cars.slice(1).forEach((c, i) => { const p = poseAt(c.traj, tick); renderer.poseGhost(i, p.p, p.q, i < 9); });
      rot += lead.speed / opts.fps / 0.36;
      const wheels = [0, 1, 2, 3].map((k) => { const o = Math.min(cars[0].traj.ticks, tick) * STRIDE; return { susp: cars[0].traj.data[o + 7 + k], steer: k < 2 ? cars[0].traj.data[o + 11] : 0, rot, contact: true }; });
      renderer.render(prevLead, lead, 1, wheels, lead.speed, false, 1 / opts.fps, null);
      g.drawImage(gl, 0, 0, W, H);
      // overlay: title, timer, live top 10 by distance
      const raceT = Math.max(0, lead.time);
      g.fillStyle = 'rgba(17,22,28,.82)'; g.fillRect(24, 22, 470, 56);
      g.fillStyle = '#ff5a1f'; g.fillRect(24, 22, 6, 56);
      g.fillStyle = '#f3f1ec'; g.font = '700 26px "Space Grotesk", sans-serif'; g.fillText(`KERBDLE · ${place}`, 42, 50);
      g.font = '500 15px "Space Grotesk", sans-serif'; g.fillStyle = '#8e98a3'; g.fillText(`${day} · ${loc} · top ${cars.length} at once`, 42, 70);
      g.fillStyle = 'rgba(17,22,28,.82)'; g.fillRect(W / 2 - 90, 22, 180, 56);
      g.fillStyle = '#f3f1ec'; g.font = '700 38px "JetBrains Mono", monospace'; g.textAlign = 'center'; g.fillText(raceT.toFixed(2), W / 2, 63); g.textAlign = 'left';
      const live = cars.map((c) => ({ c, done: tick >= c.traj.ticks, prog: poseAt(c.traj, tick).time })).sort((a, b) => (a.done && b.done ? a.c.time - b.c.time : a.done ? -1 : b.done ? 1 : 0)).slice(0, 10);
      live.forEach((r, i) => {
        const y = 110 + i * 30;
        g.fillStyle = 'rgba(17,22,28,.78)'; g.fillRect(24, y, 300, 26);
        g.fillStyle = '#' + r.c.color.toString(16).padStart(6, '0'); g.fillRect(24, y, 5, 26);
        g.fillStyle = '#f3f1ec'; g.font = '700 15px "Space Grotesk", sans-serif'; g.fillText(`${r.c.rank}. ${r.c.name}`.slice(0, 24), 38, y + 18);
        if (r.done) { g.font = '700 14px "JetBrains Mono", monospace'; g.textAlign = 'right'; g.fillText(r.c.time.toFixed(3), 316, y + 18); g.textAlign = 'left'; }
      });
    } else {
      // results card
      g.fillStyle = '#11161c'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#ff5a1f'; g.fillRect(0, 0, W, 8);
      g.fillStyle = '#f3f1ec'; g.font = '700 44px "Space Grotesk", sans-serif'; g.fillText(`${place} · final top 10`, 80, 110);
      g.font = '500 20px "Space Grotesk", sans-serif'; g.fillStyle = '#8e98a3'; g.fillText(`Kerbdle daily · ${day} · season points awarded`, 80, 146);
      cars.slice(0, 10).forEach((c, i) => {
        const y = 200 + i * 46;
        g.fillStyle = i % 2 ? '#161c23' : '#1c232c'; g.fillRect(80, y, W - 160, 42);
        g.fillStyle = '#' + c.color.toString(16).padStart(6, '0'); g.fillRect(80, y, 6, 42);
        g.fillStyle = '#f3f1ec'; g.font = '700 22px "Space Grotesk", sans-serif'; g.fillText(`${i + 1}.  ${c.name}`, 104, y + 29);
        g.font = '700 22px "JetBrains Mono", monospace'; g.textAlign = 'right'; g.fillText(c.time.toFixed(3), W - 280, y + 29);
        g.fillStyle = '#ff5a1f'; g.fillText(`+${POINTS[i] + 1} pts`, W - 100, y + 29); g.textAlign = 'left';
      });
      g.fillStyle = '#8e98a3'; g.font = '500 18px "Space Grotesk", sans-serif'; g.fillText('New track every day at 4 pm AEST · kerbdle.netlify.app', 80, H - 40);
    }
    return out.toDataURL('image/jpeg', 0.88);
  }

  status('ready');
  (window as unknown as { __render: unknown }).__render = { ready: true, frames: raceFrames + resultFrames, fps: opts.fps, cars: cars.length, frame };
}
