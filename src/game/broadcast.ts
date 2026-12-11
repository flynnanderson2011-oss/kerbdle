/**
 * Broadcast mode for the daily video: /?render=YYYY-MM-DD
 *
 * Every player's best run on that day's track, all racing at once (plus the
 * house bots), re-simulated from inputs so only real runs appear. Vertical
 * 720×1280 by default (works as a YouTube Short, TikTok and Instagram Reel).
 *
 *   intro  — date + track title over a slow orbit
 *   race   — drone shot of the whole pack, chase cam on the leader, drone again
 *   outro  — top 5 with times, most attempts, driver count, where to play
 *
 * window.__render.frame(i) draws frame i deterministically and returns a JPEG
 * data URL; scripts/render-video.mjs pipes the frames into ffmpeg.
 */
import * as THREE from 'three';
import { makeBots } from '../sim/bots';
import { fnv1a, rng } from '../sim/dmath';
import { DEFAULT_HANDLING } from '../sim/handling.config';
import { LOCATIONS } from '../sim/locations';
import { STRIDE, parseReplay, simulateTrajectory } from '../sim/replay';
import type { Q4, V3 } from '../sim/sim';
import type { TrackDef } from '../sim/track';
import { api } from '../net/supa';
import { paintCatalog, PAINTS, type Renderer } from './renderer';

interface Car { name: string; time: number; traj: { ticks: number; data: Float32Array }; color: number; attempts: number }
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const paintHex = (id: string): number => {
  const c = paintCatalog.get(id)?.body ?? PAINTS.find((p) => p.id === id)?.body ?? 0x2f7fe0;
  return typeof c === 'number' ? c : parseInt(String(c).replace('#', ''), 16);
};
const hexStr = (n: number) => '#' + n.toString(16).padStart(6, '0');

