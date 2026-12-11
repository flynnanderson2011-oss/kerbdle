/**
 * Seeded procedural track generator.
 *
 *   generateTrack(seed, { location, mutator, lengthScale })  -> TrackDef
 *   buildValidTrack(seed, opts)  -> runs the auto-driver bot through candidate
 *                                   tracks until one finishes in 30–50 s
 *   dailyTrack(dayKey)           -> the same track for everyone on that day
 *
 * Deterministic: only the seeded rng and dmath, so every machine generates
 * the identical track from the same seed.
 */
import { Bot } from './bot';
import { clamp, datan2, dcos, dsin, fnv1a, rng } from './dmath';
import { LOCATION_IDS, LOCATIONS, type LocationId, MUTATORS, type Mutator } from './locations';
import { Sim } from './sim';
import type { ControlPoint, TrackDef } from './track';

export interface GenOptions {
  location?: LocationId;
  mutator?: Mutator;
  /** >1 makes the track longer, <1 shorter (used by validation retries) */
  lengthScale?: number;
}

interface Pt { x: number; z: number; h: number }

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az;
  const l2 = vx * vx + vz * vz || 1;
  const t = clamp(((px - ax) * vx + (pz - az) * vz) / l2, 0, 1);
  const dx = px - (ax + vx * t), dz = pz - (az + vz * t);
  return Math.sqrt(dx * dx + dz * dz);
}

