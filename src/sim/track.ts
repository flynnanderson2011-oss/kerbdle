/**
 * Track data + geometry builder. The format is documented in TRACK_SCHEMA.md.
 *
 * buildTrackGeometry() turns a TrackDef (plain JSON) into evenly spaced
 * samples along the centreline, the terrain, scenery, hazards, obstacles and
 * side routes. It uses only deterministic maths (dmath.ts) so colliders come
 * out bit-identical on every machine.
 */
import { clamp, datan2, dcos, dsin, lerp, rng } from './dmath';
import { type HazardType, LOCATIONS, type LocationId, type Mutator, type ObstacleType, type RoadType, type TimeOfDay } from './locations';
import { baseHeight, buildTerrain, heightAt, type TerrainGrid, type TerrainParams } from './terrain';

export interface ControlPoint {
  x: number;
  z: number;
  /** extra road height above the ground-following profile (linear between points, so ramps can have sharp lips) */
  y?: number;
  /** road width in metres */
  w?: number;
  /** banking in radians; positive raises the LEFT edge (for right-hand bends) */
  bank?: number;
  wallL?: boolean;
  wallR?: boolean;
  /** no road on the segment that starts here (a jump gap) */
  gap?: boolean;
}

export interface Prop {
  kind: string;
  x: number;
  z: number;
  y: number;
  yaw: number;
  /** half extents (box) or radius in hx (cylinder) */
  hx: number;
  hy: number;
  hz: number;
  variant: number;
  solid: boolean;
  shape: 'box' | 'cyl';
}

export interface TrackDef {
  /** schema version (2 = locations, hazards, obstacles, branches, mutators) */
  version?: number;
  id: string;
  name: string;
  location: LocationId;
  placeName: string;
  timeOfDay: TimeOfDay;
  weather: 'clear' | 'rain' | 'fog';
  mutator?: Mutator;
  roadType?: RoadType;
  accent: string;
  authorTime: number;
  points: ControlPoint[];
  /** control point indices: [start, cp1, cp2, ..., finish] */
  checkpoints: number[];
  boosts: { point: number; offset: number; length?: number }[];
  /** low-grip patches: start at a control point + offset, run for length metres */
  hazards?: { point: number; offset: number; length: number; type: HazardType }[];
  /** timed moving obstacles across the road */
  obstacles?: { type: ObstacleType; point: number; offset: number; period: number; phase: number }[];
  /** alternative paved routes that leave the main road at one control point and rejoin at a later one */
  branches?: { from: number; to: number; side: -1 | 1; offset: number; width: number }[];
  /** axis-aligned water/void areas: [x0, z0, x1, z1] */
  water: [number, number, number, number][];
  scenerySeed: number;
  extent: number;
  terrain: TerrainParams;
  /** generator seed this track came from, if any */
  seed?: number;
}

export interface Sample {
  s: number;
  x: number;
  y: number;
  z: number;
  fx: number;
  fz: number;
  rx: number;
  rz: number;
  w: number;
  bank: number;
  wallL: boolean;
  wallR: boolean;
  gap: boolean;
  lift: number;
  seg: number;
}

export interface Gate { s: number; x: number; y: number; z: number; fx: number; fz: number; halfWidth: number }

export interface HazardZone { s0: number; s1: number; type: HazardType }

export interface ObstacleGeo {
  type: ObstacleType;
  x: number; y: number; z: number;
  /** road forward / right at the obstacle */
  fx: number; fz: number; rx: number; rz: number;
  w: number;
  periodTicks: number;
  phaseTicks: number;
}

export interface TrackGeometry {
  def: TrackDef;
  samples: Sample[];
  length: number;
  gates: Gate[];
  boosts: { s: number; length: number; width: number; x: number; y: number; z: number; fx: number; fz: number }[];
  hazards: HazardZone[];
  obstacles: ObstacleGeo[];
  branches: Sample[][];
  props: Prop[];
  terrain: TerrainGrid;
  killY: number;
  roadType: RoadType;
}

const DS = 2;

function catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

/** Mirror mutator: flip the whole map left↔right. */
function mirrored(def: TrackDef): TrackDef {
  return {
    ...def,
    points: def.points.map((p) => ({ ...p, x: -p.x, bank: p.bank ? -p.bank : p.bank, wallL: p.wallR, wallR: p.wallL })),
    water: def.water.map(([x0, z0, x1, z1]) => [-x1, z0, -x0, z1] as [number, number, number, number]),
    branches: def.branches?.map((b) => ({ ...b, side: (b.side * -1) as -1 | 1 })),
  };
}