export async function startBroadcast(day: string, renderer: Renderer, getDef: (day: string) => Promise<TrackDef>, loadTrack: (d: TrackDef) => Promise<void>, opts: { n: number; fps: number }) {
  const status = (m: string) => { (window as unknown as { __renderStatus: string }).__renderStatus = m; };
  status('loading track');
  const def = await getDef(day);
  await loadTrack(def);
  await document.fonts.load('700 40px "Space Grotesk"').catch(() => null);
  await document.fonts.load('700 40px "JetBrains Mono"').catch(() => null);

  status('loading players');
  const rows = await api.board(def.id, opts.n).catch(() => []);
  const summary = await api.daySummary(day).catch(() => null);
  const cars: Car[] = [];
  // real players: fetch replays a few at a time, re-simulate each
  let next = 0;
  const work = async () => {
    while (next < rows.length) {
      const r = rows[next++];
      const raw = await api.replay(r.run_id).catch(() => null);
      if (!raw) continue;
      const rep = parseReplay(raw);
      const traj = await simulateTrajectory(def, DEFAULT_HANDLING, rep.frames, 0);
      if (traj.finishTime == null) continue;
      cars.push({ name: r.username, time: traj.finishTime, traj, color: paintHex(r.paint), attempts: 0 });
      status(`re-simulated ${cars.length} of ${rows.length}`);
    }
  };
  await Promise.all([work(), work(), work()]);
  // house bots (same five everyone sees in the game)
  status('bots');
  const br = rng(parseInt(fnv1a('bot-attempts-' + def.id), 16) >>> 0);
  for (const b of await makeBots(def, 5, DEFAULT_HANDLING, true)) {
    if (b.traj) cars.push({ name: b.name, time: b.time, traj: b.traj, color: paintHex(b.paint), attempts: 4 + Math.floor(br() * 34) });
  }
  cars.sort((a, b) => a.time - b.time);
  if (!cars.length) { status('no runs'); (window as unknown as { __render: unknown }).__render = { ready: true, frames: 0, empty: true }; return; }

  // most attempts: the real record if there is one, else whoever ground it out longest
  const botMost = cars.reduce((m, c) => (c.attempts > m.attempts ? c : m), cars[0]);
  const most = summary?.most && summary.most.count >= botMost.attempts ? summary.most : { username: botMost.name, count: botMost.attempts };

  // the leader drives the main car (the camera follows it); 2–5 are full ghosts with name tags; everyone else is the crowd
  renderer.setPaint(rows.find((r) => r.username === cars[0].name)?.paint ?? 'harbour');
  renderer.setGhosts(cars.slice(1, 5).map((c, i) => ({ name: `${i + 2} ${c.name}`, color: c.color, opacity: 0.95 })));
  renderer.setCrowd(cars.slice(5).map((c) => c.color));

  const W = window.innerWidth, H = window.innerHeight, vertical = H > W;
  const U = Math.min(W, H) / 720; // layout unit
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const g = out.getContext('2d')!;
  const gl = renderer.renderer.domElement;
  const d = new Date(day + 'T12:00:00Z');
  const dateText = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  const place = def.placeName, loc = LOCATIONS[def.location]?.label ?? '';
  const raceTicks = Math.max(...cars.map((c) => c.traj.ticks));
  const INTRO = 2.5, RACE = raceTicks / 120 + 1.2, OUTRO = 6.5;
  const total = Math.ceil((INTRO + RACE + OUTRO) * opts.fps);

  const poseAt = (t: { ticks: number; data: Float32Array }, tick: number): { p: V3; q: Q4; speed: number; time: number } => {
    const i = Math.min(t.ticks, Math.max(0, tick)) * STRIDE, a = t.data;
    return { p: { x: a[i], y: a[i + 1], z: a[i + 2] }, q: { x: a[i + 3], y: a[i + 4], z: a[i + 5], w: a[i + 6] }, speed: a[i + 12], time: a[i + 13] };
  };
  const font = (w: number, px: number, mono = false) => `${w} ${Math.round(px * U)}px ${mono ? '"JetBrains Mono", monospace' : '"Space Grotesk", sans-serif'}`;
  const panel = (x: number, y: number, w: number, h: number, a = 0.82) => { g.fillStyle = `rgba(17,22,28,${a})`; g.fillRect(x, y, w, h); };
  const wordmark = (cx: number, y: number, size: number) => {
    g.font = font(700, size); g.textAlign = 'left';
    const a = g.measureText('KERB').width, b = g.measureText('DLE').width;
    const x = cx - (a + b) / 2;
    g.fillStyle = '#f3f1ec'; g.fillText('KERB', x, y);
    g.fillStyle = '#ff5a1f'; g.fillText('DLE', x + a, y);
  };
  let rot = 0, lastF = -2, lastShot = '';
  const drawLast = () => g.drawImage(gl, 0, 0, W, H);

  function renderRace(tick: number, mode: Renderer['camMode']) {
    const lead = poseAt(cars[0].traj, tick), prevLead = poseAt(cars[0].traj, tick - Math.round(120 / opts.fps));
    if (renderer.camMode !== mode || lastShot === '') { renderer.camMode = mode; renderer.snapCamera(lead.p, lead.q); }
    lastShot = mode;
    // a car right on top of the leader would fill the chase camera: hide it while it's that close
    const near = (p: V3) => mode === 'chase' && (p.x - lead.p.x) ** 2 + (p.z - lead.p.z) ** 2 < 36;
    cars.slice(1, 5).forEach((c, i) => { const p = poseAt(c.traj, tick); renderer.poseGhost(i, near(p.p) ? null : p.p, near(p.p) ? null : p.q, false); });
    cars.slice(5).forEach((c, i) => { const p = poseAt(c.traj, tick); renderer.poseCrowd(i, near(p.p) ? null : p.p, near(p.p) ? null : p.q); });
    rot += lead.speed / opts.fps / 0.36;
    const o = Math.min(cars[0].traj.ticks, tick) * STRIDE, a = cars[0].traj.data;
    const wheels = [0, 1, 2, 3].map((k) => ({ susp: a[o + 7 + k], steer: k < 2 ? a[o + 11] : 0, rot, contact: true }));
    renderer.render(prevLead, lead, 1, wheels, lead.speed, false, 1 / opts.fps, null);
    return lead;
  }

  /** small name labels for the top 5, projected from 3D (crisp at any distance) */
  const cam = (renderer as unknown as { camera: THREE.PerspectiveCamera }).camera;
  const v3 = new THREE.Vector3();
  function labels(tick: number) {
    g.font = font(700, 18);
    cars.slice(0, 5).forEach((c, i) => {
      const p = poseAt(c.traj, tick).p;
      v3.set(p.x, p.y + 1.9, p.z).project(cam);
      if (v3.z > 1 || Math.abs(v3.x) > 1.05 || Math.abs(v3.y) > 1.05) return;
      const dist = cam.position.distanceTo(new THREE.Vector3(p.x, p.y, p.z));
      if (dist < 4) return;
      const x = (v3.x + 1) / 2 * W, y = (1 - v3.y) / 2 * H;
      const text = `${i + 1} ${c.name}`;
      const w = g.measureText(text).width + 22 * U, h = 28 * U;
      g.globalAlpha = Math.min(1, (dist - 4) / 4);
      g.fillStyle = 'rgba(17,22,28,.82)'; g.fillRect(x - w / 2, y - h, w, h);
      g.fillStyle = hexStr(c.color); g.fillRect(x - w / 2, y - h, 5 * U, h);
      g.fillStyle = '#f3f1ec'; g.textAlign = 'center'; g.fillText(text, x + 3 * U, y - 8 * U);
      g.globalAlpha = 1;
    });
  }

  function frame(f: number): string {
    if (f !== lastF + 1) lastShot = '';
    lastF = f;
    const t = f / opts.fps;
    g.textAlign = 'left';
    if (t < INTRO) {
      // ── intro: title over a slow orbit of the start line ──
      renderRace(0, 'orbit');
      drawLast();
      g.fillStyle = 'rgba(13,17,22,.55)'; g.fillRect(0, 0, W, H);
      const cy = H * 0.42;
      wordmark(W / 2, cy - 40 * U, 96);
      g.textAlign = 'center';
      g.fillStyle = '#f3f1ec'; g.font = font(700, 40); g.fillText(dateText, W / 2, cy + 30 * U);
      g.fillStyle = '#ffd0b8'; g.font = font(500, 30); g.fillText(`${place} · ${loc}`, W / 2, cy + 78 * U);
      g.fillStyle = '#f3f1ec'; g.font = font(700, 30); g.fillText(`${cars.length} drivers. One race.`, W / 2, cy + 150 * U);
    } else if (t < INTRO + RACE) {
      // ── the race ──
      const rt = t - INTRO, tick = Math.floor(rt * 120), frac = rt / RACE;
      const lead = renderRace(tick, frac < 0.22 || frac > 0.8 ? 'drone' : 'chase');
      drawLast();
      labels(tick);
      // top banner
      panel(0, 0, W, 112 * U, 0.78);
      g.fillStyle = '#ff5a1f'; g.fillRect(0, 112 * U - 4 * U, W, 4 * U);
      wordmark(vertical ? W / 2 : 150 * U, 52 * U, 44);
      g.textAlign = 'center'; g.fillStyle = '#d6dbe0'; g.font = font(500, 22);
      g.fillText(`${dateText} · ${place}`, vertical ? W / 2 : 150 * U, 88 * U);
      // timer
      g.font = font(700, 64, true); g.fillStyle = '#f3f1ec';
      g.fillText(Math.max(0, lead.time).toFixed(2), W / 2, (vertical ? 200 : 190) * U);
      // live top 5: finished cars by time, then by distance
      const live = cars.map((c) => ({ c, done: tick >= c.traj.ticks, s: poseAt(c.traj, tick) }));
      const order = live.sort((a, b) => (a.done && b.done ? a.c.time - b.c.time : a.done ? -1 : b.done ? 1 : 0)).slice(0, 5);
      const x0 = 24 * U, y0 = H - (vertical ? 236 : 236) * U, rowH = 40 * U, pw = vertical ? W - 48 * U : 420 * U;
      panel(x0, y0 - 40 * U, pw, 40 * U + rowH * 5 + 8 * U);
      g.textAlign = 'left'; g.fillStyle = '#ff5a1f'; g.font = font(700, 18); g.fillText('TOP 5', x0 + 16 * U, y0 - 13 * U);
      g.textAlign = 'right'; g.fillStyle = '#a3adb8'; g.fillText(`${cars.length} DRIVERS`, x0 + pw - 16 * U, y0 - 13 * U);
      order.forEach((r, i) => {
        const y = y0 + i * rowH;
        g.fillStyle = hexStr(r.c.color); g.fillRect(x0 + 12 * U, y + 8 * U, 7 * U, rowH - 16 * U);
        g.textAlign = 'left'; g.fillStyle = '#f3f1ec'; g.font = font(700, 22);
        g.fillText(`${i + 1}  ${r.c.name}`.slice(0, 22), x0 + 30 * U, y + 28 * U);
        if (r.done) { g.textAlign = 'right'; g.font = font(700, 21, true); g.fillText(r.c.time.toFixed(3), x0 + pw - 16 * U, y + 28 * U); }
      });
    } else {
      // ── results card over the last shot ──
      if (lastShot === '') renderRace(raceTicks, 'drone');
      drawLast();
      g.fillStyle = 'rgba(13,17,22,.86)'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#ff5a1f'; g.fillRect(0, 0, W, 8 * U);
      const top = vertical ? 150 * U : 80 * U;
      wordmark(W / 2, top, 64);
      g.textAlign = 'center'; g.fillStyle = '#d6dbe0'; g.font = font(500, 26);
      g.fillText(`${dateText} · ${place}`, W / 2, top + 50 * U);
      const lx = vertical ? 40 * U : W / 2 - 340 * U, lw = vertical ? W - 80 * U : 680 * U;
      let y = top + 120 * U;
      g.textAlign = 'left'; g.fillStyle = '#ff5a1f'; g.font = font(700, 24); g.fillText('TOP 5', lx, y); y += 20 * U;
      cars.slice(0, 5).forEach((c, i) => {
        g.fillStyle = i % 2 ? '#161c23' : '#1c232c'; g.fillRect(lx, y, lw, 64 * U);
        g.fillStyle = hexStr(c.color); g.fillRect(lx, y, 8 * U, 64 * U);
        g.fillStyle = i === 0 ? '#ffd166' : '#f3f1ec'; g.font = font(700, 30); g.textAlign = 'left';
        g.fillText(`${i + 1}  ${c.name}`.slice(0, 20), lx + 24 * U, y + 43 * U);
        g.font = font(700, 28, true); g.textAlign = 'right'; g.fillStyle = '#f3f1ec'; g.fillText(c.time.toFixed(3), lx + lw - 20 * U, y + 43 * U);
        y += 70 * U;
      });
      y += 40 * U;
      g.fillStyle = '#1c232c'; g.fillRect(lx, y, lw, 110 * U);
      g.textAlign = 'left'; g.fillStyle = '#ff5a1f'; g.font = font(700, 22); g.fillText('MOST ATTEMPTS', lx + 24 * U, y + 38 * U);
      g.fillStyle = '#f3f1ec'; g.font = font(700, 34); g.fillText(`${most.username}`.slice(0, 18), lx + 24 * U, y + 84 * U);
      g.textAlign = 'right'; g.font = font(700, 34, true); g.fillText(`${most.count} tries`, lx + lw - 24 * U, y + 84 * U);
      y += 170 * U;
      g.textAlign = 'center'; g.fillStyle = '#f3f1ec'; g.font = font(700, 30); g.fillText(`${cars.length} drivers raced today`, W / 2, y);
      g.fillStyle = '#ffd0b8'; g.font = font(500, 26); g.fillText('New track every day · 4 pm AEST', W / 2, y + 48 * U);
      g.fillStyle = '#f3f1ec'; g.font = font(700, 30); g.fillText('kerbdle.netlify.app', W / 2, y + 100 * U);
    }
    return out.toDataURL('image/jpeg', 0.9);
  }

  status('ready');
  (window as unknown as { __render: unknown }).__render = {
    ready: true, frames: total, fps: opts.fps, cars: cars.length, frame,
    meta: { day, dateText, place, location: loc, drivers: cars.length, top5: cars.slice(0, 5).map((c) => ({ name: c.name, time: +c.time.toFixed(3) })), most },
  };
}