export function generateTrack(seed: number, opts: GenOptions = {}): TrackDef {
  const r = rng(seed);
  const loc: LocationId = opts.location ?? LOCATION_IDS[Math.floor(r() * LOCATION_IDS.length)];
  const kit = LOCATIONS[loc];
  const mutator: Mutator = opts.mutator ?? 'none';
  const W = kit.roadWidth[0] + r() * (kit.roadWidth[1] - kit.roadWidth[0]);
  const target = (1050 + r() * 250) * (opts.lengthScale ?? 1) * (1.15 - kit.turn * 0.12);
  const BOUND = 300;

  // ── 1. random walk with self-intersection checks ─────────────────────
  type Extra = { y?: number; gap?: boolean; feature?: string };
  let pts: Pt[] = [];
  let extras: Extra[] = [];
  let ok = false;
  let jumpAt = -1;
  let overAt = -1;
  for (let restart = 0; restart < 40 && !ok; restart++) {
    pts = [{ x: (r() - 0.5) * 120, z: -BOUND + 40, h: 0 }];
    extras = [{}];
    let len = 0;
    jumpAt = -1;
    overAt = -1;
    const wantJump = r() < kit.features.jump;
    const wantOver = r() < kit.features.overpass;
    let stuck = 0;
    const push = (len2: number, turn: number, ex: Extra = {}): boolean => {
      const last = pts[pts.length - 1];
      let h = last.h + turn;
      // steer back toward the middle near the edge
      const nx0 = last.x + dsin(h) * len2, nz0 = last.z + dcos(h) * len2;
      if (Math.abs(nx0) > BOUND - 40 || Math.abs(nz0) > BOUND - 40) {
        const toC = datan2(-last.x, -last.z);
        let d = toC - h;
        d = d - 6.283185307179586 * Math.floor((d + 3.141592653589793) / 6.283185307179586);
        h += clamp(d, -0.9, 0.9);
      }
      const nx = last.x + dsin(h) * len2, nz = last.z + dcos(h) * len2;
      if (Math.abs(nx) > BOUND || Math.abs(nz) > BOUND) return false;
      const clear = W + 30;
      for (let i = 0; i < pts.length - 3; i++) {
        const a = pts[i], b = pts[i + 1];
        for (let k = 0; k <= 4; k++) {
          const t = k / 4;
          const qx = last.x + (nx - last.x) * t, qz = last.z + (nz - last.z) * t;
          if (segDist(qx, qz, a.x, a.z, b.x, b.z) < clear) return false;
        }
      }
      pts.push({ x: nx, z: nz, h });
      extras.push(ex);
      len += len2;
      return true;
    };
    // straight run-up and start
    push(20, 0);
    push(kit.step[0], 0);
    let guard = 0;
    while (len < target && guard++ < 400) {
      const progress = len / target;
      // jump: straight approach, lip, gap, landing, run-out
      if (wantJump && jumpAt < 0 && progress > 0.3 && progress < 0.7) {
        const n0 = pts.length;
        const okJ = push(26, 0) && push(24, 0, { y: 3.0, gap: true, feature: 'lip' }) && push(13, 0, { y: 2.2, feature: 'land' }) && push(24, 0) && push(20, 0);
        if (okJ) { jumpAt = n0 + 1; continue; }
        pts.length = n0; extras.length = n0;
      }
      // overpass / raised deck
      if (wantOver && overAt < 0 && progress > 0.15 && progress < 0.85 && (jumpAt < 0 || progress > 0.5)) {
        const n0 = pts.length;
        const okO = push(26, 0) && push(34, 0, { y: 5.5 }) && push(30, (r() - 0.5) * 0.5, { y: 5.5 }) && push(34, 0) && push(18, 0);
        if (okO) { overAt = n0 + 1; continue; }
        pts.length = n0; extras.length = n0;
      }
      const stepLen = kit.step[0] + r() * (kit.step[1] - kit.step[0]);
      let turn = (r() * 2 - 1) * kit.turn;
      const roll = r();
      if (roll < 0.1) turn = (r() < 0.5 ? -1 : 1) * (1.3 + r() * 0.6); // hairpin-ish
      else if (roll < 0.25) turn *= 0.15; // straight
      let placed = false;
      for (let t = 0; t < 10 && !placed; t++) {
        placed = push(stepLen, t === 0 ? turn : (r() * 2 - 1) * kit.turn * 1.3);
      }
      if (!placed) { if (++stuck > 4) break; } else stuck = 0;
    }
    // finish straight + run-off
    if (len >= target * 0.9 && push(30, 0) && push(30, 0)) ok = true;
  }

  // ── 2. centre the map, build control points ──────────────────────────
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const n = pts.length;
  const points: ControlPoint[] = pts.map((p, i) => {
    const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(n - 1, i + 1)];
    let turn = next.h - prev.h;
    turn = turn - 6.283185307179586 * Math.floor((turn + 3.141592653589793) / 6.283185307179586);
    const ex = extras[i];
    return {
      x: Math.round((p.x - cx) * 100) / 100,
      z: Math.round((p.z - cz) * 100) / 100,
      w: Math.round((i <= 1 || i >= n - 3 ? W + 1 : W) * 10) / 10,
      bank: ex.y ? 0 : Math.round(clamp(-turn * 0.08, -0.16, 0.16) * 1000) / 1000,
      ...(ex.y ? { y: ex.y } : {}),
      ...(ex.gap ? { gap: true } : {}),
    };
  });
  const ext = Math.max(x1 - x0, z1 - z0) / 2 + 110;
  const extent = Math.round(clamp(ext, 260, 420));

  // ── 3. checkpoints (start, 3–4 interior, finish) ─────────────────────
  const finish = n - 2;
  const nCp = n > 22 ? 4 : 3;
  const checkpoints = [1];
  const avoid = new Set<number>();
  if (jumpAt >= 0) for (let k = jumpAt - 1; k <= jumpAt + 2; k++) avoid.add(k);
  if (overAt >= 0) for (let k = overAt; k <= overAt + 2; k++) avoid.add(k);
  for (let c = 1; c <= nCp; c++) {
    let idx = Math.round(1 + ((finish - 1) * c) / (nCp + 1));
    for (let d = 0; d < 4 && avoid.has(idx); d++) idx += d % 2 ? -d : d;
    if (idx > checkpoints[checkpoints.length - 1] + 1 && idx < finish - 1) checkpoints.push(idx);
  }
  checkpoints.push(finish);

  // ── 4. features ──────────────────────────────────────────────────────
  const straight = (i: number) => Math.abs((points[i]?.bank ?? 1)) < 0.03 && !points[i]?.gap && !points[i]?.y && !points[i + 1]?.y;
  const boosts: TrackDef['boosts'] = [];
  if (jumpAt >= 0) boosts.push({ point: jumpAt - 1, offset: 6, length: 6 });
  for (let b = boosts.length; b < kit.features.boosts; b++) {
    for (let t = 0; t < 20; t++) {
      const i = 3 + Math.floor(r() * (n - 8));
      if (straight(i) && !avoid.has(i) && !boosts.some((x) => Math.abs(x.point - i) < 3)) { boosts.push({ point: i, offset: 4, length: 6 }); break; }
    }
  }
  const hazards: NonNullable<TrackDef['hazards']> = [];
  const nh = kit.hazards.length ? 1 + Math.floor(r() * 2.5) : 0;
  for (let k = 0; k < nh; k++) {
    for (let t = 0; t < 20; t++) {
      const i = 3 + Math.floor(r() * (n - 7));
      if (avoid.has(i) || points[i].y) continue;
      hazards.push({ point: i, offset: Math.round(r() * 10), length: Math.round(22 + r() * 40), type: kit.hazards[Math.floor(r() * kit.hazards.length)] });
      break;
    }
  }
  if (mutator === 'rain' && !hazards.some((h) => h.type === 'puddle')) {
    const i = 4 + Math.floor(r() * (n - 9));
    if (!avoid.has(i) && !points[i].y) hazards.push({ point: i, offset: 0, length: 30, type: 'puddle' });
  }
  const obstacles: NonNullable<TrackDef['obstacles']> = [];
  if (kit.obstacles.length) {
    const no = 1 + (r() < 0.4 ? 1 : 0);
    for (let k = 0; k < no; k++) {
      for (let t = 0; t < 30; t++) {
        const i = 3 + Math.floor(r() * (n - 7));
        if (avoid.has(i) || points[i].y || !straight(i) || checkpoints.includes(i) || obstacles.some((o) => Math.abs(o.point - i) < 3)) continue;
        const type = kit.obstacles[Math.floor(r() * kit.obstacles.length)];
        obstacles.push({ type, point: i, offset: 8, period: type === 'train' ? 9 + r() * 4 : 4.5 + r() * 3, phase: Math.round(r() * 8 * 10) / 10 });
        break;
      }
    }
  }
  const branches: NonNullable<TrackDef['branches']> = [];
  if (r() < kit.features.branch) {
    for (let t = 0; t < 10 && !branches.length; t++) {
      const g = 1 + Math.floor(r() * (checkpoints.length - 2));
      const from = checkpoints[g] + 1, to = checkpoints[g + 1] - 1;
      if (to - from < 2) continue;
      let bad = false;
      for (let k = from; k <= to; k++) if (avoid.has(k) || points[k].y) bad = true;
      if (bad) continue;
      const side = (r() < 0.5 ? -1 : 1) as -1 | 1;
      // keep the side route clear of the rest of the course
      const mid = Math.round((from + to) / 2);
      const a = points[mid - 1], b = points[mid + 1];
      const fx = b.x - a.x, fz = b.z - a.z, l = Math.sqrt(fx * fx + fz * fz) || 1;
      const off = 20 + r() * 14;
      const mx = points[mid].x + (-fz / l) * side * off, mz = points[mid].z + (fx / l) * side * off;
      for (let k = 0; k < n - 1; k++) {
        if (k >= from - 1 && k <= to) continue;
        if (segDist(mx, mz, points[k].x, points[k].z, points[k + 1].x, points[k + 1].z) < W + 22) bad = true;
      }
      if (!bad) branches.push({ from, to, side, offset: Math.round(off), width: Math.round((W * 0.62) * 10) / 10 });
    }
  }

  // ── 5. water ─────────────────────────────────────────────────────────
  const water: TrackDef['water'] = [];
  const bx0 = x0 - cx, bx1 = x1 - cx, bz0 = z0 - cz, bz1 = z1 - cz;
  if (jumpAt >= 0 && kit.water !== 'none') {
    const a = points[jumpAt], b = points[jumpAt + 1];
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
    water.push([Math.round(mx - 6), Math.round(mz - 6), Math.round(mx + 6), Math.round(mz + 6)]);
  }
  if (kit.water === 'beach') water.push([Math.round(bx1 + 40), -extent, extent, extent]);
  if (kit.water === 'harbour') { water.push([Math.round(bx1 + 34), -extent, extent, extent]); water.push([-extent, -extent, Math.round(bx0 - 34), extent]); }
  if (kit.water === 'lake') {
    for (let t = 0; t < 30; t++) {
      const lx = bx0 + r() * (bx1 - bx0), lz = bz0 + r() * (bz1 - bz0);
      const hs = 22 + r() * 18;
      let bad = false;
      for (let k = 0; k < n - 1 && !bad; k++) {
        for (const [qx, qz] of [[lx, lz], [lx - hs, lz - hs], [lx + hs, lz - hs], [lx - hs, lz + hs], [lx + hs, lz + hs], [lx, lz - hs], [lx, lz + hs], [lx - hs, lz], [lx + hs, lz]]) {
          if (segDist(qx, qz, points[k].x, points[k].z, points[k + 1].x, points[k + 1].z) < W / 2 + 14) bad = true;
        }
      }
      if (!bad) { water.push([Math.round(lx - hs), Math.round(lz - hs), Math.round(lx + hs), Math.round(lz + hs)]); break; }
    }
  }

  const time = mutator === 'night' ? 'night' : kit.times[Math.floor(r() * kit.times.length)];
  const accent = kit.palette.accents[Math.floor(r() * kit.palette.accents.length)];
  const placeName = kit.names[Math.floor(r() * kit.names.length)];
  return {
    version: 2,
    id: `gen-${loc}-${(seed >>> 0).toString(36)}${mutator !== 'none' ? '-' + mutator : ''}`,
    name: placeName,
    location: loc,
    placeName,
    timeOfDay: time,
    weather: mutator === 'rain' ? 'rain' : mutator === 'fog' ? 'fog' : 'clear',
    mutator,
    accent,
    authorTime: 40,
    points,
    checkpoints,
    boosts,
    hazards,
    obstacles,
    branches,
    water,
    scenerySeed: (seed * 2654435761) >>> 0,
    extent,
    terrain: { seed: (seed ^ 0x5bd1e995) >>> 0 & 0x7fffffff, amp: kit.terrain.amp, scale: kit.terrain.scale },
    seed,
  };
}

