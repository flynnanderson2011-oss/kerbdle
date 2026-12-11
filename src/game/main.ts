import '@fontsource/space-grotesk/latin-500.css';
import '@fontsource/space-grotesk/latin-700.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import './style.css';
import { Bot } from '../sim/bot';
import { selftest } from '../sim/selftest';
import { DT, Sim, TICK_RATE, rotate, type Q4, type V3 } from '../sim/sim';
import { TEST_TRACK } from '../sim/tracks/testTrack';
import type { TrackDef } from '../sim/track';
import { buildValidTrack, dailySpec, dailyTrack, dayNumber } from '../sim/generator';
import { LOCATION_IDS, LOCATIONS, MUTATOR_LABELS, type LocationId } from '../sim/locations';
import { fmtDelta, fmtTime, Hud } from './hud';
import { Input, isTypingTarget, mountTouch } from './input';
import { getLeaderboard, type LbRow } from './leaderboard';
import { PAINTS, paintCatalog, Renderer } from './renderer';
import { ACTION_LABELS, type Action, DEFAULT_SETTINGS, keyLabel, loadPB, loadSettings, padLabel, savePB, saveSettings, type Settings } from './settings';
import { dayKey, loadStats, recordAttempt, recordFinish, recordPlaytime, streak, theoreticalBest, trackStats } from './stats';
import { loadTuning, TuningPanel } from './tuning';
import { GameAudio } from './audio';
import { type InputFrame } from '../sim/input';
import { parseReplay, type Replay, replayFromLink, replayToLink, serializeReplay, simulateTrajectory, STRIDE, type Trajectory } from '../sim/replay';
import { fnv1a } from '../sim/dmath';
import { physicsVersion } from '../sim/sim';
import { DEFAULT_HANDLING } from '../sim/handling.config';
import type { Mutator } from '../sim/locations';
import { api, type DailyInfo, ONLINE_ENABLED } from '../net/supa';
import { Online, withTimeout } from './online';
import { PaintEditor } from './painteditor';
import { AdminPanel } from './admin';
import { Multiplayer } from './multiplayer';
import { startBroadcast } from './broadcast';
import { startTrailer } from './trailer';
import { type BotRun, makeBots } from '../sim/bots';

const app = document.getElementById('app')!;
let settings: Settings = loadSettings();
const S = () => settings;
const isAdmin = new URLSearchParams(location.search).has('admin') || location.hash === '#admin';
const tuning = loadTuning();
let TRACK: TrackDef = TEST_TRACK;
let trackKind: 'daily' | 'archive' | 'practice' | 'mp' = 'practice';
/** today's track came with the server's seed (so runs can be posted) */
let dailyOnline = false;
let finishFrames = 0;

type State = 'menu' | 'race' | 'replay';
let state: State = 'menu';
let menuCam: 'menu' | 'garage' = 'menu';
let paused = false;
let sim: Sim;
let prev: { p: V3; q: Q4 };
let cur: { p: V3; q: Q4 };
let acc = 0;
let finishShown = false;
let playAccum = 0;
let autopilot: Bot | null = null;
let frozen = false;
const audio = new GameAudio();
let boostT = 0;
const unlockAudio = () => { audio.unlock(); audio.setVolumes(settings); audio.setTrack(TRACK); };
window.addEventListener('pointerdown', unlockAudio, { capture: true });
window.addEventListener('keydown', unlockAudio, { capture: true });
window.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('button,.tile,[data-a]')) audio.click(); }, { capture: true });
/** every input since the last reset (this attempt's replay) */
let recorded: InputFrame[] = [];
let lastFinishReplay: Replay | null = null;
interface Ghost { key: string; name: string; color: number; traj: Trajectory }
let ghosts: Ghost[] = [];
const ghostPicks = new Map<string, { name: string; replay: Replay }>();
const trajCache = new Map<string, Trajectory>();
let ghostBuildToken = 0;

const renderer = new Renderer(app, S);
const hud = new Hud(app, S);
const input = new Input(S);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
function el(html: string, parent: HTMLElement = app): HTMLElement {
  const d = document.createElement('div');
  d.innerHTML = html.trim();
  const e = d.firstElementChild as HTMLElement;
  parent.appendChild(e);
  return e;
}

// ── icons (inline SVG, 24×24, stroke) ───────────────────────────────────
const I = (d: string) => `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  single: I('<path d="M4 18c3-8 13-8 16 0"/><circle cx="12" cy="9" r="2.5"/><path d="M12 11.5V20"/>'),
  multi: I('<circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M2 20c1-4 4-6 6-6s5 2 6 6M10 20c1-4 4-6 6-6s5 2 6 6"/>'),
  garage: I('<path d="M3 20V9l9-5 9 5v11"/><path d="M7 20v-7h10v7M7 16h10"/>'),
  board: I('<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4"/>'),
  stats: I('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  shop: I('<path d="M4 7h16l-1.5 12h-13z"/><path d="M9 7a3 3 0 0 1 6 0"/>'),
  video: I('<rect x="3" y="5" width="18" height="14" rx="1"/><path d="M10 9l5 3-5 3z"/>'),
  profile: I('<circle cx="12" cy="8" r="4"/><path d="M4 21c1-5 5-7 8-7s7 2 8 7"/>'),
  gear: I('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>'),
  close: I('<path d="M6 6l12 12M18 6 6 18"/>'),
};

// ── main menu ───────────────────────────────────────────────────────────
const tile = (a: string, icon: string, title: string, sub: string, soon = '') =>
  `<button class="tile" data-a="${a}">${icon}<span class="t-title">${title}</span>${sub ? `<span class="t-sub">${sub}</span>` : ''}${soon ? `<span class="soon">${soon}</span>` : ''}</button>`;

const menu = el(`<div class="screen menu">
  <header class="topbar">
    <div class="logo">KERB<span>DLE</span></div>
    <div class="top-right">
      <button class="pill" data-a="shop" title="Coins: earn them by racing, spend them in the shop"><i class="coin"></i><b id="coins">0</b></button>
      <button class="chip hidden" id="install-btn" data-a="install">Install app</button>
      <button class="chip" data-a="profile"><span class="avatar" id="me-initial">G</span><span id="me-name">Guest</span></button>
      <button class="icon-btn" data-a="settings" aria-label="Settings">${ICON.gear}</button>
    </div>
  </header>
  <div id="banner" class="banners"></div>
  <div class="menu-main">
    <section class="daily">
      <div class="daily-head"><span class="eyebrow">Daily race</span><span class="date" id="d-date"></span></div>
      <div class="daily-body">
        <div class="daily-info">
          <div class="place" id="d-place">…</div>
          <div class="meta" id="d-meta">Building today’s track…</div>
          <div class="mut" id="d-mut">No mutator today</div>
        </div>
        <canvas class="thumb" id="thumb" width="220" height="220"></canvas>
      </div>
      <div class="daily-stats">
        <div><b id="d-best">—</b><span>Best</span></div>
        <div><b id="d-rank">—</b><span>Rank</span></div>
        <div><b id="d-next">--:--:--</b><span>New track in</span></div>
      </div>
      <div class="race-row">
        <button class="btn primary race" data-a="drive">RACE <kbd>Enter</kbd></button>
        <button class="btn ghosts-btn" data-a="ghosts" title="Pick the ghosts you race">Ghosts <b id="g-count">0</b></button>
      </div>
    </section>
    <nav class="tiles">
      ${tile('single', ICON.single, 'Solo', '')}
      ${tile('multiplayer', ICON.multi, 'Multiplayer', '')}
      ${tile('garage', ICON.garage, 'Garage', '')}
      ${tile('leaderboard', ICON.board, 'Leaderboard', '')}
      ${tile('stats', ICON.stats, 'Stats', '')}
      ${tile('shop', ICON.shop, 'Shop', '')}
      ${tile('videos', ICON.video, 'Videos', '')}
      ${tile('profile', ICON.profile, 'Profile', '')}
    </nav>
  </div>
  <aside class="top5">
    <div class="eyebrow">Top 5 today</div>
    <ol id="top5"><li class="empty">Loading…</li></ol>
    <button class="link" data-a="leaderboard">See all</button>
  </aside>
  <div class="menu-foot" id="menu-help"></div>
