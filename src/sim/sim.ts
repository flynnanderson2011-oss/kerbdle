/**
 * KERBDLE deterministic race simulation.
 *
 * Rules that keep it deterministic (replays, ghosts, anti-cheat and the video
 * renderer all rely on these):
 *  - fixed 120 Hz step, never reads frame rate or wall-clock time
 *  - bodies/colliders created in the same order every time
 *  - no Math.random / Math.sin etc. — only dmath.ts
 *  - each attempt starts from the same world snapshot
 *
 * The same code runs in the browser and in Node (the run validator).
 */
import RAPIER from '@dimforge/rapier3d-deterministic-compat';
import { approach, clamp, datan2, dcos, dsin, fnv1a, lerp } from './dmath';
import { DEFAULT_HANDLING, type Handling } from './handling.config';
import { type InputFrame, ZERO_INPUT } from './input';
import { buildTrackGeometry, edgePoints, type TrackDef, type TrackGeometry } from './track';
import { terrainIndices } from './terrain';

export const TICK_RATE = 120;
export const DT = 1 / TICK_RATE;
export const COUNTDOWN_TICKS = 3 * TICK_RATE;

/** Wheel mount points in chassis space: front-left, front-right, rear-left, rear-right (car faces +z, left = +x). */
export const WHEEL_POS: V3[] = [
  { x: 0.8, y: -0.12, z: 1.28 }, { x: -0.8, y: -0.12, z: 1.28 },
  { x: 0.8, y: -0.12, z: -1.22 }, { x: -0.8, y: -0.12, z: -1.22 },
];

type R = typeof RAPIER;
let rapierReady: Promise<R> | null = null;
export function initRapier(): Promise<R> {
  if (!rapierReady) rapierReady = RAPIER.init().then(() => RAPIER);
  return rapierReady;
}

export function physicsVersion(h: Handling): string {
  return `rapier-${RAPIER.version()}+h${fnv1a(JSON.stringify(h))}`;
}

type Surface = 'road' | 'grass' | 'wall' | 'water';

export interface V3 { x: number; y: number; z: number }
export interface Q4 { x: number; y: number; z: number; w: number }

export type SimEvent =
  | { type: 'countdown'; n: number }
  | { type: 'go' }
  | { type: 'checkpoint'; index: number; time: number; clean: boolean }
  | { type: 'finish'; time: number; clean: boolean }
  | { type: 'land'; impact: number }
  | { type: 'wall'; impact: number }
  | { type: 'boost' }
  | { type: 'respawn'; fell: boolean };

export interface SavedCarState {
  p: V3; q: Q4; v: V3; w: V3; steer: number;
}

export interface WheelView {
  /** suspension length (m) */
  susp: number;
  steer: number;
  rot: number;
  contact: boolean;
}

export function rotate(q: Q4, v: V3): V3 {
  // v' = q * v * q^-1 (pure arithmetic)
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  };
}
const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;
const add = (a: V3, b: V3, k = 1): V3 => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });
const scale = (a: V3, k: number): V3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

function yawQuat(fx: number, fz: number): Q4 {
  const yaw = datan2(fx, fz);
  return { x: 0, y: dsin(yaw / 2), z: 0, w: dcos(yaw / 2) };
}

export class Sim {
  readonly R: R;
  readonly track: TrackGeometry;
  readonly h: Handling;
  readonly version: string;

  world!: RAPIER.World;
  private snapshot!: Uint8Array;
  private bodyHandle = -1;
  private chassisHandle = -1;
  private vehicle!: RAPIER.DynamicRayCastVehicleController;
  private surfaces = new Map<number, Surface>();
  private obstacleHandles: number[] = [];
  /** nearest centreline sample to the car (for hazards / gates) */
  trackIdx = 0;
  surfaceName: string = 'asphalt';

  // ── run state ──
  tick = 0;
  raceTick = 0;
  phase: 'countdown' | 'racing' | 'finished' = 'countdown';
  nextGate = 1;
  penalty = 0;
  practice = false;
  finishTime = 0;
  /** cumulative time at each gate passed (index 0 = checkpoint 1) */
  splits: number[] = [];
  cleanSectors: boolean[] = [];
  private sectorClean = true;
  private cpState: SavedCarState | null = null;
  steerAngle = 0;
  grounded = 0;
  drifting = false;
  surfaceGrass = 0;
  touchingWall = false;
  private airTicks = 0;
  private flipTicks = 0;
  private boostTimer = 0;
  private onBoost = false;
  private prevVy = 0;
  private prevGateD = 0;
  events: SimEvent[] = [];
  wallContacts = 0;

  static async create(def: TrackDef, h: Handling = DEFAULT_HANDLING): Promise<Sim> {
    const R = await initRapier();
    return new Sim(R, def, h);
  }

