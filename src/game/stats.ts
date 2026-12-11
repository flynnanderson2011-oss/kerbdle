/** Local player stats (Phase 4 moves these to the server). */

export interface TrackStats {
  attempts: number;
  completions: number;
  timePlayed: number;
  best: number | null;
  bestSplits: number[] | null;
  /** best time for each sector (between gates) */
  bestSectors: number[];
  /** every finished valid run: [attemptNumber, time] */
  history: [number, number][];
  cleanSectors: number;
}

export interface Stats {
  attempts: number;
  completions: number;
  timePlayed: number;
  cleanSectors: number;
  daysPlayed: string[];
  tracks: Record<string, TrackStats>;
}

const KEY = 'kerble.stats.v1';

function blank(): Stats {
  return { attempts: 0, completions: 0, timePlayed: 0, cleanSectors: 0, daysPlayed: [], tracks: {} };
}

export function loadStats(): Stats {
  try {
    const r = localStorage.getItem(KEY);
    if (r) return { ...blank(), ...JSON.parse(r) };
  } catch { /* ignore */ }
  return blank();
}

function save(s: Stats) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

export function trackStats(s: Stats, id: string): TrackStats {
  return (s.tracks[id] ??= { attempts: 0, completions: 0, timePlayed: 0, best: null, bestSplits: null, bestSectors: [], history: [], cleanSectors: 0 });
}

/** The daily window key (changes at 06:00 UTC = 4 pm AEST). */
export function dayKey(d = new Date()): string {
  const t = new Date(d.getTime() - 6 * 3600 * 1000);
  return t.toISOString().slice(0, 10);
}

export function recordAttempt(trackId: string) {
  const s = loadStats();
  s.attempts++;
  trackStats(s, trackId).attempts++;
  const day = dayKey();
  if (!s.daysPlayed.includes(day)) s.daysPlayed.push(day);
  save(s);
}

export function recordPlaytime(trackId: string, seconds: number) {
  if (seconds <= 0) return;
  const s = loadStats();
  s.timePlayed += seconds;
  trackStats(s, trackId).timePlayed += seconds;
  save(s);
}

export function recordFinish(trackId: string, time: number, splits: number[], clean: boolean[], valid: boolean) {
  const s = loadStats();
  const t = trackStats(s, trackId);
  const cleanCount = clean.filter(Boolean).length;
  s.cleanSectors += cleanCount;
  t.cleanSectors += cleanCount;
  if (!valid) { save(s); return; }
  s.completions++;
  t.completions++;
  t.history.push([t.attempts, time]);
  if (t.history.length > 300) t.history.shift();
  if (t.best == null || time < t.best) { t.best = time; t.bestSplits = [...splits]; }
  splits.forEach((sp, i) => {
    const sec = sp - (i ? splits[i - 1] : 0);
    if (t.bestSectors[i] == null || sec < t.bestSectors[i]) t.bestSectors[i] = sec;
  });
  save(s);
}

export function theoreticalBest(t: TrackStats): number | null {
  if (!t.bestSectors.length || t.bestSectors.some((x) => x == null)) return null;
  return t.bestSectors.reduce((a, b) => a + b, 0);
}

export function streak(s: Stats): number {
  const days = new Set(s.daysPlayed);
  let n = 0;
  const d = new Date();
  for (;;) {
    const k = dayKey(new Date(d.getTime() - n * 86400000));
    if (!days.has(k)) break;
    n++;
  }
  return n;
}