</div>`);

const sheet = el(`<div class="overlay sheet hidden"><div class="panel wide"><div class="sheet-head"><h2 id="sheet-title"></h2><button class="icon-btn" data-a="close-sheet" aria-label="Close">${ICON.close}</button></div><div id="sheet-body"></div></div></div>`);
const garageEl = el(`<div class="garage hidden"></div>`);
const pauseEl = el(`<div class="overlay hidden"><div class="panel">
  <h2>Paused</h2>
  <div class="btn-col">
    <button class="btn" data-a="resume">Resume</button>
    <button class="btn" data-a="restart">Restart (F)</button>
    <button class="btn" data-a="settings">Settings</button>
    <button class="btn" data-a="menu">Main menu</button>
  </div></div></div>`);
const finishEl = el(`<div class="overlay hidden"><div class="panel" id="finish-panel"></div></div>`);
const loadingEl = el(`<div class="overlay loading hidden"><div class="panel"><h2>Loading</h2><div class="big-load" id="load-text">Building today’s track…</div><div class="load-bar"><i></i></div></div></div>`);
const settingsEl = el(`<div class="overlay hidden" style="z-index:35"><div class="panel settings" id="settings-panel"></div></div>`);

function openSheet(title: string, body: string) {
  (sheet.querySelector('#sheet-title') as HTMLElement).textContent = title;
  (sheet.querySelector('#sheet-body') as HTMLElement).innerHTML = body;
  sheet.classList.remove('hidden');
}
function closeSheet() { sheet.classList.add('hidden'); }
const sheetBody = () => (sheet.classList.contains('hidden') ? null : (sheet.querySelector('#sheet-body') as HTMLElement));

const toastWrap = el(`<div class="toasts"></div>`);
function toast(msg: string, kind: 'good' | 'bad' | 'info' = 'info') {
  const t = el(`<div class="toast ${kind}">${esc(msg)}</div>`, toastWrap);
  setTimeout(() => t.classList.add('out'), 3600);
  setTimeout(() => t.remove(), 4200);
}

const online = new Online({
  openSheet, closeSheet, sheetBody, toast, menu,
  previewPaint: (p) => renderer.setPaint(p),
  equippedChanged: (id) => renderer.setPaint(id),
  openGarage: (m) => showGarage(m),
  openPaintEditor: () => { closeSheet(); menu.classList.add('hidden'); menuCam = 'garage'; paintEditor.open(); },
  openAdmin: () => { closeSheet(); adminPanel.open(); },
});
const paintEditor = new PaintEditor(app, renderer, () => { menuCam = 'menu'; renderer.setPaint(online.equipped); menu.classList.remove('hidden'); }, toast);
/** version string a fresh, untuned client reports (Rapier must be loaded first) */
const verifyVersion = () => physicsVersion(DEFAULT_HANDLING);
async function resimReplay(raw: string): Promise<number | null> {
  const r = parseReplay(raw);
  const def = await resolveTrack(r.trackId);
  if (!def) return null;
  const t = await simulateTrajectory(def, DEFAULT_HANDLING, r.frames);
  return t.finishTime != null ? Math.round(t.finishTime * 1000) : null;
}
const adminPanel = new AdminPanel(app, {
  toast,
  watchReplay: (raw, who) => openViewer(parseReplay(raw), who),
  resim: resimReplay,
  driveTrack: (def) => { showLoading('Loading the track…'); loadTrack(def, 'practice').then(() => { hideLoading(); startRace(); }); },
  buildFromSeed: async (day, seed, loc, mut) => { showLoading('Generating…'); try { return await dailyTrack(day, undefined, { seed, location: loc, mutator: mut }); } finally { hideLoading(); } },
  physicsVersion: verifyVersion,
});
let mp: Multiplayer;

// ── touch + tuning ──────────────────────────────────────────────────────
let touchEl: HTMLElement | null = null;
function applyTouch() {
  const on = settings.touchMode === 'on' || (settings.touchMode === 'auto' && matchMedia('(pointer: coarse)').matches);
  if (on && !touchEl) touchEl = mountTouch(app, input, (a) => edge(a));
  touchEl?.classList.toggle('hidden', !on || state !== 'race');
  document.body.classList.toggle('touch-on', on);
}

const tunePanel = new TuningPanel(app, tuning, () => { if (sim) Object.assign(sim.h, tuning); }, () => rebuildSim());
const tuneBtn = isAdmin ? el(`<button class="tune-btn hidden">TUNE</button>`) : null;
tuneBtn?.addEventListener('click', () => tunePanel.toggle());
window.addEventListener('keydown', (e) => {
  if (isTypingTarget(e.target)) return;
  if (e.code === 'Backquote') tunePanel.toggle();
  if (e.code === 'KeyP' && isAdmin && state === 'race') autopilot = autopilot ? null : new Bot(sim);
});

// ── menu data ───────────────────────────────────────────────────────────
function nextDrop(): number {
  const now = new Date();
  const t = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 6, 0, 0));
  if (t.getTime() <= now.getTime()) t.setUTCDate(t.getUTCDate() + 1);
  return t.getTime();
}
function updateCountdown() {
  const ms = Math.max(0, nextDrop() - Date.now());
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
  (menu.querySelector('#d-next') as HTMLElement).textContent = `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
setInterval(() => { if (state === 'menu') updateCountdown(); }, 1000);

let board: LbRow[] = [];

// ── house bots: 5 seeded drivers who race each daily track ─────────────
let bots: (BotRun & { raw: string })[] = [];
let botsFor = '';
let botsBusy: Promise<void> | null = null;
function ensureBots(): Promise<void> {
  const def = dailyDef;
  if (!def || def === TEST_TRACK || botsFor === def.id) return Promise.resolve();
  if (botsBusy) return botsBusy;
  botsBusy = (async () => {
    const key = 'kerbdle.bots.' + def.id + '.' + verifyVersion();
    let list: (BotRun & { raw: string })[] | null = null;
    try {
      const c = JSON.parse(localStorage.getItem(key) ?? 'null') as { name: string; time: number; splits: number[]; paint: string; raw: string }[] | null;
      if (c?.length) list = c.map((b) => { const r = parseReplay(b.raw); return { ...b, frames: r.frames, physics: r.physics }; });
    } catch { /* rebuild */ }
    if (!list) {
      const made = await makeBots(def, 5, DEFAULT_HANDLING, true);
      list = made.map((b) => ({ ...b, raw: serializeReplay({ v: 1, trackId: def.id, physics: b.physics, time: b.time, frames: b.frames }) }));
      for (const b of list) if (b.traj) trajCache.set(`bot:${b.name}|${def.id}|${b.frames.length}`, b.traj as Trajectory);
      try { localStorage.setItem(key, JSON.stringify(list.map(({ name, time, splits, paint, raw }) => ({ name, time, splits, paint, raw })))); } catch { /* full */ }
    }
    bots = list;
    botsFor = def.id;
  })().finally(() => { botsBusy = null; });
  return botsBusy;
}
/** Real rows + bots, ranked together (bots only on the daily board). */
function withBots(rows: LbRow[], trackId: string): LbRow[] {
  if (botsFor !== trackId || !bots.length) return rows.map((r, i) => ({ ...r, at: r.at || i + 1 }));
  const real = rows.map((r, i) => ({ ...r, at: (r.at || i + 1) + bots.filter((b) => b.time < r.time).length }));
  const fake: LbRow[] = bots.map((b, i) => ({ id: 'bot' + i, name: b.name, time: b.time, splits: b.splits, me: false, hasReplay: true, replay: b.raw, status: 'verified',
    at: 1 + rows.filter((r) => r.time < b.time).length + bots.filter((o) => o.time < b.time).length }));
  return [...real, ...fake].sort((a, b) => a.at - b.at || a.time - b.time);
}

async function refreshBoard() {
  const lb = await getLeaderboard();
  const id = (dailyDef ?? TRACK).id;
  let rows: LbRow[] = [];
  try { rows = await lb.top(id, 100); } catch { rows = []; }
  board = withBots(rows, id);
  const top5 = menu.querySelector('#top5') as HTMLElement;
  top5.innerHTML = board.length
    ? board.slice(0, 5).map((r) => `<li class="${r.me ? 'me' : ''}"><span class="rk">${r.at}</span><span class="nm">${esc(r.name)}</span><span class="tm">${fmtTime(r.time)}</span></li>`).join('')
    : `<li class="empty">No times yet. Be first.</li>`;
  const mine = board.find((r) => r.me);
  (menu.querySelector('#d-rank') as HTMLElement).textContent = mine ? `#${mine.at}` : '—';
  online.renderMenuBits();
}

function trackMeta(d: TrackDef): string {
  const kit = LOCATIONS[d.location] ?? LOCATIONS.suburbs;
  const tod = d.timeOfDay[0].toUpperCase() + d.timeOfDay.slice(1);
  const wx = d.weather === 'rain' ? 'Rain' : d.weather === 'fog' ? 'Fog' : 'Clear';
  return `${kit.label} · ${tod} · ${wx}`;
}

function updateMenuText() {
  const daily = dailyDef ?? TRACK;
  (menu.querySelector('#d-place') as HTMLElement).textContent = daily.placeName;
  (menu.querySelector('#d-meta') as HTMLElement).textContent = trackMeta(daily);
  const mut = daily.mutator ?? 'none';
  const mutEl = menu.querySelector('#d-mut') as HTMLElement;
  mutEl.textContent = mut === 'none' ? 'Normal conditions' : MUTATOR_LABELS[mut];
  mutEl.classList.toggle('on', mut !== 'none');
  const pb = loadPB(daily.id);
  (menu.querySelector('#d-best') as HTMLElement).textContent = pb ? fmtTime(pb.time) : '—';
  const d = new Date();
  (menu.querySelector('#d-date') as HTMLElement).textContent = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const touch = document.body.classList.contains('touch-on');
  (menu.querySelector('#menu-help') as HTMLElement).textContent = touch
    ? 'Drag left side to steer'
    : 'WASD drive · Space drift · F restart · Esc pause';
  updateCountdown();
  refreshBoard();
}

function drawThumb() {
  const c = (menu.querySelector('#thumb') as HTMLCanvasElement).getContext('2d')!;
  const Ss = sim.track.samples;
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const s of Ss) { x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); z0 = Math.min(z0, s.z); z1 = Math.max(z1, s.z); }
  const W = 220, pad = 22, k = Math.min((W - pad * 2) / (x1 - x0), (W - pad * 2) / (z1 - z0));
  const P = (x: number, z: number) => [W - ((W - (x1 - x0) * k) / 2 + (x - x0) * k), W - ((W - (z1 - z0) * k) / 2 + (z - z0) * k)];
  c.clearRect(0, 0, W, W);
  c.lineCap = 'round'; c.lineJoin = 'round';
  const path = () => { c.beginPath(); Ss.forEach((s, i) => { const [x, y] = P(s.x, s.z); if (!i || s.gap) c.moveTo(x, y); else c.lineTo(x, y); }); };
  c.strokeStyle = 'rgba(255,255,255,.12)'; c.lineWidth = 16; path(); c.stroke();
  c.strokeStyle = '#f3f1ec'; c.lineWidth = 6; path(); c.stroke();
  sim.track.gates.forEach((g, i) => {
    const [x, y] = P(g.x, g.z);
    c.fillStyle = i === 0 || i === sim.track.gates.length - 1 ? '#11161c' : TRACK.accent;
    c.strokeStyle = '#fff'; c.lineWidth = 2.5;
    c.beginPath(); c.arc(x, y, 7, 0, 7); c.fill(); c.stroke();
  });
}

