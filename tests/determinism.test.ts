/**
 * Determinism tests: the same inputs must produce exactly the same run.
 *   npm test                 -> quick suite (50 re-runs)
 *   DET_RUNS=1000 npm test   -> full 1,000 re-run soak
 * The cross-machine check (browser vs Node) is scripts/crosscheck.mjs.
 */
import { describe, expect, it } from 'vitest';
import { Bot } from '../src/sim/bot';
import { rng } from '../src/sim/dmath';
import { type InputFrame, packInputs, unpackInputs } from '../src/sim/input';
import { Sim } from '../src/sim/sim';
import { TEST_TRACK } from '../src/sim/tracks/testTrack';
import { dsin, dcos, datan2 } from '../src/sim/dmath';
import { generateTrack } from '../src/sim/generator';

const RUNS = Number(process.env.DET_RUNS ?? 50);

function noisyInputs(seed: number, ticks: number): InputFrame[] {
  const r = rng(seed);
  const out: InputFrame[] = [];
  let cur: InputFrame = { steer: 0, throttle: 100, brake: 0, drift: 0 };
  for (let i = 0; i < ticks; i++) {
    if (r() < 0.05) cur = { steer: Math.round((r() * 2 - 1) * 100), throttle: r() < 0.8 ? 100 : 0, brake: r() < 0.15 ? 100 : 0, drift: r() < 0.1 ? 1 : 0 };
    out.push(cur);
  }
  return out;
}

function run(sim: Sim, inputs: InputFrame[]): { digest: string; time: number; trail: string[] } {
  sim.reset();
  const trail: string[] = [];
  for (let i = 0; i < inputs.length; i++) {
    sim.step(inputs[i]);
    if (i % 600 === 0) trail.push(sim.digest());
  }
  return { digest: sim.digest(), time: sim.raceTime, trail };
}

describe('deterministic maths', () => {
  it('matches Math within tolerance', () => {
    for (let x = -20; x < 20; x += 0.137) {
      expect(Math.abs(dsin(x) - Math.sin(x))).toBeLessThan(1e-9);
      expect(Math.abs(dcos(x) - Math.cos(x))).toBeLessThan(1e-9);
      expect(Math.abs(datan2(x, 3.3 - x) - Math.atan2(x, 3.3 - x))).toBeLessThan(1e-8);
    }
  });
});

describe('physics determinism', () => {
  it('a bot run replays bit-identically from its recorded inputs', async () => {
    const sim = await Sim.create(TEST_TRACK);
    const bot = new Bot(sim);
    const inputs: InputFrame[] = [];
    while (sim.phase !== 'finished' && sim.tick < 120 * 90) {
      const i = bot.input();
      inputs.push(i);
      sim.step(i);
    }
    expect(sim.phase).toBe('finished');
    const liveDigest = sim.digest();
    const liveTime = sim.raceTime;
    // replay through packed bytes, like a stored replay file
    const replay = unpackInputs(packInputs(inputs));
    const r = run(sim, replay);
    expect(r.digest).toBe(liveDigest);
    expect(r.time).toBe(liveTime);
    sim.free();
  }, 60_000);

  it(`${RUNS} re-runs of a chaotic input stream give the same result`, async () => {
    const sim = await Sim.create(TEST_TRACK);
    const inputs = noisyInputs(42, 120 * 20);
    const first = run(sim, inputs);
    for (let k = 1; k < RUNS; k++) {
      const r = run(sim, inputs);
      expect(r.trail).toEqual(first.trail);
      expect(r.digest).toBe(first.digest);
    }
    sim.free();
  }, 600_000);

  it('a fresh Sim instance matches a reused one (F restart is clean)', async () => {
    const inputs = noisyInputs(7, 120 * 12);
    const a = await Sim.create(TEST_TRACK);
    run(a, noisyInputs(99, 500)); // dirty it first
    const ra = run(a, inputs);
    const b = await Sim.create(TEST_TRACK);
    const rb = run(b, inputs);
    expect(ra.digest).toBe(rb.digest);
    a.free(); b.free();
  }, 60_000);

  it('changing a handling value changes the physics version', async () => {
    const a = await Sim.create(TEST_TRACK);
    const b = await Sim.create(TEST_TRACK, { ...a.h, topSpeed: a.h.topSpeed + 1 });
    expect(a.version).not.toBe(b.version);
    a.free(); b.free();
  });
});

describe('generated tracks', () => {
  it('same seed gives the identical track JSON', () => {
    const a = JSON.stringify(generateTrack(4242, { location: 'station' }));
    const b = JSON.stringify(generateTrack(4242, { location: 'station' }));
    expect(a).toBe(b);
  });

  it('a track with moving obstacles + hazards replays bit-identically', async () => {
    const def = generateTrack(31337, { location: 'harbour', mutator: 'rain' });
    expect((def.obstacles ?? []).length).toBeGreaterThan(0);
    const sim = await Sim.create(def);
    const bot = new Bot(sim);
    const inputs: InputFrame[] = [];
    for (let i = 0; i < 120 * 25; i++) { const x = bot.input(); inputs.push(x); sim.step(x); }
    const d1 = sim.digest();
    const r = run(sim, inputs);
    expect(r.digest).toBe(d1);
    sim.free();
  }, 120_000);
});
