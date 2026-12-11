// Server-side anti-cheat: re-simulates every pending run with the shared
// physics code and reports the result. Runs in GitHub Actions every 30 min.
//   KERBDLE_RENDER_KEY=... npx tsx scripts/verify-runs.ts
import { createClient } from '@supabase/supabase-js';
import { DEFAULT_HANDLING } from '../src/sim/handling.config';
import { dailyTrack } from '../src/sim/generator';
import { parseReplay, simulateTrajectory } from '../src/sim/replay';
import { initRapier, physicsVersion } from '../src/sim/sim';
import type { TrackDef } from '../src/sim/track';

const URL = process.env.SUPABASE_URL ?? 'https://gwnpzohxkrijnpfoefzm.supabase.co';
const KEY = process.env.SUPABASE_KEY ?? 'sb_publishable_kF0R0sZalwlJGLFvNWuAeQ_PxbLpch0';
const RENDER_KEY = process.env.KERBDLE_RENDER_KEY;
if (!RENDER_KEY) { console.error('KERBDLE_RENDER_KEY is not set (Admin → Videos shows it).'); process.exit(2); }

const db = createClient(URL, KEY, { auth: { persistSession: false } });
await initRapier();
const version = physicsVersion(DEFAULT_HANDLING);
const tracks = new Map<string, TrackDef | null>();

async function trackFor(id: string): Promise<TrackDef | null> {
  if (tracks.has(id)) return tracks.get(id)!;
  let def: TrackDef | null = null;
  const m = /^daily-(\d{4}-\d{2}-\d{2})$/.exec(id);
  if (m) {
    const { data, error } = await db.rpc('get_daily', { p_day: m[1] });
    if (!error && data) def = await dailyTrack(m[1], undefined, { seed: data.seed, location: data.location, mutator: data.mutator, track: data.track });
  }
  tracks.set(id, def);
  return def;
}

const { data: runs, error } = await db.rpc('pending_runs', { p_limit: 100, p_key: RENDER_KEY });
if (error) { console.error(error.message); process.exit(1); }
let ok = 0, bad = 0, skip = 0;
for (const r of runs ?? []) {
  if (r.physics !== version) { skip++; continue; }
  const def = await trackFor(r.track_id);
  if (!def) { skip++; continue; }
  const rep = parseReplay(r.replay);
  const t = await simulateTrajectory(def, DEFAULT_HANDLING, rep.frames, 0);
  const ms = t.finishTime != null ? Math.round(t.finishTime * 1000) : null;
  const { data: res, error: e2 } = await db.rpc('verify_run', { p_run: r.id, p_sim_ms: ms, p_key: RENDER_KEY });
  if (e2) { console.error(r.id, e2.message); continue; }
  if (res === 'verified') ok++; else bad++;
  console.log(`run ${r.id}: claimed ${r.time_ms} ms, simulated ${ms ?? 'no finish'} → ${res}`);
}
console.log(`done: ${ok} verified, ${bad} flagged, ${skip} skipped (physics ${version})`);