  private constructor(R: R, def: TrackDef, h: Handling) {
    this.R = R;
    this.h = { ...h };
    this.version = physicsVersion(this.h);
    this.track = buildTrackGeometry(def);
    this.buildWorld();
    this.snapshot = this.world.takeSnapshot();
    this.reset();
  }

  // ───────────────────────────────── world building ─────────────────────
  private buildWorld() {
    const { R, h, track } = this;
    const world = new R.World({ x: 0, y: -h.gravity * (track.def.mutator === 'lowgrav' ? h.lowGravity : 1), z: 0 });
    world.timestep = DT;
    this.world = world;
    const def = track.def;
    const S = track.samples;

    // 1. road surface (trimesh)
    const verts: number[] = [];
    const idx: number[] = [];
    for (const sm of S) {
      const e = edgePoints(sm);
      verts.push(e.lx, e.ly + 0.02, e.lz, e.rx, e.ry + 0.02, e.rz);
    }
    for (let i = 0; i < S.length - 1; i++) {
      if (S[i].gap) continue;
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
    const road = world.createCollider(
      R.ColliderDesc.trimesh(new Float32Array(verts), new Uint32Array(idx), R.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED).setFriction(0.8),
    );
    this.surfaces.set(road.handle, 'road');
    // side routes (alleys, park paths)
    for (const B of track.branches) {
      const bv: number[] = [], bi: number[] = [];
      for (const sm of B) { const e = edgePoints(sm); bv.push(e.lx, e.ly + 0.02, e.lz, e.rx, e.ry + 0.02, e.rz); }
      for (let i = 0; i < B.length - 1; i++) { const a = i * 2; bi.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      const bc = world.createCollider(R.ColliderDesc.trimesh(new Float32Array(bv), new Uint32Array(bi), R.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED).setFriction(0.8));
      this.surfaces.set(bc.handle, 'road');
    }

    // 2. sides of raised road sections + gap end caps (count as walls)
    const sv: number[] = [];
    const si: number[] = [];
    const quad = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, bottom: number) => {
      const base = sv.length / 3;
      sv.push(ax, ay, az, bx, by, bz, ax, bottom, az, bx, bottom, bz);
      si.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    };
    for (let i = 0; i < S.length - 1; i++) {
      if (S[i].gap) continue;
      const e0 = edgePoints(S[i]), e1 = edgePoints(S[i + 1]);
      if (S[i].lift > 0.05 || S[i + 1].lift > 0.05) {
        const bottom = Math.min(S[i].y - S[i].lift, S[i + 1].y - S[i + 1].lift) - 0.5;
        quad(e0.lx, e0.ly, e0.lz, e1.lx, e1.ly, e1.lz, bottom);
        quad(e0.rx, e0.ry, e0.rz, e1.rx, e1.ry, e1.rz, bottom);
      }
    }
    for (let i = 1; i < S.length - 1; i++) {
      // end caps where road meets a gap
      if (S[i].gap && !S[i - 1].gap) { const e = edgePoints(S[i]); quad(e.lx, e.ly, e.lz, e.rx, e.ry, e.rz, track.killY - 4); }
      if (!S[i].gap && S[i - 1].gap) { const e = edgePoints(S[i]); quad(e.lx, e.ly, e.lz, e.rx, e.ry, e.rz, track.killY - 4); }
    }
    if (si.length) {
      const sides = world.createCollider(
        R.ColliderDesc.trimesh(new Float32Array(sv), new Uint32Array(si)).setFriction(h.wallFriction).setRestitution(0),
      );
      this.surfaces.set(sides.handle, 'wall');
    }

    // 3. ground: one terrain mesh (hills, creek banks, verges)
    {
      const t = track.terrain;
      const tv = new Float32Array(t.n * t.n * 3);
      for (let j = 0; j < t.n; j++)
        for (let i = 0; i < t.n; i++) {
          const k = (j * t.n + i) * 3;
          tv[k] = t.origin + i * t.cell;
          tv[k + 1] = t.heights[j * t.n + i];
          tv[k + 2] = t.origin + j * t.cell;
        }
      const ground = world.createCollider(
        R.ColliderDesc.trimesh(tv, terrainIndices(t.n), R.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED).setFriction(0.8),
      );
      this.surfaces.set(ground.handle, 'grass');
    }
    const E = def.extent;
    // map boundary
    for (const [x, z, hx, hz] of [[0, E, E, 1], [0, -E, E, 1], [E, 0, 1, E], [-E, 0, 1, E]]) {
      const c = world.createCollider(R.ColliderDesc.cuboid(hx, 80, hz).setTranslation(x, 0, z).setFriction(h.wallFriction));
      this.surfaces.set(c.handle, 'wall');
    }

    // 4. kerb walls along the course: one continuous trimesh per run, so
    //    there are no box corners at the joins for the car to snag on
    const wv: number[] = [];
    const wi: number[] = [];
    for (const side of [-1, 1] as const) {
      let runStart = -1;
      const flush = (from: number, to: number) => {
        if (to - from < 1) return;
        const base = wv.length / 3;
        for (let i = from; i <= to; i++) {
          const sm = S[i];
          const e = edgePoints(sm);
          const x = side < 0 ? e.lx : e.rx, y = side < 0 ? e.ly : e.ry, z = side < 0 ? e.lz : e.rz;
          const ox = sm.rx * side * 0.6, oz = sm.rz * side * 0.6;
          wv.push(x, y - 0.3, z, x, y + 1.1, z, x + ox, y + 1.1, z + oz, x + ox, y - 0.3, z + oz);
        }
        const n = to - from;
        for (let k = 0; k < n; k++) {
          const a = base + k * 4, b = a + 4;
          for (let f = 0; f < 3; f++) wi.push(a + f, b + f, a + f + 1, a + f + 1, b + f, b + f + 1);
        }
        const end = base + n * 4;
        wi.push(base, base + 1, base + 2, base, base + 2, base + 3, end, end + 2, end + 1, end, end + 3, end + 2);
      };
      for (let i = 0; i < S.length; i++) {
        const on = i < S.length - 1 && !S[i].gap && (side < 0 ? S[i].wallL : S[i].wallR);
        if (on && runStart < 0) runStart = i;
        if (!on && runStart >= 0) { flush(runStart, i); runStart = -1; }
      }
    }
    if (wi.length) {
      const walls = world.createCollider(
        R.ColliderDesc.trimesh(new Float32Array(wv), new Uint32Array(wi), R.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED)
          .setFriction(h.wallFriction)
          .setRestitution(0),
      );
      this.surfaces.set(walls.handle, 'wall');
    }

    // 5. solid scenery props (box: hy = half height; cyl: hx = radius, hy = full height)
    for (const p of track.props) {
      if (!p.solid) continue;
      let desc: RAPIER.ColliderDesc;
      if (p.shape === 'cyl') desc = R.ColliderDesc.cylinder(p.hy / 2 + 1, p.hx).setTranslation(p.x, p.y + p.hy / 2 - 1, p.z);
      else desc = R.ColliderDesc.cuboid(p.hx, p.hy + 1.5, p.hz).setTranslation(p.x, p.y + p.hy - 1.5, p.z).setRotation({ x: 0, y: dsin(p.yaw / 2), z: 0, w: dcos(p.yaw / 2) });
      const c = world.createCollider(desc.setFriction(h.wallFriction));
      this.surfaces.set(c.handle, 'wall');
    }

    // 5b. moving obstacles (kinematic, driven only by the tick counter)
    this.obstacleHandles = [];
    for (const o of track.obstacles) {
      const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased());
      const he = obstacleHalfExtents(o);
      const c = world.createCollider(R.ColliderDesc.cuboid(he.x, he.y, he.z).setFriction(h.wallFriction).setRestitution(0.2), body);
      this.surfaces.set(c.handle, 'wall');
      const pose = obstaclePose(o, 0);
      body.setTranslation(pose.p, false);
      body.setRotation(pose.q, false);
      this.obstacleHandles.push(body.handle);
    }

    // 6. the car (created last, always in the same order)
    const body = world.createRigidBody(
      R.RigidBodyDesc.dynamic().setCcdEnabled(true).setAngularDamping(0.4).setCanSleep(false),
    );
    const chassis = world.createCollider(
      R.ColliderDesc.cuboid(0.85, 0.32, 1.85)
        .setMassProperties(h.mass, { x: 0, y: h.comHeight, z: 0 }, { x: h.inertiaPitch, y: h.inertiaYaw, z: h.inertiaRoll }, { x: 0, y: 0, z: 0, w: 1 })
        .setFriction(h.wallFriction)
        .setFrictionCombineRule(R.CoefficientCombineRule.Min)
        .setRestitution(h.wallBounce)
        .setRestitutionCombineRule(R.CoefficientCombineRule.Max)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      body,
    );
    this.bodyHandle = body.handle;
    this.chassisHandle = chassis.handle;
  }