/** Resample a control polyline into DS-spaced samples (x/z Catmull-Rom; y/w/bank linear). */
function sampleSpline(P: ControlPoint[], defaultW: number): { samples: Sample[]; length: number; segStart: number[] } {
  const n = P.length;
  const get = (i: number) => P[clamp(i, 0, n - 1)];
  type Dense = { x: number; z: number; y: number; w: number; bank: number; seg: number; s: number };
  const dense: Dense[] = [];
  const STEPS = 48;
  for (let i = 0; i < n - 1; i++) {
    const a = get(i - 1), b = get(i), c = get(i + 1), d = get(i + 2);
    for (let k = 0; k < STEPS; k++) {
      const t = k / STEPS;
      dense.push({
        x: catmull(a.x, b.x, c.x, d.x, t), z: catmull(a.z, b.z, c.z, d.z, t),
        y: lerp(b.y ?? 0, c.y ?? 0, t), w: lerp(b.w ?? defaultW, c.w ?? defaultW, t), bank: lerp(b.bank ?? 0, c.bank ?? 0, t),
        seg: i, s: 0,
      });
    }
  }
  const last = P[n - 1];
  dense.push({ x: last.x, z: last.z, y: last.y ?? 0, w: last.w ?? defaultW, bank: last.bank ?? 0, seg: n - 2, s: 0 });
  for (let i = 1; i < dense.length; i++) {
    const dx = dense[i].x - dense[i - 1].x, dz = dense[i].z - dense[i - 1].z;
    dense[i].s = dense[i - 1].s + Math.sqrt(dx * dx + dz * dz);
  }
  const length = dense[dense.length - 1].s;
  const segStart: number[] = [];
  for (let i = 0; i < n - 1; i++) segStart.push(dense[i * STEPS].s);
  segStart.push(length);

  const samples: Sample[] = [];
  let j = 0;
  const count = Math.floor(length / DS);
  for (let k = 0; k <= count; k++) {
    const s = k * DS;
    while (j < dense.length - 2 && dense[j + 1].s < s) j++;
    const A = dense[j], B = dense[j + 1];
    const t = B.s > A.s ? (s - A.s) / (B.s - A.s) : 0;
    const p = P[A.seg];
    samples.push({
      s, x: lerp(A.x, B.x, t), y: 0, z: lerp(A.z, B.z, t),
      fx: 0, fz: 1, rx: -1, rz: 0,
      w: lerp(A.w, B.w, t), bank: lerp(A.bank, B.bank, t),
      lift: lerp(A.y, B.y, t),
      wallL: p.wallL ?? false, wallR: p.wallR ?? false, gap: p.gap ?? false, seg: A.seg,
    });
  }
  for (let i = 0; i < samples.length; i++) {
    const a = samples[Math.max(0, i - 1)], b = samples[Math.min(samples.length - 1, i + 1)];
    let fx = b.x - a.x, fz = b.z - a.z;
    const l = Math.sqrt(fx * fx + fz * fz) || 1;
    fx /= l; fz /= l;
    samples[i].fx = fx; samples[i].fz = fz; samples[i].rx = -fz; samples[i].rz = fx;
  }
  return { samples, length, segStart };
}

function smoothProfile(raw: number[], radius: number, passes: number): number[] {
  let prof = raw;
  for (let pass = 0; pass < passes; pass++) {
    const out: number[] = [];
    for (let i = 0; i < prof.length; i++) {
      let sum = 0, cnt = 0;
      for (let k = i - radius; k <= i + radius; k++) { sum += prof[clamp(k, 0, prof.length - 1)]; cnt++; }
      out.push(sum / cnt);
    }
    prof = out;
  }
  return prof;
}