// ── screens ─────────────────────────────────────────────────────────────
async function showLeaderboard(tab: 'today' | 'season' = 'today') {
  const D = dailyDef ?? TRACK;
  openSheet('Leaderboard', `<div class="seg"><button class="${tab === 'today' ? 'on' : ''}" data-a="lb-today">Today</button><button class="${tab === 'season' ? 'on' : ''}" data-a="lb-season">Season</button><span class="lb-src" id="lb-src"></span></div><div id="lb-body" class="note">Loading…</div>`);
  if (tab === 'season') { await online.fillSeason(); return; }
  const lb = await getLeaderboard();
  let rows: LbRow[] = [];
  let err = '';
  try { rows = withBots(await lb.top(D.id, 100), D.id); board = rows; } catch (e) { err = (e as Error).message; rows = withBots([], D.id); board = rows; }
  const src = sheet.querySelector('#lb-src') as HTMLElement | null;
  if (src) src.textContent = lb.kind === 'online' ? (dailyOnline ? esc(D.placeName) : 'Offline') : lb.kind === 'shared' ? 'Preview' : 'This device';
  const body = sheet.querySelector('#lb-body') as HTMLElement | null;
  if (!body) return;
  if (err && !rows.length) { body.innerHTML = `Couldn't load the board (${esc(err)}). You can still race; your time is saved on this device.`; return; }
  if (!rows.length) { body.innerHTML = 'No times yet. Be first.'; return; }
  const best = rows[0].time;
  body.className = '';
  body.innerHTML = `<table class="lb"><thead><tr><th>#</th><th>Driver</th><th>Time</th><th>Gap</th><th></th></tr></thead><tbody>${rows.map((r, i) =>
    `<tr class="${r.me ? 'me' : ''}"><td>${r.at || i + 1}</td><td>${esc(r.name)}${r.status === 'pending' ? ' <small class="dim" title="Waiting for the re-simulation check">•</small>' : ''}</td><td class="mono">${fmtTime(r.time)}</td><td class="mono dim">${i ? '+' + (r.time - best).toFixed(3) : '—'}</td><td class="lb-act">${r.hasReplay ? `<button class="mini ${ghostSelection(D.id).includes(ghostKeyFor(r)) ? 'on' : ''}" data-ghost="${esc(r.id)}">Ghost</button><button class="mini" data-watch="${esc(r.id)}">Watch</button>` : ''}</td></tr>`).join('')}</tbody></table>
    <p class="note">Tap Ghost to race them (up to 6). Manage them all under Ghosts.</p>`;
}