  private body(): RAPIER.RigidBody {
    return this.world.getRigidBody(this.bodyHandle);
  }

  private createVehicle() {
    const { h } = this;
    const vc = this.world.createVehicleController(this.body());
    (vc as unknown as { setIndexForwardAxis: number }).setIndexForwardAxis = 2;
    WHEEL_POS.forEach((p, i) => {
      vc.addWheel(p, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, h.suspensionRest, h.wheelRadius);
      vc.setWheelSuspensionStiffness(i, h.suspensionStiffness);
      vc.setWheelSuspensionCompression(i, h.suspensionCompression);
      vc.setWheelSuspensionRelaxation(i, h.suspensionRelaxation);
      vc.setWheelMaxSuspensionTravel(i, h.suspensionTravel);
      vc.setWheelMaxSuspensionForce(i, 1e6);
      vc.setWheelFrictionSlip(i, h.tyreFriction);
      vc.setWheelSideFrictionStiffness(i, h.tyreSideStiffness);
    });
    this.vehicle = vc;
  }

  // ───────────────────────────────── attempt control ────────────────────
  /** F — full restart. Restores the pristine world snapshot. Takes a few ms. */
  reset() {
    if (this.world) this.world.free();
    this.world = this.R.World.restoreSnapshot(this.snapshot);
    this.world.timestep = DT;
    this.createVehicle();
    const g0 = this.track.gates[0];
    const S = this.track.samples;
    const spawnS = Math.max(0, g0.s - 5);
    const sm = S[Math.round(spawnS / 2)];
    const b = this.body();
    b.setTranslation({ x: sm.x, y: sm.y + 1.0, z: sm.z }, true);
    b.setRotation(yawQuat(g0.fx, g0.fz), true);
    b.setLinvel({ x: 0, y: 0, z: 0 }, true);
    b.setAngvel({ x: 0, y: 0, z: 0 }, true);

    this.tick = 0;
    this.raceTick = 0;
    this.phase = 'countdown';
    this.nextGate = 1;
    this.penalty = 0;
    this.practice = false;
    this.finishTime = 0;
    this.splits = [];
    this.cleanSectors = [];
    this.sectorClean = true;
    this.cpState = null;
    this.steerAngle = 0;
    this.grounded = 0;
    this.drifting = false;
    this.airTicks = 0;
    this.flipTicks = 0;
    this.boostTimer = 0;
    this.onBoost = false;
    this.prevVy = 0;
    this.prevGateD = this.gateDist(1);
    this.events = [];
    this.wallContacts = 0;
    this.trackIdx = Math.round(spawnS / 2);
  }