export function buildTrackGeometry(input: TrackDef): TrackGeometry {
  const def = input.mutator === 'mirror' ? mirrored(input) : input;
  const kit = LOCATIONS[def.location] ?? LOCATIONS.suburbs;
  const { samples, length, segStart } = sampleSpline(def.points, 11);
  const sOfPoint = (pi: number) => segStart[clamp(pi, 0, segStart.length - 1)];
  const sampleAtS = (s: number): Sample => samples[clamp(Math.round(s / DS), 0, samples.length - 1)];

  // ground-following road profile
  const roadBase = smoothProfile(samples.map((sm) => baseHeight(def.terrain, sm.x, sm.z)), 14, 3);

  // branches (side routes): their own sample lists, heights taken from the main road profile at each end
  const branches: Sample[][] = [];
  for (const b of def.branches ?? []) {
    const sa = sampleAtS(sOfPoint(b.from)), sb = sampleAtS(sOfPoint(b.to));
    const mid = sampleAtS((sOfPoint(b.from) + sOfPoint(b.to)) / 2);
    const ox = mid.rx * b.side * b.offset, oz = mid.rz * b.side * b.offset;
    const q1 = sampleAtS(sOfPoint(b.from) * 0.7 + sOfPoint(b.to) * 0.3), q3 = sampleAtS(sOfPoint(b.from) * 0.3 + sOfPoint(b.to) * 0.7);
    const pts: ControlPoint[] = [
      { x: sa.x - sa.fx * 6, z: sa.z - sa.fz * 6, w: b.width },
      { x: sa.x, z: sa.z, w: b.width },
      { x: q1.x + ox * 0.75, z: q1.z + oz * 0.75, w: b.width },
      { x: mid.x + ox, z: mid.z + oz, w: b.width },
      { x: q3.x + ox * 0.75, z: q3.z + oz * 0.75, w: b.width },
      { x: sb.x, z: sb.z, w: b.width },
      { x: sb.x + sb.fx * 6, z: sb.z + sb.fz * 6, w: b.width },
    ];
    const g = sampleSpline(pts, b.width).samples;
    const ia = Math.round(sOfPoint(b.from) / DS), ib = Math.round(sOfPoint(b.to) / DS);
    const ha = roadBase[clamp(ia, 0, roadBase.length - 1)], hb = roadBase[clamp(ib, 0, roadBase.length - 1)];
    const bp = smoothProfile(g.map((sm) => baseHeight(def.terrain, sm.x, sm.z)), 6, 2);
    g.forEach((sm, i) => {
      const t = i / Math.max(1, g.length - 1);
      const edge = Math.min(1, Math.min(t, 1 - t) * 5);
      sm.y = lerp(lerp(ha, hb, t), bp[i], edge) + 0.01;
      sm.lift = 0;
    });
    branches.push(g);
  }

  for (let i = 0; i < samples.length; i++) samples[i].y = roadBase[i] + samples[i].lift;
  let waterLevel = -1e9;
  if (def.water.length) {
    let lo = 1e9;
    samples.forEach((sm, i) => { if (sm.gap) lo = Math.min(lo, roadBase[i]); });
    if (lo > 1e8) { lo = 1e9; for (const v of roadBase) if (v < lo) lo = v; }
    waterLevel = lo - 3.4;
  }
  // terrain also has to sit under branch roads: feed them in as extra samples with their own base
  const allSamples = samples.concat(...branches);
  const allBase = roadBase.concat(...branches.map((g) => g.map((sm) => sm.y)));
  const terrain = buildTerrain(def.terrain, def.extent, allSamples, allBase, def.water, waterLevel);
  const killY = def.water.length ? waterLevel + 0.3 : terrain.minHeight - 8;

  const gates: Gate[] = def.checkpoints.map((pi) => {
    const sm = sampleAtS(sOfPoint(pi));
    return { s: sm.s, x: sm.x, y: sm.y, z: sm.z, fx: sm.fx, fz: sm.fz, halfWidth: sm.w / 2 + 2 };
  });
  const boosts = def.boosts.map((b) => {
    const s = sOfPoint(b.point) + b.offset;
    const sm = sampleAtS(s);
    return { s, length: b.length ?? 6, width: sm.w * 0.45, x: sm.x, y: sm.y, z: sm.z, fx: sm.fx, fz: sm.fz };
  });
  const hazards: HazardZone[] = (def.hazards ?? []).map((h) => {
    const s0 = sOfPoint(h.point) + h.offset;
    return { s0, s1: s0 + h.length, type: h.type };
  });
  const obstacles: ObstacleGeo[] = (def.obstacles ?? []).map((o) => {
    const sm = sampleAtS(sOfPoint(o.point) + o.offset);
    return { type: o.type, x: sm.x, y: sm.y, z: sm.z, fx: sm.fx, fz: sm.fz, rx: sm.rx, rz: sm.rz, w: sm.w, periodTicks: Math.round(o.period * 120), phaseTicks: Math.round(o.phase * 120) };
  });

  const props = buildScenery(def, samples, branches, terrain, kit.id);
  return { def, samples, length, gates, boosts, hazards, obstacles, branches, props, terrain, killY, roadType: def.roadType ?? kit.roadType };
}

