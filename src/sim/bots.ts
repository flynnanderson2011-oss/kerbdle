/**
 * House bots: 5 drivers with random gamer-style names who race each day's
 * track, so the board and the track never feel empty.
 *
 * They are real runs: the auto-driver drives the actual physics with its own
 * skill level and a few seeded mistakes, so their times, ghosts and replays
 * are as legitimate as anyone's. Everything is seeded from the track id, so
 * every player sees the same 5 bots with the same names and times.
 *
 * Bots live only in the client (never in the database), so they never take
 * season points or coins from real players.
 */
import { Bot } from './bot';
import { dsin, fnv1a, rng } from './dmath';
import { DEFAULT_HANDLING, type Handling } from './handling.config';
import type { InputFrame } from './input';
import { STRIDE } from './replay';
import { Sim } from './sim';
import type { TrackDef } from './track';

export interface BotRun { name: string; time: number; splits: number[]; frames: InputFrame[]; physics: string; paint: string; traj?: { ticks: number; data: Float32Array; finishTime: number | null; splits: number[] } }

const FIRST = ['jaxx', 'tilly', 'kev', 'mia', 'zed', 'pav', 'bronte', 'kai', 'noah', 'ruby', 'lachie', 'isla', 'archie', 'sienna', 'mason', 'harper', 'leo', 'zara', 'finn', 'ava', 'cooper', 'matilda', 'oscar', 'willow'];
const WORDS = ['turbo', 'drift', 'skid', 'apex', 'nitro', 'gravel', 'kerb', 'slide', 'boost', 'redline', 'chicane', 'hairpin', 'zoom', 'burnout', 'grip', 'wombat', 'koala', 'magpie', 'dingo', 'possum', 'chook', 'gecko', 'emu', 'quokka'];
const TAILS = ['', '', '_', '.', 'x', ''];
const PAINTS = ['harbour', 'ember', 'wattle', 'eucalypt', 'chalk', 'night', 'surf', 'clay'];

function gamerTag(r: () => number): string {
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const num = () => String(Math.floor(r() * (r() < 0.5 ? 100 : 2000)));
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  switch (Math.floor(r() * 6)) {
    case 0: return `${pick(FIRST)}${pick(TAILS)}${num()}`;
    case 1: return `${cap(pick(WORDS))}${cap(pick(FIRST))}`;
    case 2: return `${pick(WORDS)}_${pick(WORDS)}`;
    case 3: return `${cap(pick(FIRST))}${num()}`;
    case 4: return `x${pick(WORDS)}${pick(FIRST)}x`;
    default: return `${pick(FIRST)}.${pick(WORDS)}`;
  }
}

/** Generate (or rebuild) the day's bot runs. Deterministic for a given track + handling. */
export async function makeBots(def: TrackDef, count = 5, h: Handling = DEFAULT_HANDLING, withTraj = true): Promise<BotRun[]> {
  const r = rng(parseInt(fnv1a('bots-' + def.id), 16) >>> 0);
  // Fisher–Yates with the seeded rng (Array.sort with a random comparator differs between browsers)
  const skills = [1.06, 1.0, 0.95, 0.9, 0.85, 0.8];
  for (let i = skills.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [skills[i], skills[j]] = [skills[j], skills[i]]; }
  const out: BotRun[] = [];
  const names = new Set<string>();
  for (let attempt = 0; out.length < count && attempt < count + 4; attempt++) {
    let name = gamerTag(r);
    while (names.has(name)) name = gamerTag(r);
    names.add(name);
    const skill = skills[attempt % skills.length] * (0.97 + r() * 0.06);
    const run = await driveOnce(def, h, skill, rng(parseInt(fnv1a(`bot-${def.id}-${attempt}`), 16) >>> 0), withTraj);
    if (!run) continue;
    out.push({ ...run, name: name.slice(0, 16), paint: PAINTS[Math.floor(r() * PAINTS.length)] });
  }
  return out.sort((a, b) => a.time - b.time);
}

async function driveOnce(def: TrackDef, h: Handling, skill: number, r: () => number, withTraj: boolean) {
  const sim = await Sim.create(def, h);
  const bot = new Bot(sim, skill);
  const frames: InputFrame[] = [];
  // a few human-ish mistakes: short lifts, a wobble, a late brake
  const sloppiness = Math.max(0, 1.08 - skill); // 0 (sharp) .. ~0.3 (casual)
  const mistakes = Array.from({ length: 1 + Math.floor(r() * 2) + Math.round(sloppiness * 14) }, () => ({ at: 360 + Math.floor(r() * 120 * 35), len: 30 + Math.floor(r() * (60 + sloppiness * 300)), kind: Math.floor(r() * 3) }));
  const throttleCap = Math.round(100 * Math.min(1, 0.72 + skill * 0.28));
  const wobble = 3 + r() * 6;
  const maxTicks = 120 * 95;
  const data = withTraj ? new Float32Array((maxTicks + 1) * STRIDE) : null;
  const put = (t: number) => {
    if (!data) return;
    const { p, q } = sim.carPose(); const w = sim.wheels();
    data.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w, w[0].susp, w[1].susp, w[2].susp, w[3].susp, w[0].steer, sim.speed(), sim.raceTime], t * STRIDE);
  };
  put(0);
  let t = 0;
  while (sim.phase !== 'finished' && t < maxTicks) {
    const inp = bot.input();
    const m = mistakes.find((x) => t >= x.at && t < x.at + x.len);
    if (m?.kind === 0) inp.throttle = Math.round(inp.throttle * 0.3);
    else if (m?.kind === 1) inp.steer = Math.max(-100, Math.min(100, inp.steer + (t % 40 < 20 ? 25 : -25)));
    else if (m?.kind === 2) { inp.brake = 60; inp.throttle = 0; }
    inp.steer = Math.max(-100, Math.min(100, Math.round(inp.steer + dsin(t * 0.05 + skill * 10) * wobble)));
    inp.throttle = Math.min(inp.throttle, throttleCap);
    frames.push(inp);
    sim.step(inp);
    t++;
    put(t);
    if (t % 120 === 0) await new Promise((res) => setTimeout(res, 0)); // ~20 ms slices so the menu keeps animating while bots build
  }
  const done = sim.phase === 'finished' && !sim.practice;
  const res = done ? { time: sim.finishTime, splits: [...sim.splits], frames, physics: sim.version, traj: data ? { ticks: t, data: data.subarray(0, (t + 1) * STRIDE), finishTime: sim.finishTime, splits: [...sim.splits] } : undefined } : null;
  sim.free();
  return res;
}