  /** R — checkpoint restart. Makes the run practice-only. */
  checkpointRestart() {
    if (this.phase !== 'racing') return;
    this.practice = true;
    this.respawn(false);
  }

  private saveCar(): SavedCarState {
    const b = this.body();
    const t = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel();
    return { p: { x: t.x, y: t.y, z: t.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w }, v: { x: v.x, y: v.y, z: v.z }, w: { x: w.x, y: w.y, z: w.z }, steer: this.steerAngle };
  }

  private respawn(fell: boolean) {
    const b = this.body();
    let st = this.cpState;
    if (!st) {
      // before the first checkpoint: back to the start line, standing still
      const g = this.track.gates[0];
      st = { p: { x: g.x, y: g.y + 1, z: g.z }, q: yawQuat(g.fx, g.fz), v: { x: 0, y: 0, z: 0 }, w: { x: 0, y: 0, z: 0 }, steer: 0 };
    }
    b.setTranslation(st.p, true);
    b.setRotation(st.q, true);
    b.setLinvel(st.v, true);
    b.setAngvel(st.w, true);
    this.steerAngle = st.steer;
    if (fell) this.penalty += this.h.fallPenalty;
    this.trackIdx = Math.round(this.track.gates[Math.max(0, this.nextGate - 1)].s / 2);
    this.flipTicks = 0;
    this.airTicks = 0;
    this.boostTimer = 0;
    this.prevGateD = this.gateDist(this.nextGate);
    this.events.push({ type: 'respawn', fell });
  }

  get raceTime(): number {
    if (this.phase === 'finished') return this.finishTime;
    return this.raceTick / TICK_RATE + this.penalty;
  }

  private gateDist(i: number): number {
    const g = this.track.gates[Math.min(i, this.track.gates.length - 1)];
    const p = this.body().translation();
    return (p.x - g.x) * g.fx + (p.z - g.z) * g.fz;
  }