// ─────────────────────────────────── scenery ─────────────────────────────

type Dims = { hx: number; hy: number; hz: number; shape: 'box' | 'cyl'; solid: boolean };
const box = (hx: number, hy: number, hz: number, solid = true): Dims => ({ hx, hy, hz, shape: 'box', solid });
const cyl = (r: number, hy: number, solid = true): Dims => ({ hx: r, hy, hz: r, shape: 'cyl', solid });

/** Size + collider for each prop kind. r() is the seeded rng. */
export function propDims(kind: string, r: () => number): Dims {
  switch (kind) {
    case 'house': return box(4.5 + r() * 2.5, r() < 0.25 ? 5.2 : 2.6, 4.5 + r() * 2);
    case 'shop': return box(5 + r() * 3, 2.1 + r() * 1.3, 5 + r() * 2);
    case 'pub': return box(8, 4, 7);
    case 'terrace': return box(2.8 + r(), 3.5 + r() * 3.5, 5 + r() * 1.5);
    case 'tower': return box(8 + r() * 6, 16 + r() * 34, 8 + r() * 6);
    case 'apartment': return box(7 + r() * 4, 7 + r() * 9, 6 + r() * 4);
    case 'neonblock': return box(6 + r() * 3, 6 + r() * 8, 6 + r() * 3);
    case 'warehouse': return box(12 + r() * 8, 4 + r() * 2.5, 9 + r() * 6);
    case 'container': return box(6.1, 1.3 * (1 + Math.floor(r() * 3)), 1.25);
    case 'shed': return box(5 + r() * 2, 2.5 + r() * 0.8, 4 + r());
    case 'barn': return box(7, 4, 9);
    case 'hangar': return box(16 + r() * 6, 7 + r() * 2, 14);
    case 'terminal': return box(36, 7, 12);
    case 'lecture': return box(10 + r() * 6, 5 + r() * 4, 8 + r() * 4);
    case 'lodge': return box(6 + r() * 2, 3 + r(), 5 + r() * 2);
    case 'mall': return box(40, 8, 25);
    case 'surfclub': return box(10, 4, 8);
    case 'roadhouse': return box(8, 3, 6);
    case 'parkedCar': return box(0.9, 0.7, 2);
    case 'carriage': return box(1.6, 2, 10);
    case 'platform': return box(3, 0.6, 20);
    case 'stall': return box(2, 1.5, 2);
    case 'roadtrain': return box(1.3, 1.9, 18);
    case 'lifeguard': return box(1.5, 3, 1.5);
    case 'castle': return box(14, 12, 14);
    case 'clocktower': return box(3, 14, 3);
    case 'pillar': return cyl(0.5, 3);
    case 'haybale': return cyl(0.9, 0.8);
    case 'windmill': return cyl(0.35, 6);
    case 'silo': return cyl(3 + r(), 8 + r() * 4);
    case 'chimney': return cyl(2, 30);
    case 'stadium': return cyl(55, 16);
    case 'tower:control': return cyl(3, 25);
    case 'mesa': return cyl(18 + r() * 8, 14 + r() * 8);
    case 'fountain': return cyl(3, 1);
    case 'rock': { const s = 1 + r() * 2; return cyl(s, s * 0.8); }
    case 'boulder': { const s = 3 + r() * 3; return cyl(s, s * 0.9); }
    case 'tree:round': return cyl(0.35, 4 + r() * 3);
    case 'tree:gum': return cyl(0.35, 5 + r() * 4);
    case 'tree:pine': return cyl(0.35, 5 + r() * 4);
    case 'tree:snowpine': return cyl(0.35, 5 + r() * 4);
    case 'tree:palm': return cyl(0.3, 6 + r() * 4);
    case 'tree:jungle': return cyl(0.5, 10 + r() * 8);
    case 'tree:desert': return cyl(0.3, 3 + r() * 2);
    // cosmetic (no collider)
    case 'crane': return box(6, 28, 6, false);
    case 'ferris': return cyl(1.5, 20, false);
    case 'coaster': return box(30, 14, 8, false);
    case 'plane': return box(14, 4, 16, false);
    case 'ferry': return box(4, 3, 14, false);
    case 'oval': return cyl(30, 0.1, false);
    case 'footbridge': return box(2, 6, 20, false);
    case 'chairlift': return box(1, 9, 1, false);
    case 'billboard': return box(5, 6, 0.4, false);
    case 'waterfall': return box(6, 10, 2, false);
    case 'playground': return box(5, 2, 5, false);
    case 'plaza': return box(10, 0.1, 10, false);
    case 'lookout': return box(4, 1, 3, false);
    case 'shelter': return box(3, 1.6, 3, false);
    case 'queue': return box(1, 0.6, 5, false);
    case 'balloon': return box(0.5, 3, 0.5, false);
    case 'ride': return cyl(5, 4, false);
    case 'cow': return box(0.5, 0.7, 1.1, false);
    case 'snowbank': return box(3, 0.8, 1.2, false);
    case 'guardrail': return box(0.15, 0.4, 2, false);
    case 'fence': return box(0.1, 0.6, 3, false);
    default: return box(0.4, 0.6, 0.4, false); // small roadside things
  }
}