function chart(points: [number, number][], w = 560, h = 140): string {
  if (points.length < 2) return `<div class="note">Finish a few runs to see your chart.</div>`;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const X = (x: number) => 10 + ((x - x0) / Math.max(1, x1 - x0)) * (w - 20);
  const Y = (y: number) => 10 + ((y - y0) / Math.max(0.001, y1 - y0)) * (h - 30);
  let pb = Infinity;
  const pbPts = points.filter((p) => (p[1] < pb ? ((pb = p[1]), true) : false));
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <polyline fill="none" stroke="rgba(243,241,236,.35)" stroke-width="1.5" points="${points.map((p) => `${X(p[0])},${Y(p[1])}`).join(' ')}"/>
    <polyline fill="none" stroke="var(--accent)" stroke-width="2.5" points="${pbPts.map((p) => `${X(p[0])},${Y(p[1])}`).join(' ')}"/>
    ${points.map((p) => `<circle cx="${X(p[0])}" cy="${Y(p[1])}" r="2.5" fill="#f3f1ec"/>`).join('')}
    <text x="10" y="${h - 4}" fill="#8e98a3" font-size="11">attempt ${x0}</text><text x="${w - 10}" y="${h - 4}" fill="#8e98a3" font-size="11" text-anchor="end">attempt ${x1}</text>
  </svg><div class="legend"><span><i style="background:#f3f1ec"></i>Finish time</span><span><i style="background:var(--accent)"></i>PB progression</span></div>`;
}

function showStats() {
  const s = loadStats();
  const D = dailyDef ?? TRACK;
  const t = trackStats(s, D.id);
  const tb = theoreticalBest(t);
  const mins = (x: number) => (x < 3600 ? `${Math.round(x / 60)} min` : `${(x / 3600).toFixed(1)} h`);
  const rate = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
  const rank = board.findIndex((r) => r.me);
  openSheet('Stats', `
    <div class="statgrid">
      <div><b>${s.attempts}</b><span>Attempts</span></div>
      <div><b>${s.completions}</b><span>Finished runs</span></div>
      <div><b>${rate(s.completions, s.attempts)}</b><span>Completion rate</span></div>
      <div><b>${mins(s.timePlayed)}</b><span>Time played</span></div>
      <div><b>${s.cleanSectors}</b><span>Clean sectors</span></div>
      <div><b>${streak(s)}</b><span>Day streak</span></div>
    </div>
    <h3>${esc(D.placeName)} (today)</h3>
    <div class="statgrid">
      <div><b>${t.best != null ? fmtTime(t.best) : '—'}</b><span>Personal best</span></div>
      <div><b>${tb != null ? fmtTime(tb) : '—'}</b><span>Theoretical best</span></div>
      <div><b>${rank >= 0 ? `#${rank + 1} of ${board.length}` : '—'}</b><span>Rank</span></div>
      <div><b>${t.attempts}</b><span>Attempts here</span></div>
      <div><b>${rate(t.completions, t.attempts)}</b><span>Completion rate</span></div>
      <div><b>${mins(t.timePlayed)}</b><span>Time here</span></div>
    </div>
    <h3>Best sector times</h3>
    <table class="lb"><tbody>${t.bestSectors.length ? t.bestSectors.map((x, i) => `<tr><td>${i === t.bestSectors.length - 1 ? 'Final sector' : `Sector ${i + 1}`}</td><td class="mono">${x.toFixed(3)}</td><td class="mono dim">${t.bestSplits ? `PB ${(t.bestSplits[i] - (i ? t.bestSplits[i - 1] : 0)).toFixed(3)}` : ''}</td></tr>`).join('') : '<tr><td class="dim">No finished runs yet</td></tr>'}</tbody></table>
    <h3>Times and PB progression</h3>
    ${chart(t.history)}
    <div id="o-stats"></div>`);
  if (online.wallet) api.profile().then((p) => { const o = sheetBody()?.querySelector('#o-stats'); if (o) o.innerHTML = online.statsHtml(p); }).catch(() => { /* offline */ });
}

let garageMode: 'garage' | 'shop' = 'garage';
function showGarage(mode: 'garage' | 'shop' = 'garage') {
  garageMode = mode;
  closeSheet();
  menu.classList.add('hidden');
  menuCam = 'garage';
  garageEl.classList.remove('hidden');
  garageEl.innerHTML = `<div class="garage-panel">${online.garageHtml(mode)}</div>`;
  if (mode === 'shop') void online.refreshShop().then(() => { if (!garageEl.classList.contains('hidden')) garageEl.innerHTML = `<div class="garage-panel">${online.garageHtml(garageMode)}</div>`; });
}
function closeGarage() {
  if (!garageEl.classList.contains('hidden')) renderer.setPaint(online.equipped);
  garageEl.classList.add('hidden');
  menuCam = 'menu';
  menu.classList.remove('hidden');
}

function showSingle() {
  const days: string[] = [];
  const now = Date.now();
  for (let k = 1; k <= 10; k++) days.push(dayKey(new Date(now - k * 86400000)));
  const today = dailyDef;
  const pbT = today ? loadPB(today.id) : null;
  openSheet('Solo', `
    <div class="eyebrow">Today</div>
    <button class="track-row" data-a="drive"><span><b>${esc(today?.placeName ?? '…')}</b><small>${today ? esc(trackMeta(today)) : ''}</small></span><span class="mono">${pbT ? fmtTime(pbT.time) : 'No time'}</span><span class="go">Race</span></button>
    <div class="eyebrow" style="margin-top:22px">Past tracks</div>
    <div class="archive">${days.map((d) => { const sp = dailySpec(d); const k = LOCATIONS[sp.location]; const pb = loadPB('daily-' + d); return `<button class="arch" data-day="${d}"><b>${new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</b><span>${k.label}</span><i class="mono">${pb ? fmtTime(pb.time) : ''}</i></button>`; }).join('')}</div>
    <div class="eyebrow" style="margin-top:22px">Practice</div>
    <div class="locgrid">${LOCATION_IDS.map((id) => `<button class="loc" data-loc="${id}">${esc(LOCATIONS[id].label)}</button>`).join('')}</div>
    <button class="track-row" data-a="testtrack" style="margin-top:14px"><span><b>${esc(TEST_TRACK.placeName)}</b><small>Test track</small></span><span class="mono">${loadPB(TEST_TRACK.id) ? fmtTime(loadPB(TEST_TRACK.id)!.time) : ''}</span><span class="go">Race</span></button>`);
}

async function playPractice(loc: LocationId) {
  closeSheet();
  showLoading(`Building a ${LOCATIONS[loc].label} track…`);
  const seed = (parseInt(fnv1a('practice-' + loc + '-' + dayKey()), 16) >>> 0);
  const pid = 'practice-' + loc + '-' + dayKey();
  const def = { ...(await cachedTrack(pid, () => buildValidTrack(seed, { location: loc }))), id: pid };
  await loadTrack(def, 'practice');
  hideLoading();
  startRace();
}

async function playArchive(day: string) {
  closeSheet();
  showLoading('Building the track from ' + day + '…');
  const def = await getDailyDef(day);
  await loadTrack(def, 'archive');
  hideLoading();
  startRace();
}

function showProfile() { void online.showProfile(); }

// ── race control ────────────────────────────────────────────────────────
async function rebuildSim() {
  const old = sim;
  sim = await Sim.create(TRACK, tuning);
  old?.free();
  if (state === 'race') restart(); else idleCar();
}

function flushPlaytime() { recordPlaytime(TRACK.id, playAccum); playAccum = 0; }

function restart() {
  flushPlaytime();
  sim.reset();
  recorded = [];
  finishFrames = 0;
  if (trackKind !== 'mp') refreshGhosts();
  autopilot?.reset();
  prev = cur = sim.carPose();
  acc = 0;
  finishShown = false;
  renderer.snapCamera(cur.p, cur.q);
  renderer.resetEffects();
  renderer.setNextGate(1);
  hud.clearSplits();
  hud.hideCountdown();
  hud.setTags(false, TRACK.mutator && TRACK.mutator !== 'none' ? MUTATOR_LABELS[TRACK.mutator] : null);
  finishEl.classList.add('hidden');
}

function idleCar() {
  sim.reset();
  for (let i = 0; i < 200; i++) sim.step({ steer: 0, throttle: 0, brake: 0, drift: 0 });
  cur = prev = sim.carPose();
}

function startRace() {
  frozen = false;
  renderer.studio(null);
  document.body.classList.remove('photo');
  closeSheet();
  closeGarage();
  state = 'race';
  paused = false;
  menu.classList.add('hidden');
  hud.show(true);
  tuneBtn?.classList.remove('hidden');
  applyTouch();
  audio.setMode('race');
  restart();
}

function toMenu() {
  flushPlaytime();
  state = 'menu';
  paused = false;
  autopilot = null;
  renderer.hideGhosts();
  pauseEl.classList.add('hidden');
  finishEl.classList.add('hidden');
  hud.show(false);
  tuneBtn?.classList.add('hidden');
  tunePanel.toggle(false);
  menu.classList.remove('hidden');
  audio.setMode('menu');
  applyTouch();
  idleCar();
  renderer.resetEffects();
  updateMenuText();
}

function setPaused(p: boolean) {
  if (state !== 'race') return;
  paused = p;
  audio.setMode(p ? 'paused' : 'race');
  pauseEl.classList.toggle('hidden', !p);
}

function edge(a: 'restart' | 'checkpoint' | 'pause') {
  if (!settingsEl.classList.contains('hidden')) return;
  if (state !== 'race') return;
  if (a === 'pause') { setPaused(!paused); return; }
  if (paused) return;
  if (a === 'restart' && trackKind !== 'mp') restart();
  if (a === 'checkpoint') sim.checkpointRestart();
}
input.onEdge = edge;

function targetSplit(i: number): number {
  const g = sim.track.gates;
  return (TRACK.authorTime * (g[i].s - g[0].s)) / (g[g.length - 1].s - g[0].s);
}

function handleEvents() {
  for (const e of sim.events) {
    switch (e.type) {
      case 'countdown': if (e.n > 0) { hud.countdown(String(e.n)); audio.countdown(false); } break;
      case 'go':
        hud.countdown('GO', true); audio.countdown(true); recordAttempt(TRACK.id);
        if (trackKind === 'daily' && dailyOnline && online.wallet) void api.recordAttempt(TRACK.id).catch(() => { /* offline */ });
        break;
      case 'checkpoint':
      case 'finish': {
        const idx = e.type === 'finish' ? sim.track.gates.length - 1 : e.index;
        const pb = loadPB(TRACK.id);
        const pbSplit = pb?.splits[idx - 1];
        const lead = trackKind === 'daily' ? board[0]?.splits?.[idx - 1] : undefined;
        const cmp = pbSplit != null ? e.time - pbSplit : lead != null ? e.time - lead : e.time - targetSplit(idx);
        hud.showSplit(pbSplit != null ? e.time - pbSplit : null, lead != null ? e.time - lead : e.time - targetSplit(idx), lead != null ? '#1' : 'TGT', e.clean);
        if (e.type === 'finish') audio.finish(!sim.practice && (!pb || e.time < pb.time)); else audio.checkpoint(cmp);
        renderer.setNextGate(sim.nextGate);
        if (e.type === 'finish') { finishFrames = recorded.length; if (trackKind === 'mp') mp.localFinished(e.time); else setTimeout(showFinish, 900); }
        break;
      }
      case 'land': if (e.impact > 4) { renderer.addShake(Math.min(0.8, e.impact / 25)); audio.impact(e.impact); } break;
      case 'wall': if (e.impact > 6) { renderer.addShake(Math.min(0.6, e.impact / 40)); audio.impact(e.impact * 0.6); } break;
      case 'boost': renderer.boost(); audio.boost(); boostT = 1.2; break;
      case 'respawn':
        prev = cur = sim.carPose();
        renderer.snapCamera(cur.p, cur.q);
        hud.setTags(sim.practice, TRACK.mutator && TRACK.mutator !== 'none' ? MUTATOR_LABELS[TRACK.mutator] : null);
        if (e.fell) hud.countdown(`+${sim.h.fallPenalty.toFixed(0)}s`);
        audio.respawn();
        break;
    }
  }
}

async function showFinish() {
  if (state !== 'race' || sim.phase !== 'finished' || finishShown) return;
  finishShown = true;
  flushPlaytime();
  const pb = loadPB(TRACK.id);
  const t = sim.finishTime;
  const valid = !sim.practice;
  const isPB = valid && (!pb || t < pb.time);
  recordFinish(TRACK.id, t, sim.splits, sim.cleanSectors, valid);
  const lead = trackKind === 'daily' ? board[0] : undefined;
  const rows = sim.splits.map((s, i) => {
    const d = pb?.splits[i] != null ? s - pb.splits[i] : null;
    const name = i === sim.splits.length - 1 ? 'Finish' : `CP ${i + 1}`;
    return `<tr><td>${name}${sim.cleanSectors[i] ? ' <span class="clean" style="font-size:9px">CLEAN</span>' : ''}</td><td>${fmtTime(s)}</td><td class="${d == null ? '' : d <= 0 ? 'good' : 'bad'}">${d == null ? '—' : fmtDelta(d)}</td></tr>`;
  }).join('');
  const panel = finishEl.querySelector('#finish-panel') as HTMLElement;
  panel.innerHTML = `
    <h2>${valid ? 'Finished' : 'Practice run'}</h2>
    <div class="big-time">${fmtTime(t)}${isPB ? '<span class="pb-flag">NEW PB</span>' : ''}</div>
    <div class="finish-meta">
      <div><b id="f-rank">${valid ? '…' : '—'}</b><span>Rank</span></div>
      <div><b>${pb ? fmtDelta(t - pb.time) : '—'}</b><span>vs PB</span></div>
      <div><b>${lead ? fmtDelta(t - lead.time) : fmtDelta(t - TRACK.authorTime)}</b><span>${lead ? 'vs #1' : 'vs target'}</span></div>
    </div>
    ${trackKind !== 'daily' ? `<div class="note">${trackKind === 'archive' ? 'Past track: not on the leaderboard.' : 'Practice: not on the leaderboard.'}</div>` : !dailyOnline ? '<div class="note">Offline: saved on this device.</div>' : ''}
    <div class="note">${valid ? (sim.penalty ? `Includes +${sim.penalty.toFixed(0)} s penalty.` : '') : 'Used R (checkpoint restart), so this run doesn’t count.'}</div>
    <table class="split-table"><tr><td></td><td>Time</td><td>vs PB</td></tr>${rows}</table>
    <div class="btn-row">
      <button class="btn primary" data-a="retry">Retry (F)</button>
      ${valid && trackKind === 'daily' ? '<button class="btn" data-a="share-result">Share result</button>' : ''}
      <button class="btn" data-a="ghosts">Ghosts</button>
      <button class="btn" data-a="watch-last">Watch replay</button>
      <button class="btn" data-a="share-last">Share replay</button>
      <button class="btn" data-a="leaderboard">Leaderboard</button>
      <button class="btn" data-a="menu">Menu</button>
    </div>
    <div class="note" id="share-note" style="margin-top:10px"></div>`;
  lastFinishReplay = { v: 1, trackId: TRACK.id, physics: sim.version, time: valid ? t : null, frames: recorded.slice(0, finishFrames || recorded.length) };
  if (isPB) {
    savePB(TRACK.id, { time: t, splits: [...sim.splits], version: sim.version });
    try { localStorage.setItem('kerble.replay.' + TRACK.id, serializeReplay(lastFinishReplay)); } catch { /* full */ }
  }
  finishEl.classList.remove('hidden');
  if (valid && trackKind === 'daily' && (dailyOnline || !ONLINE_ENABLED)) {
    const lb = await getLeaderboard();
    const fr = panel.querySelector('#f-rank');
    try {
      const res = await lb.submit(TRACK.id, t, [...sim.splits], sim.version, serializeReplay(lastFinishReplay), { frames: lastFinishReplay.frames.length, clean: sim.cleanSectors.filter(Boolean).length });
      if (res) { online.announce(res); if (fr) fr.textContent = res.rank ? `#${res.rank + (botsFor === TRACK.id ? bots.filter((b) => b.time < t).length : 0)}` : '—'; }
    } catch (e) { toast((e as Error).message, 'bad'); }
    await refreshBoard();
    if (fr && fr.textContent === '…') { const mine = board.find((r) => r.me); fr.textContent = mine ? `#${mine.at} / ${board.length}` : '—'; }
  } else { const fr = panel.querySelector('#f-rank'); if (fr) fr.textContent = '—'; }
}