  // ───────────────────────────────── the step ───────────────────────────
  step(input: InputFrame) {
    const { h } = this;
    this.events.length = 0;
    const racing = this.phase === 'racing';
    const inp = racing ? input : this.phase === 'finished' ? { ...ZERO_INPUT, brake: 40 } : ZERO_INPUT;
    const steerIn = inp.steer / 100;
    const thr = inp.throttle / 100;
    const brk = inp.brake / 100;
    const drift = inp.drift === 1;

    if (this.phase === 'countdown') {
      if (this.tick % TICK_RATE === 0) this.events.push({ type: 'countdown', n: 3 - this.tick / TICK_RATE });
    }

    const b = this.body();
    const q = b.rotation();
    const fwd = rotate(q, { x: 0, y: 0, z: 1 });
    const up = rotate(q, { x: 0, y: 1, z: 0 });
    const right = rotate(q, { x: -1, y: 0, z: 0 });
    let v: V3 = { ...b.linvel() };
    let w: V3 = { ...b.angvel() };
    const speedFwd = dot(v, fwd);
    const speedRatio = clamp(Math.abs(speedFwd) / h.topSpeed, 0, 1);

    // ── steering (front wheels) ──
    const maxSteer = lerp(h.steerAngleLow, h.steerAngleHigh, speedRatio);
    const target = steerIn * maxSteer;
    const returning = steerIn === 0 || (target > 0) !== (this.steerAngle > 0);
    this.steerAngle = approach(this.steerAngle, target, (returning ? h.steerReturnRate : h.steerRate) * DT);
    const vc = this.vehicle;
    vc.setWheelSteering(0, -this.steerAngle);
    vc.setWheelSteering(1, -this.steerAngle);
    for (let i = 0; i < 4; i++) {
      vc.setWheelEngineForce(i, 0);
      vc.setWheelBrake(i, 0);
    }
    vc.updateVehicle(DT);

    // ── what are the wheels touching? ──
    this.updateTrackIdx();
    const roadGS = this.roadGrip();
    let contacts = 0;
    let gripSum = 0, speedSum = 0, grass = 0;
    for (let i = 0; i < 4; i++) {
      if (!vc.wheelIsInContact(i)) continue;
      contacts++;
      const g = vc.wheelGroundObject(i);
      const s = g ? this.surfaces.get(g.handle) : undefined;
      if (s === 'grass' || s === 'water') { grass++; gripSum += h.gripGrass; speedSum += h.grassSpeed; }
      else { gripSum += roadGS.grip; speedSum += roadGS.speed; }
    }
    const wasAirTicks = this.airTicks;
    this.grounded = contacts;
    this.surfaceGrass = contacts ? grass / contacts : 0;
    const rainK = this.track.def.mutator === 'rain' ? h.rainGrip : 1;
    let gripMul = (contacts ? gripSum / contacts : 1) * rainK;
    const speedMul = contacts ? speedSum / contacts : 1;
    if (this.touchingWall) gripMul *= 0.15;
    const groundK = contacts / 4;
    this.drifting = drift && contacts > 0 && Math.abs(speedFwd) > 6;

    // velocities after the raycast vehicle applied its impulses
    v = { ...b.linvel() };
    w = { ...b.angvel() };

    if (contacts > 0) {
      this.airTicks = 0;
      // ── engine / brakes (arcade: direct acceleration along the nose) ──
      const sf = dot(v, fwd);
      const cap = h.topSpeed * speedMul * (this.boostTimer > 0 ? h.boostOverspeed : 1);
      let a = 0;
      if (brk > 0 && sf > 0.5) a = -h.brakeDecel * brk;
      else if (brk > 0) {
        const r = Math.max(0, -sf) / h.reverseSpeed;
        a = -h.reverseAccel * brk * Math.max(0, 1 - r);
      } else if (thr > 0) {
        if (sf < -0.5) a = h.brakeDecel * thr;
        else {
          const r = clamp(Math.max(0, sf) / cap, 0, 1.5);
          // power curve without Math.pow: 1 - r^curve approximated via repeated multiply on integer part + lerp
          a = h.accel * thr * (1 - powCurve(r, h.accelCurve));
          if (sf > cap) a = -h.coastDecel * 2;
        }
      } else if (Math.abs(sf) > 0.3) a = -h.coastDecel * (sf > 0 ? 1 : -1);
      if (sf > cap && a > -h.coastDecel) a = -h.coastDecel * 2;
      v = add(v, fwd, a * DT * groundK);

      // ── lateral grip (removes sideways slide, part of it becomes forward speed) ──
      const lat = dot(v, right);
      const grip = (this.drifting ? h.driftGrip : h.lateralGrip) * gripMul;
      const keep = Math.max(0, 1 - grip * DT);
      const removed = lat * (1 - keep);
      v = add(v, right, -removed * groundK);
      // ── body roll: cornering load acts at the road, below the centre of mass,
      //    so turning hard at speed leans the car out and can tip it over ──
      {
        const aLat = dot(w, up) * dot(v, fwd); // centripetal acceleration (m/s²)
        const over = Math.max(0, Math.abs(aLat) - h.rollThreshold) * (aLat >= 0 ? 1 : -1);
        w = add(w, fwd, (aLat * h.rollHeight * 0.02 + over * h.rollHeight) * groundK * DT * (h.mass / h.inertiaRoll));
      }
      const sfNow = dot(v, fwd);
      v = add(v, fwd, Math.abs(removed) * 0.5 * groundK * (sfNow >= 0 ? 1 : -1));
      if (this.drifting) v = scale(v, 1 - (1 - h.driftSpeedKeep) * DT);

      // ── yaw assist (the arcade "it just turns" feel) ──
      const sfAbs = Math.abs(sfNow);
      const dir = sfNow >= 0 ? 1 : -1;
      const yawTarget =
        -steerIn * h.yawRateMax * (1 - h.yawRateHighSpeedCut * speedRatio) * (this.drifting ? h.driftYawBoost : 1) * clamp(sfAbs / 5, 0, 1) * dir;
      const wUp = dot(w, up);
      const k = Math.min(1, h.yawAssist * gripMul * DT) * groundK * (up.y > 0.7 ? 1 : 0);
      w = add(w, up, (yawTarget - wUp) * k);

      // ── wall glance: swing the nose to follow the wall instead of grinding into it ──
      if (this.touchingWall) {
        const vf = { x: v.x, y: 0, z: v.z };
        const vl = Math.sqrt(vf.x * vf.x + vf.z * vf.z);
        if (vl > 4) {
          const ff = { x: fwd.x, y: 0, z: fwd.z };
          const cy = ff.z * vf.x - ff.x * vf.z;
          const dp = ff.x * vf.x + ff.z * vf.z;
          let diff = datan2(cy, dp);
          if (dp < 0) diff = 0; // going backwards off a head-on hit: leave it
          w = add(w, up, (diff * h.wallAlign - dot(w, up)) * Math.min(1, 10 * DT));
        }
      }

      // ── downforce ──
      v = add(v, up, -h.downforce * sfNow * sfNow * DT * groundK);
    } else {
      this.airTicks++;
      // ── air control ──
      const wy = w.y;
      w.y = wy + (-steerIn * h.airYawRate - wy) * Math.min(1, 4 * DT);
      const wP = dot(w, right);
      const pitchTarget = (brk - thr) * h.airPitchRate;
      if (thr > 0 || brk > 0) w = add(w, right, (pitchTarget - wP) * Math.min(1, 4 * DT));
      // self-level: rotate chassis up toward world up (roll fully, pitch gently)
      const c = cross(up, { x: 0, y: 1, z: 0 });
      const rollPart = dot(c, fwd);
      const pitchPart = dot(c, right);
      w = add(w, fwd, rollPart * h.airLevel * DT * 8);
      if (thr === 0 && brk === 0) w = add(w, right, pitchPart * h.airLevel * DT * 3);
    }
    // anti-roll bar: resists lean while the wheels are down (stops working once it's tipping past ~35°)
    if (contacts > 0) {
      const c = cross(up, { x: 0, y: 1, z: 0 });
      const roll = dot(c, fwd);
      if (up.y > 0.82) w = add(w, fwd, roll * h.antiRoll * DT * 8);
    }
    // air drag
    v = scale(v, 1 - h.airDrag * DT);

    if (this.phase === 'countdown') {
      v = { x: 0, y: Math.min(v.y, 0), z: 0 };
      w = { x: 0, y: 0, z: 0 };
      this.steerAngle = 0;
    }
    if (this.touchingWall) v = scale(v, 1 - h.wallScrape * DT);
    b.setLinvel(v, true);
    b.setAngvel(w, true);

    // ── moving obstacles ──
    for (let i = 0; i < this.obstacleHandles.length; i++) {
      const ob = this.world.getRigidBody(this.obstacleHandles[i]);
      const pose = obstaclePose(this.track.obstacles[i], this.tick + 1);
      ob.setNextKinematicTranslation(pose.p);
      ob.setNextKinematicRotation(pose.q);
    }

    // ── physics step ──
    this.world.step();

    // ── post-step: landing, walls, boost, gates, falling ──
    const vAfter = b.linvel();
    if (contacts > 0 && wasAirTicks > 10) this.events.push({ type: 'land', impact: Math.max(0, -this.prevVy) });
    this.prevVy = vAfter.y;

    const chassis = this.world.getCollider(this.chassisHandle);
    let wall = false;
    this.world.contactPairsWith(chassis, (other) => {
      if (this.surfaces.get(other.handle) !== 'wall') return;
      this.world.contactPair(chassis, other, (m) => {
        if (m.numContacts() > 0) wall = true;
      });
    });
    if (wall && !this.touchingWall) {
      const n = Math.sqrt(vAfter.x * vAfter.x + vAfter.z * vAfter.z);
      this.events.push({ type: 'wall', impact: n });
      this.wallContacts++;
    }
    this.touchingWall = wall;
    if (wall && racing) this.sectorClean = false;

    const p = b.translation();
    // boost pads
    let onPad = false;
    for (const pad of this.track.boosts) {
      const dx = p.x - pad.x, dz = p.z - pad.z;
      const along = dx * pad.fx + dz * pad.fz;
      const side = dx * -pad.fz + dz * pad.fx;
      if (along > -1 && along < pad.length && Math.abs(side) < pad.width / 2 + 0.8 && p.y - pad.y < 1.6) onPad = true;
    }
    if (onPad && !this.onBoost && racing) {
      const f2 = rotate(b.rotation(), { x: 0, y: 0, z: 1 });
      const nv = add(b.linvel(), { x: f2.x, y: 0, z: f2.z }, h.boostKick);
      b.setLinvel(nv, true);
      this.boostTimer = TICK_RATE * 1.6;
      this.events.push({ type: 'boost' });
    }
    this.onBoost = onPad;
    if (this.boostTimer > 0) this.boostTimer--;

    if (racing) {
      this.raceTick++;
      const gates = this.track.gates;
      const g = gates[this.nextGate];
      const d = this.gateDist(this.nextGate);
      const lat = Math.abs((p.x - g.x) * -g.fz + (p.z - g.z) * g.fx);
      if (this.prevGateD < 0 && d >= 0 && lat < g.halfWidth + 1.5) {
        const frac = this.prevGateD / (this.prevGateD - d);
        const time = (this.raceTick - 1 + frac) / TICK_RATE + this.penalty;
        const t = Math.round(time * 1000) / 1000;
        this.splits.push(t);
        this.cleanSectors.push(this.sectorClean);
        const clean = this.sectorClean;
        this.sectorClean = true;
        if (this.nextGate === gates.length - 1) {
          this.phase = 'finished';
          this.finishTime = t;
          this.events.push({ type: 'finish', time: t, clean });
        } else {
          this.events.push({ type: 'checkpoint', index: this.nextGate, time: t, clean });
          this.cpState = this.saveCar();
          this.nextGate++;
        }
        this.prevGateD = this.gateDist(this.nextGate);
      } else this.prevGateD = d;

      // falling off / stuck upside down
      const upNow = rotate(b.rotation(), { x: 0, y: 1, z: 0 });
      if (upNow.y < 0.2 && contacts === 0) this.flipTicks++;
      else if (upNow.y < 0.2 && Math.abs(dot(b.linvel(), fwd)) < 1) this.flipTicks++;
      else this.flipTicks = 0;
      const E = this.track.def.extent;
      if (p.y < this.track.killY || this.flipTicks > TICK_RATE * 1.5 || Math.abs(p.x) > E || Math.abs(p.z) > E) this.respawn(true);
    }

    this.tick++;
    if (this.phase === 'countdown' && this.tick >= COUNTDOWN_TICKS) {
      this.phase = 'racing';
      this.raceTick = 0;
      this.prevGateD = this.gateDist(1);
      this.events.push({ type: 'go' });
    }
  }

