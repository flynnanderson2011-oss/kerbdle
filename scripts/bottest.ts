// Prints the day's bots for a track (and checks they're the same twice).
import { makeBots } from '../src/sim/bots';
import { dailyTrack } from '../src/sim/generator';
const day = process.argv[2] ?? '2026-12-10';
const def = await dailyTrack(day);
const t0 = Date.now();
const a = await makeBots(def, 5, undefined, false);
console.log(def.placeName, 'author', def.authorTime, `(${Date.now() - t0} ms)`);
for (const b of a) console.log(b.name.padEnd(18), b.time.toFixed(3), b.paint);
const b = await makeBots(def, 5, undefined, false);
console.log('repeatable:', JSON.stringify(a.map((x) => [x.name, x.time])) === JSON.stringify(b.map((x) => [x.name, x.time])));