// ── settings screen ─────────────────────────────────────────────────────
let listening: { action: Action; kind: 'key' | 'pad'; slot: number } | null = null;
function renderSettings() {
  const p = settingsEl.querySelector('#settings-panel') as HTMLElement;
  const opt = (v: string, c: string, label: string) => `<option value="${v}" ${v === c ? 'selected' : ''}>${label}</option>`;
  const range = (k: keyof Settings, min: number, max: number, step: number) => `<input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${settings[k]}">`;
  const check = (k: keyof Settings) => `<input type="checkbox" data-k="${k}" ${settings[k] ? 'checked' : ''}>`;
  const isL = (a: Action, kind: string, slot: number) => listening?.action === a && listening.kind === kind && listening.slot === slot;
  const binds = (Object.keys(ACTION_LABELS) as Action[]).map((a) => `
    <div class="row"><span>${ACTION_LABELS[a]}</span><span style="display:flex;gap:6px">
      ${[0, 1].map((slot) => `<button class="bind ${isL(a, 'key', slot) ? 'listening' : ''}" data-bind="key" data-act="${a}" data-slot="${slot}">${isL(a, 'key', slot) ? 'press…' : settings.keys[a][slot] ? keyLabel(settings.keys[a][slot]) : '—'}</button>`).join('')}
      <button class="bind ${isL(a, 'pad', 0) ? 'listening' : ''}" data-bind="pad" data-act="${a}" data-slot="0">${isL(a, 'pad', 0) ? 'press…' : 'Pad ' + (settings.pad[a].map(padLabel).join('/') || '—')}</button>
    </span></div>`).join('');
  p.innerHTML = `
    <div class="sheet-head"><h2>Settings</h2><button class="icon-btn" data-a="close" aria-label="Close">${ICON.close}</button></div>
    <div class="section">Graphics</div>
    <label class="row">Quality <select data-k="quality">${opt('low', settings.quality, 'Low')}${opt('medium', settings.quality, 'Medium')}${opt('high', settings.quality, 'High')}</select></label>
    <label class="row">Camera distance ${range('cameraDistance', 0.7, 1.6, 0.05)}</label>
    <label class="row">Field of view ${range('fov', 55, 90, 1)}</label>
    <label class="row">Reduced motion (no shake or speed lines) ${check('reducedMotion')}</label>
    <div class="section">HUD</div>
    <label class="row">Speed units <select data-k="units">${opt('kmh', settings.units, 'km/h')}${opt('mph', settings.units, 'mph')}</select></label>
    <label class="row">Colourblind-friendly splits ${check('colourblind')}</label>
    <label class="row">Show ghosts ${check('ghosts')}</label>
    <label class="row">Ghost name tags ${check('nameTags')}</label>
    <div class="section">Steering</div>
    <label class="row">Mouse steering (LMB gas, RMB brake) ${check('mouseSteer')}</label>
    <label class="row">Touch controls <select data-k="touchMode">${opt('auto', settings.touchMode, 'Auto')}${opt('on', settings.touchMode, 'On')}${opt('off', settings.touchMode, 'Off')}</select></label>
    <label class="row">Tilt to steer (phone) ${check('tiltSteer')}</label>
    <div class="section">Audio</div>
    <label class="row">Master ${range('volMaster', 0, 1, 0.05)}</label>
    <label class="row">Music ${range('volMusic', 0, 1, 0.05)}</label>
    <label class="row">Effects ${range('volSfx', 0, 1, 0.05)}</label>
    <label class="row">Engine ${range('volEngine', 0, 1, 0.05)}</label>
    <div class="section">Controls. Click a box, then press a key or button</div>
    ${binds}
    <div class="btn-row" style="margin-top:18px">
      <button class="btn" data-a="close">Done</button>
      <button class="btn small" data-a="defaults">Reset controls</button>
    </div>`;
}

settingsEl.addEventListener('input', async (e) => {
  const t = e.target as HTMLInputElement;
  const k = t.dataset.k as keyof Settings | undefined;
  if (!k) return;
  const v = t.type === 'checkbox' ? t.checked : t.type === 'range' ? Number(t.value) : t.value;
  (settings as unknown as Record<string, unknown>)[k] = v;
  if (k === 'tiltSteer' && v) settings.tiltSteer = await input.requestTilt();
  saveSettings(settings);
  if (k.startsWith('vol')) audio.setVolumes(settings);
  if (k === 'quality') renderer.applyQuality();
  if (k === 'colourblind') document.body.classList.toggle('cb', settings.colourblind);
  if (k === 'touchMode') applyTouch();
});
settingsEl.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest('[data-a],[data-bind]') as HTMLElement | null;
  if (!t) return;
  if (t.dataset.a === 'close') { listening = null; settingsEl.classList.add('hidden'); if (state === 'menu') updateMenuText(); return; }
  if (t.dataset.a === 'defaults') { settings.keys = structuredClone(DEFAULT_SETTINGS.keys); settings.pad = structuredClone(DEFAULT_SETTINGS.pad); saveSettings(settings); renderSettings(); return; }
  if (t.dataset.bind) {
    listening = { action: t.dataset.act as Action, kind: t.dataset.bind as 'key' | 'pad', slot: Number(t.dataset.slot) };
    renderSettings();
  }
});
input.onAnyKey = (code) => {
  if (!listening || listening.kind !== 'key') return false;
  const l = listening;
  const list = [...settings.keys[l.action]];
  if (code === 'Backspace' || code === 'Delete') list.splice(l.slot, 1);
  else if (code !== 'Escape' || l.action === 'pause') list[l.slot] = code;
  settings.keys[l.action] = list.filter(Boolean);
  listening = null;
  saveSettings(settings);
  renderSettings();
  return true;
};
input.onAnyPad = (btn) => {
  if (!listening || listening.kind !== 'pad') return false;
  settings.pad[listening.action] = [btn];
  listening = null;
  saveSettings(settings);
  renderSettings();
  return true;
};
function openSettings() { renderSettings(); settingsEl.classList.remove('hidden'); }

// ── button wiring ───────────────────────────────────────────────────────
app.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  if (settingsEl.contains(target) || tunePanel.el.contains(target)) return;
  if (paintEditor.el.contains(target) || adminPanel.el.contains(target)) return;
  if (target.closest('[data-m]')) { void mp.handleClick(target); return; }
  if (target.closest('[data-o]') || target.closest('.garage-panel [data-paint]')) {
    void online.handleClick(target, (m) => { if (m) garageMode = m; garageEl.innerHTML = `<div class="garage-panel">${online.garageHtml(garageMode)}</div>`; });
    return;
  }
  // Not every button has data-a (track picks, ghost and watch buttons use their own data-*), so don't bail out here.
  const a = target.closest('[data-a]')?.getAttribute('data-a') ?? '';
  if (a === 'drive') { if (dailyDef && TRACK.id !== dailyDef.id) loadTrack(dailyDef, 'daily').then(startRace); else startRace(); }
  const loc = (target.closest('[data-loc]') as HTMLElement | null)?.dataset.loc as LocationId | undefined;
  if (loc) playPractice(loc);
  const day = (target.closest('[data-day]') as HTMLElement | null)?.dataset.day;
  if (day) playArchive(day);
  if (a === 'testtrack') loadTrack(TEST_TRACK, 'practice').then(startRace);
  if (a === 'settings') openSettings();
  if (a === 'resume') setPaused(false);
  if (a === 'restart') { setPaused(false); restart(); }
  if (a === 'menu') toMenu();
  if (a === 'retry') restart();
  if (a === 'close-sheet') closeSheet();
  if (a === 'install') installApp();
  if (a === 'watch-last' && lastFinishReplay) openViewer(lastFinishReplay, 'Your run');
  if (a === 'share-last' && lastFinishReplay) shareReplay(lastFinishReplay);
  if (a === 'share-result') void shareResult();
  const gpBtn = target.closest('[data-gp]') as HTMLElement | null;
  if (gpBtn) {
    const key = gpBtn.dataset.gp!;
    const row = gpBtn.dataset.row ? pickerRows.find((r) => r.id === gpBtn.dataset.row) : undefined;
    gpBtn.classList.add('busy');
    void setGhost(TRACK.id, key, !ghostSelection().includes(key), row).then(() => renderGhostPicker());
  }
  if (target.closest('[data-gp-clear]')) { saveGhostSel(TRACK.id, []); refreshGhosts(); renderGhostPicker(); }
  if (a === 'ghosts') void openGhostPicker();
  const gBtn = target.closest('[data-ghost]') as HTMLElement | null;
  if (gBtn) toggleGhost(gBtn.dataset.ghost!, gBtn);
  const wBtn = target.closest('[data-watch]') as HTMLElement | null;
  if (wBtn) { const row = board.find((r) => r.id === wBtn.dataset.watch); if (row) void getLeaderboard().then((lb) => lb.replay(row)).then((raw) => { if (raw) openViewer(parseReplay(raw), row.name); }); }
  if (a === 'lb-today') showLeaderboard('today');
  if (a === 'lb-season') showLeaderboard('season');
  if (a === 'viewer-close') closeViewer();
  if (a === 'close-garage') closeGarage();
  if (a === 'leaderboard') { if (state === 'race') toMenu(); showLeaderboard(); }
  if (a === 'stats') showStats();
  if (a === 'garage') showGarage();
  if (a === 'single') showSingle();
  if (a === 'profile') showProfile();
  if (a === 'multiplayer') { if (online.pub?.features?.multiplayer === false) toast('Multiplayer is switched off right now', 'info'); else if (!ONLINE_ENABLED || !online.online) toast('Multiplayer needs a connection', 'info'); else mp.showMenu(); }
  if (a === 'shop') showGarage('shop');
  if (a === 'videos') void online.showVideos();
});
sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
window.addEventListener('keydown', (e) => {
  if (isTypingTarget(e.target)) {
    // Enter in a text box presses the button next to it (save name, send chat, join lobby…)
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
      const btn = (e.target as HTMLElement).closest('.form-row')?.querySelector('button') as HTMLButtonElement | null;
      if (btn) { e.preventDefault(); btn.click(); }
    }
    if (e.code === 'Escape') (e.target as HTMLElement).blur();
    return;
  }
  if (state === 'menu' && e.code === 'Escape') { closeSheet(); closeGarage(); }
  if (state === 'menu' && e.code === 'Enter' && settingsEl.classList.contains('hidden') && sheet.classList.contains('hidden') && adminPanel.el.classList.contains('hidden') && paintEditor.el.classList.contains('hidden') && garageEl.classList.contains('hidden')) startRace();
  if (state === 'race' && !finishEl.classList.contains('hidden') && e.code === 'Enter' && trackKind !== 'mp') restart();
});