  /** Follow the car along the centreline (local search, deterministic). */
  private updateTrackIdx() {
    const S = this.track.samples;
    const p = this.body().translation();
    let best = this.trackIdx, bestD = 1e18;
    for (let i = Math.max(0, this.trackIdx - 20); i < Math.min(S.length, this.trackIdx + 30); i++) {
      const dx = S[i].x - p.x, dz = S[i].z - p.z;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = i; }
    }
    this.trackIdx = best;
  }

  /** Grip/speed of the road under the car: road type × any hazard patch. */
  private roadGrip(): { grip: number; speed: number } {
    const h = this.h;
    const rt = this.track.roadType;
    let grip = rt === 'dirt' || rt === 'redDirt' ? h.gripDirt : rt === 'snow' ? h.gripSnow : 1;
    let speed = rt === 'dirt' || rt === 'redDirt' ? 0.95 : 1;
    let name: string = rt;
    const s = this.track.samples[this.trackIdx].s;
    for (const z of this.track.hazards) {
      if (s < z.s0 || s > z.s1) continue;
      name = z.type;
      if (z.type === 'sand') { grip *= h.gripSand; speed *= h.speedSand; }
      else if (z.type === 'gravel') { grip *= h.gripGravel; speed *= h.speedGravel; }
      else if (z.type === 'wet') grip *= h.gripWet;
      else if (z.type === 'puddle') { grip *= h.gripPuddle; speed *= h.speedPuddle; }
      else if (z.type === 'ice') grip *= h.gripIce;
      else if (z.type === 'dirt') { grip *= h.gripDirt; speed *= 0.95; }
    }
    this.surfaceName = name;
    return { grip, speed };
  }

  obstaclePoses(): { p: V3; q: Q4 }[] {
    return this.obstacleHandles.map((hd) => {
      const b = this.world.getRigidBody(hd);
      const t = b.translation(), q = b.rotation();
      return { p: { x: t.x, y: t.y, z: t.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w } };
    });
  }

  // ───────────────────────────────── views for renderer / tests ─────────
  carPose(): { p: V3; q: Q4 } {
    const b = this.body();
    const t = b.translation(), q = b.rotation();
    return { p: { x: t.x, y: t.y, z: t.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w } };
  }

  velocity(): V3 {
    const v = this.body().linvel();
    return { x: v.x, y: v.y, z: v.z };
  }

  speed(): number {
    const v = this.body().linvel();
    return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  }

  forwardSpeed(): number {
    const b = this.body();
    return dot(b.linvel(), rotate(b.rotation(), { x: 0, y: 0, z: 1 }));
  }

  wheels(): WheelView[] {
    const vc = this.vehicle;
    const out: WheelView[] = [];
    for (let i = 0; i < 4; i++) {
      out.push({
        susp: vc.wheelSuspensionLength(i) ?? this.h.suspensionRest,
        steer: vc.wheelSteering(i) ?? 0,
        rot: vc.wheelRotation(i) ?? 0,
        contact: vc.wheelIsInContact(i),
      });
    }
    return out;
  }

  /** Bit-exact fingerprint of the car state — used by determinism tests. */
  digest(): string {
    const b = this.body();
    const t = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel();
    const f = new Float64Array([t.x, t.y, t.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z, w.x, w.y, w.z, this.raceTick, this.penalty, this.steerAngle]);
    const u = new Uint8Array(f.buffer);
    let s = '';
    for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
    return fnv1a(s) + fnv1a(s.split('').reverse().join(''));
  }

  free() {
    this.world.free();
  }
}