function pick(r: () => number, list: [string, number][]): string {
  let total = 0;
  for (const [, w] of list) total += w;
  let x = r() * total;
  for (const [k, w] of list) { x -= w; if (x <= 0) return k; }
  return list[list.length - 1][0];
}

const BIG = new Set(['house', 'shop', 'pub', 'terrace', 'tower', 'apartment', 'neonblock', 'warehouse', 'shed', 'barn', 'hangar', 'terminal', 'lecture', 'lodge', 'mall', 'surfclub', 'roadhouse', 'castle', 'stadium', 'mesa', 'carriage', 'platform', 'container']);

function buildScenery(def: TrackDef, samples: Sample[], branches: Sample[][], terrain: TerrainGrid, loc: LocationId): Prop[] {
  const kit = LOCATIONS[loc];
  const r = rng(def.scenerySeed);
  const props: Prop[] = [];
  const placed: { x: number; z: number; rad: number }[] = [];
  const allRoad = samples.concat(...branches);
  const hAt = (x: number, z: number) => heightAt(terrain, x, z);
  const E = def.extent - 12;

  // spatial buckets for fast "distance to road" checks
  const B = 20;
  const buckets = new Map<number, Sample[]>();
  const key = (bx: number, bz: number) => (bx + 1000) * 4096 + (bz + 1000);
  for (const s of allRoad) {
    const k = key(Math.floor(s.x / B), Math.floor(s.z / B));
    let l = buckets.get(k);
    if (!l) buckets.set(k, (l = []));
    l.push(s);
  }
  const clearance = (x: number, z: number, reach = 3): number => {
    let best = 1e9;
    const bx = Math.floor(x / B), bz = Math.floor(z / B);
    for (let a = -reach; a <= reach; a++)
      for (let b = -reach; b <= reach; b++) {
        const l = buckets.get(key(bx + a, bz + b));
        if (!l) continue;
        for (const sm of l) {
          const dx = x - sm.x, dz = z - sm.z;
          const d = Math.sqrt(dx * dx + dz * dz) - sm.w / 2;
          if (d < best) best = d;
        }
      }
    return best;
  };
  const free = (x: number, z: number, rad: number) => {
    for (const p of placed) {
      const dx = p.x - x, dz = p.z - z;
      if (dx * dx + dz * dz < (p.rad + rad) * (p.rad + rad)) return false;
    }
    return true;
  };
  const inWater = (x: number, z: number, pad: number) => {
    for (const [x0, z0, x1, z1] of def.water) if (x > x0 - pad && x < x1 + pad && z > z0 - pad && z < z1 + pad) return true;
    return false;
  };
  const tryPlace = (kind: string, x: number, z: number, yaw: number, minClear: number, d: Dims): boolean => {
    const rad = d.shape === 'cyl' ? d.hx : Math.sqrt(d.hx * d.hx + d.hz * d.hz);
    if (Math.abs(x) > E - rad || Math.abs(z) > E - rad) return false;
    if (inWater(x, z, rad + (kind === 'ferry' ? -40 : 2)) !== (kind === 'ferry')) return false;
    const reach = rad > 25 ? 5 : 3;
    if (clearance(x, z, reach) < rad + minClear) return false;
    if (!free(x, z, rad + 1)) return false;
    let y = hAt(x, z);
    if (BIG.has(kind) || d.shape === 'box') {
      let lo = 1e9, hi = -1e9;
      for (const [ox, oz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const hh = hAt(x + ox * rad * 0.7, z + oz * rad * 0.7);
        lo = Math.min(lo, hh); hi = Math.max(hi, hh);
      }
      if (hi - lo > Math.max(3.5, rad * 0.25)) return false;
      y = lo;
    }
    if (kind === 'ferry' || kind === 'boat') y = terrain.waterLevel;
    placed.push({ x, z, rad });
    props.push({ kind, x, z, y, yaw, hx: d.hx, hy: d.hy, hz: d.hz, variant: Math.floor(r() * 1000), solid: d.solid, shape: d.shape });
    return true;
  };

  // 1) frontage: buildings/things facing the road
  const fr = kit.frontage;
  const stepS = Math.max(1, Math.round(fr.spacing / 2));
  for (let i = 0; i < samples.length; i += stepS) {
    const sm = samples[i];
    if (sm.gap || sm.lift > 0.5) continue;
    for (const side of [-1, 1]) {
      if (r() > fr.chance) continue;
      const kind = pick(r, fr.kinds);
      const d = propDims(kind, r);
      const depth = d.shape === 'cyl' ? d.hx : d.hz;
      const setback = sm.w / 2 + fr.setback[0] + r() * (fr.setback[1] - fr.setback[0]) + depth;
      const cx = sm.x + sm.rx * side * setback + sm.fx * (r() - 0.5) * 3;
      const cz = sm.z + sm.rz * side * setback + sm.fz * (r() - 0.5) * 3;
      const yaw = datan2(-side * sm.rx, -side * sm.rz);
      tryPlace(kind, cx, cz, yaw, BIG.has(kind) ? 4 : 1.5, d);
    }
  }

  // 2) landmarks near the course
  for (const kind of kit.landmarks) {
    const k = kind === 'tower' ? 'tower:control' : kind;
    const d = propDims(k, r);
    const rad = d.shape === 'cyl' ? d.hx : Math.sqrt(d.hx * d.hx + d.hz * d.hz);
    for (let tries = 0; tries < 40; tries++) {
      const sm = samples[Math.floor(r() * samples.length)];
      const side = r() < 0.5 ? -1 : 1;
      const off = sm.w / 2 + rad + 10 + r() * 30;
      const x = sm.x + sm.rx * side * off, z = sm.z + sm.rz * side * off;
      if (tryPlace(k, x, z, datan2(-side * sm.rx, -side * sm.rz), 8, d)) break;
    }
  }

  // 3) roadside small props
  const rs = kit.roadside;
  const rsStep = Math.max(1, Math.round(rs.spacing / 2));
  for (let i = 0; i < samples.length; i += rsStep) {
    const sm = samples[i];
    if (sm.gap || sm.lift > 0.3) continue;
    const side = (i / rsStep) % 2 === 0 ? 1 : -1;
    const kind = pick(r, rs.kinds);
    const d = propDims(kind, r);
    const t = sm.w / 2 + 1.4 + r() * 1.2;
    const x = sm.x + sm.rx * side * t, z = sm.z + sm.rz * side * t;
    if (Math.abs(x) > E || Math.abs(z) > E || inWater(x, z, 1)) continue;
    props.push({ kind, x, z, y: hAt(x, z), yaw: datan2(-side * sm.rx, -side * sm.rz), hx: d.hx, hy: d.hy, hz: d.hz, variant: Math.floor(r() * 1000), solid: false, shape: d.shape });
  }

  // 4) scatter across the map
  const sc = kit.scatter;
  for (let k = 0; k < sc.count * 2 && props.length < 2600; k++) {
    const kind = pick(r, sc.kinds);
    const d = propDims(kind, r);
    const x = (r() * 2 - 1) * E, z = (r() * 2 - 1) * E;
    tryPlace(kind, x, z, r() * 6.283, sc.minClear, d);
  }
  return props;
}

/** Height of the road surface at a sample, offset sideways by `lat` metres (+ = right). */
export function roadY(sm: Sample, lat: number): number {
  return sm.y - dsin(sm.bank) * lat;
}

export function edgePoints(sm: Sample): { lx: number; ly: number; lz: number; rx: number; ry: number; rz: number } {
  const hw = sm.w / 2;
  const c = dcos(sm.bank) * hw;
  const s = dsin(sm.bank) * hw;
  return {
    lx: sm.x - sm.rx * c, ly: sm.y + s, lz: sm.z - sm.rz * c,
    rx: sm.x + sm.rx * c, ry: sm.y - s, rz: sm.z + sm.rz * c,
  };
}