// ── installable app (PWA) ───────────────────────────────────────────────
let installEvt: (Event & { prompt(): Promise<void> }) | null = null;
if (!__SINGLE__ && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => { /* not fatal */ }); });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e as typeof installEvt;
    menu.querySelector('#install-btn')?.classList.remove('hidden');
  });
  window.addEventListener('appinstalled', () => menu.querySelector('#install-btn')?.classList.add('hidden'));
}
async function installApp() {
  if (!installEvt) return;
  await installEvt.prompt();
  installEvt = null;
  menu.querySelector('#install-btn')?.classList.add('hidden');
}

// ── ghosts ──────────────────────────────────────────────────────────────
const GHOST_COLOURS = [0x9fd3ff, 0xffd166, 0xff8fab, 0xb8f2a6];
async function trajectoryFor(key: string, replay: Replay): Promise<Trajectory | null> {
  if (replay.trackId !== TRACK.id) return null;
  const k = key + '|' + TRACK.id + '|' + replay.frames.length;
  if (trajCache.has(k)) return trajCache.get(k)!;
  const t = await simulateTrajectory(TRACK, replay.physics === verifyVersion() ? DEFAULT_HANDLING : tuning, replay.frames);
  trajCache.set(k, t);
  return t;
}
// Which ghosts you race is your pick, saved per track. Until you pick, it's your PB + the 3 fastest bots.
const MAX_GHOSTS = 6;
const GHOST_SEL_KEY = 'kerbdle.ghostSel';
const ghostFetching = new Set<string>();
function ghostSelMap(): Record<string, string[]> {
  try { const m = JSON.parse(localStorage.getItem(GHOST_SEL_KEY) ?? '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; }
}
function saveGhostSel(trackId: string, keys: string[]) {
  const m = ghostSelMap();
  delete m[trackId];
  m[trackId] = [...new Set(keys)].slice(0, MAX_GHOSTS + 1); // +1: 'pb' is kept even before you have one
  const ids = Object.keys(m);
  for (const id of ids.slice(0, Math.max(0, ids.length - 12))) delete m[id]; // keep the last 12 tracks
  try { localStorage.setItem(GHOST_SEL_KEY, JSON.stringify(m)); } catch { /* storage full */ }
}
function botsOn(trackId: string) { return botsFor === trackId && dailyDef?.id === trackId ? bots : []; }
function ghostSelection(trackId = TRACK.id): string[] {
  const saved = ghostSelMap()[trackId];
  if (Array.isArray(saved)) return saved;
  return ['pb', ...[...botsOn(trackId)].sort((a, b) => a.time - b.time).slice(0, 3).map((b) => 'bot:' + b.name)];
}
function pbReplay(trackId = TRACK.id): Replay | null {
  try {
    const raw = localStorage.getItem('kerble.replay.' + trackId);
    if (!raw) return null;
    const r = parseReplay(raw);
    return r.physics === sim.version ? r : null;
  } catch { return null; }
}
function paintColour(id: string): number {
  const pc = paintCatalog.get(id)?.body ?? PAINTS.find((p) => p.id === id)?.body ?? 0x9fd3ff;
  return typeof pc === 'number' ? pc : parseInt(String(pc).replace('#', ''), 16);
}
const ghostKeyFor = (r: LbRow) => (r.id.startsWith('bot') && r.replay ? 'bot:' + r.name : 'lb:' + r.id);
function refreshGhosts() {
  if (trackKind === 'mp') return;
  const token = ++ghostBuildToken;
  ghosts = [];
  renderer.setGhosts([]);
  const wanted: { key: string; name: string; replay: Replay; color?: number }[] = [];
  for (const key of ghostSelection()) {
    if (key === 'pb') {
      const r = pbReplay();
      if (r) wanted.push({ key, name: 'Your PB', replay: r });
    } else if (key.startsWith('bot:')) {
      const b = botsOn(TRACK.id).find((x) => 'bot:' + x.name === key);
      if (b) wanted.push({ key, name: b.name, replay: { v: 1, trackId: TRACK.id, physics: b.physics, time: b.time, frames: b.frames }, color: paintColour(b.paint) });
    } else if (key.startsWith('lb:')) {
      const c = ghostPicks.get(key);
      if (c && c.replay.trackId === TRACK.id) wanted.push({ key, name: c.name, replay: c.replay });
      else void fetchGhost(key);
    }
  }
  const count = menu.querySelector('#g-count') as HTMLElement | null;
  if (count) count.textContent = settings.ghosts ? String(wanted.length) : 'off';
  if (!settings.ghosts) return;
  (async () => {
    const built: Ghost[] = [];
    for (const [i, w] of wanted.slice(0, MAX_GHOSTS).entries()) {
      const traj = await trajectoryFor(w.key, w.replay);
      if (token !== ghostBuildToken) return;
      if (traj) built.push({ key: w.key, name: w.name, color: w.color ?? GHOST_COLOURS[i % 4], traj });
    }
    ghosts = built;
    renderer.setGhosts(built.map((g) => ({ name: g.name, color: g.color })));
  })();
}
/** Download a leaderboard ghost that's picked but not cached yet (e.g. after a reload). */
async function fetchGhost(key: string) {
  if (ghostFetching.has(key) || ghostPicks.has(key)) return;
  const row = board.find((r) => ghostKeyFor(r) === key);
  if (!row) return;
  ghostFetching.add(key);
  try { if (await cacheGhost(row) && state !== 'race') refreshGhosts(); } finally { ghostFetching.delete(key); }
}
async function cacheGhost(row: LbRow): Promise<boolean> {
  const key = ghostKeyFor(row);
  if (ghostPicks.has(key)) return true;
  let raw: string | null = null;
  try { raw = await (await getLeaderboard()).replay(row); } catch { raw = null; }
  if (!raw) return false;
  const replay = parseReplay(raw);
  ghostPicks.set(key, { name: row.name, replay });
  // everyone who downloads a pending run re-simulates it anyway: report what we got
  if (row.status === 'pending' && row.runId != null && replay.physics === verifyVersion()) {
    void trajectoryFor(key, replay).then((t) => {
      const ms = t?.finishTime != null ? Math.round(t.finishTime * 1000) : null;
      if (ms == null || Math.abs(ms - Math.round(row.time * 1000)) > 2) void api.reportResim(row.runId!, ms).catch(() => { /* ignore */ });
    });
  }
  return true;
}
/** Turn one ghost on/off for a track. Returns whether it's now on. */
/** Picks that can actually race right now ('pb' stays saved but only counts once you have a PB). */
const livePicks = (trackId: string, sel = ghostSelection(trackId)) => sel.filter((k) => k !== 'pb' || !!pbReplay(trackId));
async function setGhost(trackId: string, key: string, on: boolean, row?: LbRow): Promise<boolean> {
  const sel = ghostSelection(trackId).filter((k) => k !== key);
  if (on) {
    if (livePicks(trackId, sel).length >= MAX_GHOSTS) { toast(`Up to ${MAX_GHOSTS} ghosts. Turn one off first.`); return false; }
    if (key.startsWith('lb:') && !(row && await cacheGhost(row))) { toast('Couldn’t download that ghost.', 'bad'); return false; }
    sel.push(key);
    if (!settings.ghosts) { settings.ghosts = true; saveSettings(settings); }
  }
  saveGhostSel(trackId, sel);
  if (trackId === TRACK.id) refreshGhosts();
  return on;
}
async function toggleGhost(id: string, btn: HTMLElement) {
  const D = dailyDef ?? TRACK;
  const row = board.find((r) => r.id === id);
  if (!row) return;
  const key = ghostKeyFor(row);
  const on = await setGhost(D.id, key, !ghostSelection(D.id).includes(key), row);
  btn.classList.toggle('on', on);
}
let pickerRows: LbRow[] = [];
async function openGhostPicker() {
  const T = TRACK;
  const daily = dailyDef?.id === T.id;
  openSheet('Ghosts', `<div class="gp-head"><span id="gp-count"></span><button class="link" data-gp-clear>Clear all</button></div><div id="gp-body" class="note">Loading…</div>`);
  pickerRows = [];
  if (daily) {
    await ensureBots().catch(() => { /* bots are optional */ });
    try { pickerRows = withBots(await (await getLeaderboard()).top(T.id, 100), T.id); } catch { pickerRows = withBots([], T.id); }
    board = pickerRows;
  }
  if (TRACK.id !== T.id || sheet.classList.contains('hidden')) return;
  renderGhostPicker();
}
function renderGhostPicker() {
  const body = sheet.querySelector('#gp-body') as HTMLElement | null;
  if (!body) return;
  const sel = ghostSelection();
  const pb = pbReplay();
  const row = (key: string, name: string, time: number | null, colour: number, extra = '', rank = '') =>
    `<button class="gp-row ${sel.includes(key) ? 'on' : ''}" data-gp="${esc(key)}"${extra}><span class="gp-rk">${rank}</span><span class="gp-dot" style="background:#${colour.toString(16).padStart(6, '0')}"></span><span class="gp-name">${esc(name)}</span><span class="gp-time mono">${time != null ? fmtTime(time) : ''}</span><span class="gp-tick" aria-hidden="true"></span></button>`;
  const others = pickerRows.filter((r) => !r.me && r.hasReplay).slice(0, 30);
  body.className = 'gp-list';
  body.innerHTML = `
    <div class="gp-sec">You</div>
    ${pb ? row('pb', 'Your PB', pb.time ?? null, GHOST_COLOURS[0]) : '<div class="note">Finish a run here to get your PB ghost.</div>'}
    ${dailyDef?.id === TRACK.id ? `<div class="gp-sec">Today’s drivers</div>${others.length ? others.map((r, i) => row(ghostKeyFor(r), r.name, r.time, ghostKeyFor(r).startsWith('bot:') ? paintColour(botsOn(TRACK.id).find((b) => b.name === r.name)?.paint ?? '') : GHOST_COLOURS[(i % 3) + 1], ` data-row="${esc(r.id)}"`, String(r.at || i + 1))).join('') : '<div class="note">No other runs yet.</div>'}`
      : '<div class="note">On the daily track you can also race other players and the bots.</div>'}
    <p class="note">Your picks race with you every run on this track.${settings.ghosts ? '' : ' Ghosts are off in Settings; picking one turns them back on.'}</p>`;
  const c = sheet.querySelector('#gp-count') as HTMLElement | null;
  if (c) c.textContent = `${livePicks(TRACK.id, sel).length} / ${MAX_GHOSTS} picked`;
}
function trajPose(t: Trajectory, tick: number, alpha: number): { p: V3; q: Q4 } | null {
  if (tick > t.ticks) tick = t.ticks;
  const i0 = Math.max(0, tick - 1), i1 = tick;
  const a = t.data.subarray(i0 * STRIDE, i0 * STRIDE + STRIDE), b = t.data.subarray(i1 * STRIDE, i1 * STRIDE + STRIDE);
  const L = (k: number) => a[k] + (b[k] - a[k]) * alpha;
  let qw = b[6], qx = b[3], qy = b[4], qz = b[5];
  if (a[3] * b[3] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6] >= 0) { qx = L(3); qy = L(4); qz = L(5); qw = L(6); }
  const n = Math.hypot(qx, qy, qz, qw) || 1;
  return { p: { x: L(0), y: L(1), z: L(2) }, q: { x: qx / n, y: qy / n, z: qz / n, w: qw / n } };
}

// ── replay viewer ───────────────────────────────────────────────────────
const viewerEl = el(`<div class="viewer hidden">
  <div class="v-top"><span class="v-title" id="v-title"></span><span class="v-time mono" id="v-time">0.000</span><button class="icon-btn" data-a="viewer-close" aria-label="Close">${ICON.close}</button></div>
  <div class="v-bar">
    <button class="btn small" id="v-play">Pause</button>
    <input type="range" id="v-scrub" min="0" max="1000" value="0">
    <select id="v-speed"><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select>
    <div class="v-cams"><button class="mini on" data-cam="chase">Chase</button><button class="mini" data-cam="orbit">Orbit</button><button class="mini" data-cam="trackside">Track-side</button><button class="mini" data-cam="overhead">Overhead</button></div>
  </div>
</div>`);
let viewer: { traj: Trajectory; t: number; playing: boolean; speed: number; rot: number } | null = null;
async function resolveTrack(id: string): Promise<TrackDef | null> {
  if (id === TRACK.id) return TRACK;
  if (id === TEST_TRACK.id) return TEST_TRACK;
  let m = /^daily-(\d{4}-\d{2}-\d{2})$/.exec(id);
  if (m) return getDailyDef(m[1]);
  m = /^practice-([a-z]+)-(\d{4}-\d{2}-\d{2})$/.exec(id);
  if (m) { const [, loc, day] = m; return { ...(await cachedTrack(id, () => buildValidTrack(parseInt(fnv1a('practice-' + loc + '-' + day), 16) >>> 0, { location: loc as LocationId }))), id }; }
  return null;
}
async function openViewer(r: Replay, who: string) {
  closeSheet();
  finishEl.classList.add('hidden');
  showLoading('Preparing replay…');
  const def = await resolveTrack(r.trackId);
  if (!def) { hideLoading(); alertNote('That replay is for a track this version can’t rebuild yet.'); return; }
  if (def.id !== TRACK.id) await loadTrack(def, def.id.startsWith('daily-') && def.id === dailyDef?.id ? 'daily' : 'archive');
  const traj = await simulateTrajectory(TRACK, tuning, r.frames);
  hideLoading();
  state = 'replay' as State;
  audio.setMode('replay');
  tuneBtn?.classList.add('hidden');
  menu.classList.add('hidden');
  hud.show(false);
  touchEl?.classList.add('hidden');
  viewer = { traj, t: 0, playing: true, speed: 1, rot: 0 };
  (viewerEl.querySelector('#v-title') as HTMLElement).textContent = `${who} · ${TRACK.placeName}${r.physics !== sim.version ? ' · (different handling version)' : ''}`;
  viewerEl.classList.remove('hidden');
  renderer.camMode = 'chase';
  viewerEl.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.cam === 'chase'));
  const p0 = trajPose(traj, 0, 1)!;
  renderer.snapCamera(p0.p, p0.q);
}
function closeViewer() {
  viewer = null;
  viewerEl.classList.add('hidden');
  renderer.camMode = 'chase';
  if (location.hash.startsWith('#r=')) history.replaceState(null, '', location.pathname + location.search);
  toMenu();
}
viewerEl.querySelector('#v-play')!.addEventListener('click', (e) => { if (!viewer) return; viewer.playing = !viewer.playing; (e.target as HTMLElement).textContent = viewer.playing ? 'Pause' : 'Play'; });
viewerEl.querySelector('#v-scrub')!.addEventListener('input', (e) => { if (!viewer) return; viewer.t = (Number((e.target as HTMLInputElement).value) / 1000) * viewer.traj.ticks; });
viewerEl.querySelector('#v-speed')!.addEventListener('change', (e) => { if (viewer) viewer.speed = Number((e.target as HTMLSelectElement).value); });
viewerEl.addEventListener('click', (e) => { const c = (e.target as HTMLElement).dataset.cam; if (!c) return; renderer.camMode = c as typeof renderer.camMode; viewerEl.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('on', b === e.target)); });