/** r^curve for r in [0, 1.5] without Math.pow (deterministic): exp(curve*ln r) via series. */
export function powCurve(r: number, curve: number): number {
  if (r <= 0) return 0;
  // ln(r) via atanh series: ln r = 2*atanh((r-1)/(r+1))
  const y = (r - 1) / (r + 1);
  const y2 = y * y;
  let s = 0, t = y;
  for (let n = 1; n < 40; n += 2) { s += t / n; t *= y2; }
  const x = 2 * s * curve;
  // exp(x) via range reduction by 2^k and Taylor
  let k = 0;
  let xr = x;
  while (xr > 0.5) { xr /= 2; k++; }
  while (xr < -0.5) { xr /= 2; k++; }
  let e = 1, term = 1;
  for (let n = 1; n < 18; n++) { term *= xr / n; e += term; }
  for (let i = 0; i < k; i++) e *= e;
  return e;
}

// ─────────────────────────────────── moving obstacles ─────────────────────
import type { ObstacleGeo } from './track';

/** Half extents of an obstacle's collider. Local x = across the road (+x = left), z = along it. */
export function obstacleHalfExtents(o: ObstacleGeo): V3 {
  switch (o.type) {
    case 'boomGate': return { x: (o.w + 1.2) / 2, y: 0.12, z: 0.12 };
    case 'slidingGate': return { x: o.w / 2 + 0.3, y: 0.9, z: 0.1 };
    case 'train': return { x: 34, y: 2, z: 1.6 };
    case 'swingSign': return { x: 1.1, y: 0.7, z: 0.08 };
  }
}

