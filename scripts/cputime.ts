import { performance } from 'node:perf_hooks';
import { Sim } from '../src/sim/sim';
import { DEFAULT_HANDLING } from '../src/sim/handling.config';
import { buildValidTrack, dailySpec, generateTrack } from '../src/sim/generator';
import { Bot } from '../src/sim/bot';
const t0 = performance.now(); const c0 = process.cpuUsage();
const spec = dailySpec('2026-12-12');
const def = await buildValidTrack(spec.seed, { location: spec.location, mutator: spec.mutator });
const c1 = process.cpuUsage(c0); console.log('buildValidTrack cpu ms', (c1.user + c1.system) / 1000, 'wall', performance.now() - t0);
const c2 = process.cpuUsage();
const sim = await Sim.create(def, DEFAULT_HANDLING);
const c3 = process.cpuUsage(c2); console.log('Sim.create cpu ms', (c3.user + c3.system) / 1000);
const bot = new Bot(sim); let n = 0;
const c4 = process.cpuUsage();
while (sim.phase !== 'finished' && n < 120 * 90) { sim.step(bot.input()); n++; }
const c5 = process.cpuUsage(c4); console.log('resim ticks', n, 'cpu ms', (c5.user + c5.system) / 1000, 'time', sim.finishTime);