function alertNote(text: string) {
  openSheet('Replay', `<p class="note">${esc(text)}</p>`);
}
/** Wordle-style result to paste into chats: day number, time, rank and one square per sector vs today's #1. */
function resultText(): string {
  const day = TRACK.id.replace(/^daily-/, '').slice(0, 10);
  const no = dayNumber(day) - dayNumber('2026-12-09'); // 10 Dec 2026 = Kerbdle #1
  const rankTxt = (finishEl.querySelector('#f-rank')?.textContent ?? '').replace(/\s*\/.*$/, '').trim();
  const lead = board.find((r) => !r.me && r.splits.length === sim.splits.length);
  const sq = sim.splits.map((s, i) => {
    if (!lead || lead.time >= sim.finishTime) return sim.cleanSectors[i] ? '🟩' : '🟨';
    const mine = s - (sim.splits[i - 1] ?? 0), theirs = lead.splits[i] - (lead.splits[i - 1] ?? 0);
    const d = mine - theirs;
    return d <= 0.15 ? '🟩' : d <= 0.6 ? '🟨' : '🟥';
  }).join('');
  return [
    `Kerbdle #${no} · ${TRACK.placeName}`,
    `⏱ ${fmtTime(sim.finishTime)}${rankTxt.startsWith('#') ? ` · ${rankTxt} of ${board.length}` : ''}`,
    sq,
    'kerbdle.netlify.app',
  ].join('\n');
}
async function shareResult() {
  const text = resultText();
  const note = finishEl.querySelector('#share-note') as HTMLElement | null;
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { await navigator.share({ text }); return; }
    await navigator.clipboard.writeText(text);
    if (note) note.textContent = 'Result copied. Paste it anywhere.';
  } catch (e) {
    if ((e as Error).name === 'AbortError') return;
    if (note) note.innerHTML = `Copy this: <textarea class="share-input" rows="4" readonly>${esc(text)}</textarea>`;
  }
}
async function shareReplay(r: Replay) {
  const url = `${location.origin}${location.pathname}#r=${replayToLink(r)}`;
  const note = finishEl.querySelector('#share-note') as HTMLElement | null;
  try { await navigator.clipboard.writeText(url); if (note) note.textContent = 'Replay link copied. Anyone who opens it watches your run.'; }
  catch { if (note) note.innerHTML = `Copy this link: <input class="share-input" value="${esc(url)}" readonly>`; }
}