function qMul(a: Q4, b: Q4): Q4 {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

/** 0 = fully open, 1 = fully closed, from the tick counter only. */
function closedness(o: ObstacleGeo, tick: number): number {
  const P = Math.max(240, o.periodTicks);
  const t = ((tick + o.phaseTicks) % P) / P;
  if (t < 0.45) return 0;
  if (t < 0.55) return (t - 0.45) / 0.1;
  if (t < 0.85) return 1;
  if (t < 0.95) return 1 - (t - 0.85) / 0.1;
  return 0;
}

export function obstaclePose(o: ObstacleGeo, tick: number): { p: V3; q: Q4 } {
  const qYaw = yawQuat(o.fx, o.fz);
  const local = (lx: number, ly: number, lz: number): V3 => {
    const r = rotate(qYaw, { x: lx, y: ly, z: lz });
    return { x: o.x + r.x, y: o.y + r.y, z: o.z + r.z };
  };
  const hw = o.w / 2;
  const c = closedness(o, tick);
  switch (o.type) {
    case 'boomGate': {
      // pivot on the right-hand kerb; arm swings up out of the way
      const L = o.w + 1.2;
      const th = (1 - c) * 1.45;
      const qr = { x: 0, y: 0, z: dsin(th / 2), w: dcos(th / 2) };
      const px = -(hw + 0.6);
      return { p: local(px + (L / 2) * dcos(th), 1.05 + (L / 2) * dsin(th), 0), q: qMul(qYaw, qr) };
    }
    case 'slidingGate': {
      const x = -(o.w + 1.5) * (1 - c);
      return { p: local(x, 1.0, 0), q: qYaw };
    }
    case 'train': {
      // crosses the road from right to left while "closed", otherwise parked far away
      const P = Math.max(240, o.periodTicks);
      const t = ((tick + o.phaseTicks) % P) / P;
      const u = t < 0.5 ? -1 : (t - 0.5) / 0.5;
      const x = u < 0 ? -400 : -140 + u * 280;
      return { p: local(x, 2.1, 0), q: qYaw };
    }
    case 'swingSign': {
      const P = Math.max(240, o.periodTicks);
      const a = (((tick + o.phaseTicks) % P) / P) * 6.283185307179586;
      return { p: local(dsin(a) * hw * 0.55, 1.25, 0), q: qYaw };
    }
  }
}
