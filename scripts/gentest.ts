// Generate + validate a track for every location; prints bot times.
import { buildValidTrack } from '../src/sim/generator';
import { LOCATION_IDS } from '../src/sim/locations';
const only = process.argv[2];
const seed = Number(process.argv[3] ?? 1234);
for (const loc of LOCATION_IDS) {
  if (only && only !== 'all' && loc !== only) continue;
  const t0 = performance.now();
  try {
    const def = await buildValidTrack(seed, { location: loc }, (m) => console.log('   ', m));
    console.log(`${loc.padEnd(12)} OK author ${def.authorTime}s pts ${def.points.length} cps ${def.checkpoints.length - 2} boosts ${def.boosts.length} hazards ${def.hazards?.length} obst ${def.obstacles?.map(o=>o.type).join(',')} branch ${def.branches?.length} water ${def.water.length} (${((performance.now()-t0)/1000).toFixed(1)}s)`);
  } catch (e) { console.log(`${loc.padEnd(12)} FAIL ${(e as Error).message}`); }
}