// ── main loop ───────────────────────────────────────────────────────────
let last = performance.now();
let lastInput = { steer: 0, throttle: 0, brake: 0, drift: 0 };
function frame(now: number) {
  if (frozen) { requestAnimationFrame(frame); return; }
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  input.sampleFrame();
  if (state === 'race') {
    if (!paused) {
      acc += dt;
      let steps = 0;
      while (acc >= DT && steps < 30) {
        prev = cur;
        lastInput = autopilot ? autopilot.input() : input.tickInput();
        recorded.push(lastInput);
        sim.step(lastInput);
        cur = sim.carPose();
        handleEvents();
        acc -= DT;
        steps++;
      }
      if (sim.phase === 'racing') playAccum += dt;
    }
    const f = rotate(cur.q, { x: 0, y: 0, z: 1 });
    const heading = Math.atan2(f.x, f.z);
    const v = sim.speed();
    const lv = sim.velocity();
    renderer.setObstacles(sim.obstaclePoses());
    const al = paused ? 1 : acc / DT;
    if (trackKind === 'mp') mp.tick(now, { p: cur.p, q: cur.q, progress: sim.trackIdx / Math.max(1, sim.track.samples.length - 1), raceTime: sim.raceTime });
    else ghosts.forEach((g, i) => {
      const gp = trajPose(g.traj, sim.tick, al);
      // Hide a name tag while that ghost is right next to you (start line, overtakes) so it never fills the screen.
      const close = !!gp && Math.hypot(gp.p.x - cur.p.x, gp.p.y - cur.p.y, gp.p.z - cur.p.z) < 9;
      renderer.poseGhost(i, gp?.p ?? null, gp?.q ?? null, settings.nameTags && !close);
    });
    renderer.render(prev, cur, paused ? 1 : acc / DT, sim.wheels(), v, sim.drifting, dt, lv, lastInput.brake > 0 && sim.forwardSpeed() > 0.5);
    hud.update(sim.raceTime, sim.nextGate, sim.track.gates.length, sim.forwardSpeed(), cur.p.x, cur.p.z, -heading, dt);
    {
      const r = rotate(cur.q, { x: -1, y: 0, z: 0 });
      boostT = Math.max(0, boostT - dt);
      const racing = sim.phase !== 'finished';
      audio.update(dt, paused ? null : { speed: v, throttle: racing ? lastInput.throttle / 100 : 0, brake: lastInput.brake / 100, slip: lv.x * r.x + lv.y * r.y + lv.z * r.z, grounded: sim.grounded > 0, drifting: sim.drifting, surface: sim.surfaceGrass > 0.5 ? 'grass' : sim.surfaceName, boosting: boostT > 0 });
    }
    if (tunePanel.open) {
      const r = rotate(cur.q, { x: -1, y: 0, z: 0 });
      tunePanel.updateLive({ speed: v, fwd: sim.forwardSpeed(), lat: lv.x * r.x + lv.y * r.y + lv.z * r.z, grounded: sim.grounded, drifting: sim.drifting, grass: sim.surfaceGrass });
    }
  } else if ((state as string) === 'replay' && viewer) {
    const V = viewer;
    if (V.playing) V.t = Math.min(V.traj.ticks, V.t + dt * TICK_RATE * V.speed);
    const ti = Math.floor(V.t), al = V.t - ti;
    const pa = trajPose(V.traj, Math.max(1, ti), 1)!, pb = trajPose(V.traj, Math.min(V.traj.ticks, ti + 1), al)!;
    const d = V.traj.data, o = Math.min(V.traj.ticks, ti) * STRIDE;
    V.rot += (d[o + 12] * dt * V.speed) / 0.36 * (V.playing ? 1 : 0);
    const wheels = [0, 1, 2, 3].map((k) => ({ susp: d[o + 7 + k], steer: k < 2 ? d[o + 11] : 0, rot: V.rot, contact: true }));
    renderer.render(pa, pb, 1, wheels, d[o + 12], false, dt * V.speed, null);
    audio.update(dt, V.playing ? { speed: d[o + 12], throttle: Math.min(1, d[o + 12] / 25), brake: 0, slip: 0, grounded: true, drifting: false, surface: 'road', boosting: false } : null);
    (viewerEl.querySelector('#v-time') as HTMLElement).textContent = Math.max(0, d[o + 13]).toFixed(3);
    const scrub = viewerEl.querySelector('#v-scrub') as HTMLInputElement;
    if (document.activeElement !== scrub) scrub.value = String(Math.round((V.t / V.traj.ticks) * 1000));
  } else if (sim) {
    audio.update(dt, null);
    renderer.setObstacles(sim.obstaclePoses());
    renderer.renderOrbit(now / 1000, cur, sim.wheels(), menuCam);
  }
  requestAnimationFrame(frame);
}

// ── boot ────────────────────────────────────────────────────────────────
let dailyDef: TrackDef | null = null;

function showLoading(text: string) { (loadingEl.querySelector('#load-text') as HTMLElement).textContent = text; loadingEl.classList.remove('hidden'); }
function hideLoading() { loadingEl.classList.add('hidden'); }

/** Generated tracks are cached on the device (keyed by id) so they load instantly next time. */
async function cachedTrack(key: string, make: () => Promise<TrackDef>): Promise<TrackDef> {
  try { const raw = localStorage.getItem('kerble.track.' + key); if (raw) { const d = JSON.parse(raw); if (d.version === 2) return d; } } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 30)); // let the loading text paint
  const def = await make();
  try { localStorage.setItem('kerble.track.' + key, JSON.stringify(def)); } catch { /* ignore */ }
  return def;
}

async function loadTrack(def: TrackDef, kind: typeof trackKind) {
  TRACK = def;
  trackKind = kind;
  const old = sim;
  sim = await Sim.create(def, tuning);
  old?.free();
  renderer.buildTrack(sim.track);
  renderer.setPaint(online.equipped);
  hud.setTrack(sim.track);
  if (kind === 'daily') drawThumb();
  idleCar();
  refreshGhosts();
  audio.setTrack(def);
}

/** Server recipe for a day (cached so it works offline afterwards). */
async function dailyInfo(day: string): Promise<DailyInfo | null> {
  const k = 'kerbdle.daily.' + day;
  try { const c = localStorage.getItem(k); if (c) return JSON.parse(c); } catch { /* ignore */ }
  if (!ONLINE_ENABLED) return null;
  try {
    const info = await withTimeout(api.daily(day), 7000);
    try { localStorage.setItem(k, JSON.stringify(info)); } catch { /* full */ }
    return info;
  } catch { return null; }
}
async function getDailyDef(day: string): Promise<TrackDef> {
  const info = await dailyInfo(day);
  const key = 'daily-' + day + (info ? '-' + info.seed : '-public');
  const def = await cachedTrack(key, () => dailyTrack(day, undefined, info ? { seed: info.seed, location: info.location, mutator: info.mutator, track: info.track } : undefined));
  return { ...def, id: 'daily-' + day };
}

(async () => {
  document.body.classList.toggle('cb', settings.colourblind);
  const q = new URLSearchParams(location.search);
  const renderDay = q.get('render');
  if (renderDay && /^\d{4}-\d{2}-\d{2}$/.test(renderDay)) {
    // broadcast mode for the daily video (driven by scripts/render-video.mjs)
    document.body.classList.add('photo');
    menu.classList.add('hidden');
    await online.init();
    try {
      await startBroadcast(renderDay, renderer, getDailyDef, async (d) => { await loadTrack(d, 'archive'); }, { n: Number(q.get('n')) || 100, fps: Number(q.get('fps')) || 30 });
    } catch (e) { (window as unknown as { __renderStatus: string }).__renderStatus = 'error: ' + (e as Error).message; }
    return;
  }
  if (q.get('trailer')) {
    document.body.classList.add('photo');
    menu.classList.add('hidden');
    try { await startTrailer(renderer, async (d) => { await loadTrack(d, 'practice'); }, Number(q.get('fps')) || 30); }
    catch (e) { (window as unknown as { __renderStatus: string }).__renderStatus = 'error: ' + (e as Error).message; }
    return;
  }
  showLoading('Building today’s track…');
  const key = dayKey();
  const onlineReady = online.init();
  mp = new Multiplayer({
    name: () => online.wallet?.username || 'Guest',
    paint: () => online.equipped,
    buildTrack: (seed, location, mutator) => cachedTrack(`mp-${seed}-${location}-${mutator}`, () => buildValidTrack(seed, { location, mutator: mutator as Mutator })),
    loadRace: async (def) => { await loadTrack(def, 'mp'); },
    startRace: () => startRace(),
    toMenu: () => { trackKind = 'practice'; toMenu(); if (dailyDef) void loadTrack(dailyDef, 'daily'); },
    openSheet, closeSheet, sheetBody, toast, renderer,
    hudEl: app,
    profanity: (t) => t.replace(/\b(fuck|shit|cunt|nigg\w*|fag\w*|slut|whore|retard)\b/gi, '***').slice(0, 140),
  });
  try {
    const info = await dailyInfo(key);
    dailyOnline = !!info;
    dailyDef = await getDailyDef(key);
  } catch { dailyDef = TEST_TRACK; dailyOnline = false; }
  await loadTrack(dailyDef, 'daily');
  await Promise.race([onlineReady, new Promise((r) => setTimeout(r, 2500))]);
  setTimeout(() => { void ensureBots().then(() => { if (state === 'menu') { void refreshBoard(); refreshGhosts(); } }); }, 1200);
  hideLoading();
  applyTouch();
  toMenu();
  if (location.hash === '#admin') void onlineReady.then(() => { if (online.wallet?.role === 'admin') adminPanel.open(); });
  if (location.hash.startsWith('#r=')) {
    try { const r = replayFromLink(location.hash.slice(3)); openViewer(r, 'Shared replay'); } catch { /* bad link */ }
  }
  void dayKey;
  (window as unknown as Record<string, unknown>).__kerble = { sim: () => sim, startRace, restart, selftest, TICK_RATE, autopilot: () => { autopilot = new Bot(sim); }, showStats,
    // photo mode for marketing stills (not in the UI)
    shot: (o: { angle: number; radius: number; height: number; side: number; fov: number; lookY?: number; studio?: number | null; paint?: string; hideUi?: boolean }) => {
      frozen = true;
      if (o.paint) renderer.setPaint(o.paint);
      renderer.studio(o.studio ?? null);
      if (o.hideUi !== false) document.body.classList.add('photo');
      renderer.renderShot(cur, sim.wheels(), o);
    },
    raceFreeze: () => { frozen = true; }, showLeaderboard, showGarage, showProfile, playPractice, playArchive, showSingle, online, adminPanel, paintEditor, mp: () => mp, toast, api, info: () => ({ ...renderer.renderer.info.render, geos: renderer.renderer.info.memory.geometries }) };
  requestAnimationFrame(frame);
})();
