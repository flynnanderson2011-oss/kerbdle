/**
 * Cross-machine determinism check. Runs a fixed chaotic input stream plus a
 * full bot run and returns digests. Node (scripts/crosscheck.ts) and the
 * browser (window.__kerble.selftest) must return identical strings.
 */
import { Bot } from './bot';
import { rng } from './dmath';
import type { InputFrame } from './input';
import { Sim } from './sim';
import { TEST_TRACK } from './tracks/testTrack';

export async function selftest(): Promise<{ chaos: string; bot: string; botTime: number; version: string }> {
  const sim = await Sim.create(TEST_TRACK);
  const r = rng(1234);
  let cur: InputFrame = { steer: 0, throttle: 100, brake: 0, drift: 0 };
  sim.reset();
  for (let i = 0; i < 120 * 25; i++) {
    if (r() < 0.05) cur = { steer: Math.round((r() * 2 - 1) * 100), throttle: r() < 0.8 ? 100 : 0, brake: r() < 0.15 ? 100 : 0, drift: r() < 0.1 ? 1 : 0 };
    sim.step(cur);
  }
  const chaos = sim.digest();
  sim.reset();
  const bot = new Bot(sim);
  while (sim.phase !== 'finished' && sim.tick < 120 * 90) sim.step(bot.input());
  const out = { chaos, bot: sim.digest(), botTime: sim.raceTime, version: sim.version };
  sim.free();
  return out;
}