/** Run the auto-driver through a track. */
export async function botTime(def: TrackDef, maxSeconds = 80): Promise<{ finished: boolean; time: number; falls: number }> {
  const sim = await Sim.create(def);
  const bot = new Bot(sim);
  let falls = 0;
  while (sim.phase !== 'finished' && sim.tick < 120 * maxSeconds) {
    sim.step(bot.input());
    for (const e of sim.events) if (e.type === 'respawn') falls++;
  }
  const res = { finished: sim.phase === 'finished', time: sim.raceTime, falls };
  sim.free();
  return res;
}

/**
 * Generate + validate: tries variations of the seed (adjusting length) until
 * the bot finishes in 30–50 s with at most one fall. Author time is set from
 * the bot's time (good players will beat it).
 */
export async function buildValidTrack(seed: number, opts: GenOptions = {}, log?: (m: string) => void): Promise<TrackDef> {
  let scale = 1;
  let best: { def: TrackDef; score: number } | null = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    const def = generateTrack((seed + attempt * 7919) >>> 0, { ...opts, lengthScale: scale });
    const res = await botTime(def);
    log?.(`attempt ${attempt}: ${def.location} finished=${res.finished} time=${res.time.toFixed(2)} falls=${res.falls} pts=${def.points.length}`);
    if (res.finished) {
      const inRange = res.time >= 30 && res.time <= 50 && res.falls <= 1;
      const score = Math.abs(res.time - 40) + res.falls * 8;
      if (!best || score < best.score) best = { def: { ...def, authorTime: Math.round(res.time * 0.95 * 10) / 10 }, score };
      if (inRange) return best.def;
      scale *= clamp(40 / res.time, 0.75, 1.3);
    }
  }
  if (best) return best.def;
  throw new Error('could not build a valid track');
}

