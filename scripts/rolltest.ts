// How far does the car lean (and does it tip) at full/partial lock at speed?
import { Sim } from '../src/sim/sim';
import { rotate } from '../src/sim/sim';
import { TEST_TRACK } from '../src/sim/tracks/testTrack';
import { DEFAULT_HANDLING } from '../src/sim/handling.config';
const over = JSON.parse(process.argv[2] ?? '{}');
const sim = await Sim.create(TEST_TRACK, { ...DEFAULT_HANDLING, ...over });
for (const [kmh, steer] of [[60, 100], [90, 100], [120, 100], [120, 60], [120, 40], [90, 60]]) {
  sim.reset();
  let i = 0;
  while (sim.forwardSpeed() * 3.6 < kmh && i < 3000) { sim.step({ steer: 0, throttle: 100, brake: 0, drift: 0 }); i++; }
  let maxRoll = 0, tipped = false;
  for (let k = 0; k < 150; k++) {
    sim.step({ steer, throttle: 100, brake: 0, drift: 0 });
    const up = rotate(sim.carPose().q, { x: 0, y: 1, z: 0 });
    maxRoll = Math.max(maxRoll, Math.acos(Math.min(1, up.y)) * 57.3);
    if (sim.events.some((e) => e.type === 'respawn')) tipped = true;
  }
  for (let k = 0; k < 240 && !tipped; k++) { sim.step({ steer: 0, throttle: 0, brake: 0, drift: 0 }); if (sim.events.some((e) => e.type === 'respawn')) tipped = true; }
  console.log(`${kmh} km/h steer ${steer}%: max lean ${maxRoll.toFixed(0)}°${tipped ? '  → ROLLED' : ''}`);
}
