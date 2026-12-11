import { Sim, TICK_RATE } from '../src/sim/sim';
import { Bot } from '../src/sim/bot';
import { TEST_TRACK } from '../src/sim/tracks/testTrack';
const t0 = performance.now();
const sim = await Sim.create(TEST_TRACK);
console.log('build ms', (performance.now()-t0).toFixed(0), 'samples', sim.track.samples.length, 'len', sim.track.length.toFixed(0), 'props', sim.track.props.length, sim.version);
const t1=performance.now(); sim.reset(); console.log('reset ms', (performance.now()-t1).toFixed(1));
const bot = new Bot(sim);
let maxV=0;
for (let i = 0; i < TICK_RATE * 90 && sim.phase !== 'finished'; i++) {
  const inp = bot.input();
  sim.step(inp);
  maxV=Math.max(maxV, sim.speed());
  for (const e of sim.events) if (e.type!=='countdown') console.log((sim.tick/120).toFixed(2), JSON.stringify(e), 'v', sim.speed().toFixed(1));
  if (i % 240 === 0) { const {p}=sim.carPose(); console.log('  t',(i/120).toFixed(0),'pos',p.x.toFixed(1),p.y.toFixed(2),p.z.toFixed(1),'v',sim.forwardSpeed().toFixed(1),'g',sim.grounded, 'inp', JSON.stringify(inp)); }
}
console.log('phase', sim.phase, 'time', sim.raceTime, 'splits', sim.splits, 'maxV', maxV.toFixed(1), 'walls', sim.wallContacts, 'sim ms', (performance.now()-t1).toFixed(0));