// ─────────────────────────────────── daily schedule ──────────────────────
/** Location order: a fixed shuffled cycle of all 20, so none repeats within 20 days. */
const ORDER: LocationId[] = (() => {
  const r = rng(20261211);
  const a = [...LOCATION_IDS];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
})();

export function dayNumber(dayKey: string): number {
  const [y, m, d] = dayKey.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(2026, 0, 1)) / 86400000);
}

export interface DailyOverride { seed?: number; location?: string | null; mutator?: string | null; track?: unknown }

/**
 * The day's track recipe. Online, the seed comes from the server (derived from
 * a secret, released only once the day starts) and the admin can override the
 * location/mutator or schedule a whole custom track. Offline it falls back to
 * a public seed (practice only).
 */
export function dailySpec(dayKey: string, over?: DailyOverride): { seed: number; location: LocationId; mutator: Mutator } {
  const seed = over?.seed != null ? over.seed >>> 0 : parseInt(fnv1a('kerbdle-daily-' + dayKey), 16) >>> 0;
  const r = rng(seed);
  const rot = ORDER[((dayNumber(dayKey) % 20) + 20) % 20];
  const location = over?.location && (LOCATION_IDS as string[]).includes(over.location) ? (over.location as LocationId) : rot;
  const roll: Mutator = r() < 0.28 ? MUTATORS[Math.floor(r() * MUTATORS.length)] : 'none';
  const mutator: Mutator = over?.mutator && ([...MUTATORS, 'none'] as string[]).includes(over.mutator) ? (over.mutator as Mutator) : roll;
  return { seed, location, mutator };
}

export async function dailyTrack(dayKey: string, log?: (m: string) => void, over?: DailyOverride): Promise<TrackDef> {
  const custom = over?.track as TrackDef | undefined;
  if (custom && typeof custom === 'object' && custom.version === 2 && Array.isArray(custom.points)) return { ...custom, id: `daily-${dayKey}` };
  const spec = dailySpec(dayKey, over);
  const def = await buildValidTrack(spec.seed, { location: spec.location, mutator: spec.mutator }, log);
  return { ...def, id: `daily-${dayKey}` };
}
