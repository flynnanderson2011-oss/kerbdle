/**
 * Leaderboard storage.
 *
 *  online  – Supabase (the real board): runs are checked on the server and
 *            re-simulated by the verifier before they're trusted.
 *  shared  – the Claude artifact preview's shared database.
 *  local   – this device only (offline).
 */
import { api, ensureUser, ONLINE_ENABLED, session, type SubmitResult } from '../net/supa';

export interface LbRow {
  id: string;
  name: string;
  time: number;
  splits: number[];
  at: number;
  me: boolean;
  /** serialized replay (for ghosts / watching), when already downloaded */
  replay?: string;
  hasReplay?: boolean;
  runId?: number;
  status?: string;
}

export interface SubmitInfo { frames: number; clean: number }

export interface LeaderboardStore {
  readonly kind: 'online' | 'shared' | 'local';
  top(trackId: string, n: number): Promise<LbRow[]>;
  submit(trackId: string, time: number, splits: number[], version: string, replay?: string, info?: SubmitInfo): Promise<SubmitResult | void>;
  /** fetch a row's replay if it wasn't sent with the board */
  replay(row: LbRow): Promise<string | null>;
  myName(): Promise<string>;
}

// ── Supabase ────────────────────────────────────────────────────────────
class OnlineStore implements LeaderboardStore {
  readonly kind = 'online' as const;
  private replays = new Map<number, string>();
  async top(trackId: string, n: number): Promise<LbRow[]> {
    const rows = await api.board(trackId, n);
    return rows.map((r) => ({ id: String(r.run_id), runId: r.run_id, name: r.username, time: r.time_ms / 1000, splits: r.splits ?? [], at: r.rank, me: r.me, hasReplay: r.has_replay, status: r.status }));
  }
  async submit(trackId: string, time: number, splits: number[], version: string, replay?: string, info?: SubmitInfo) {
    await ensureUser();
    return api.submit({ track: trackId, timeMs: Math.round(time * 1000), splits, physics: version, replay: replay ?? '', frames: info?.frames ?? 0, clean: info?.clean ?? 0 });
  }
  async replay(row: LbRow) {
    if (row.replay) return row.replay;
    if (row.runId == null) return null;
    if (this.replays.has(row.runId)) return this.replays.get(row.runId)!;
    const r = await api.replay(row.runId);
    if (r) this.replays.set(row.runId, r);
    return r;
  }
  async myName() {
    const s = await session();
    if (!s) return 'Guest';
    try { const w = await api.wallet(); return w?.username || 'Guest'; } catch { return 'Guest'; }
  }
}

// ── this-device fallback ────────────────────────────────────────────────
class LocalStore implements LeaderboardStore {
  readonly kind = 'local' as const;
  private key(t: string) { return `kerble.lb.${t}`; }
  async top(trackId: string, n: number): Promise<LbRow[]> {
    try {
      const rows = JSON.parse(localStorage.getItem(this.key(trackId)) ?? '[]') as LbRow[];
      return rows.sort((a, b) => a.time - b.time || a.at - b.at).slice(0, n);
    } catch { return []; }
  }
  async submit(trackId: string, time: number, splits: number[], _v: string, replay?: string) {
    try {
      const rows = JSON.parse(localStorage.getItem(this.key(trackId)) ?? '[]') as LbRow[];
      rows.push({ id: `run${rows.length}`, name: 'You', time, splits, at: Date.now(), me: true, replay, hasReplay: !!replay });
      rows.sort((a, b) => a.time - b.time || a.at - b.at);
      localStorage.setItem(this.key(trackId), JSON.stringify(rows.slice(0, 50)));
    } catch { /* ignore */ }
  }
  async replay(row: LbRow) { return row.replay ?? null; }
  async myName() { return 'Guest'; }
}

// ── shared artifact database ────────────────────────────────────────────
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

class SharedStore implements LeaderboardStore {
  readonly kind = 'shared' as const;
  private uid: string | null = null;
  constructor(private db: Any, private user: Any) {}

  private col(trackId: string) { return this.db.collection(`runs-${trackId}`); }

  private async me(): Promise<string | null> {
    if (this.uid) return this.uid;
    try { this.uid = (await this.user?.id()) ?? null; } catch { this.uid = null; }
    return this.uid;
  }

  async top(trackId: string, n: number): Promise<LbRow[]> {
    const me = await this.me();
    const snap = await withTimeout<Any>(this.col(trackId).orderBy('time').limit(Math.max(n, 100)).get(), 10000);
    if (!snap) throw new Error('timeout');
    const rows: LbRow[] = [];
    for (const d of snap.docs ?? []) {
      const data = d.data?.() ?? {};
      const id = String(d.id ?? d.ref?.id ?? '');
      if (typeof data.time !== 'number') continue;
      rows.push({ id, name: '', time: data.time, splits: Array.isArray(data.splits) ? data.splits : [], at: Number(data.at) || 0, me: id === me, replay: typeof data.replay === 'string' ? data.replay : undefined, hasReplay: typeof data.replay === 'string' });
    }
    rows.sort((a, b) => a.time - b.time || a.at - b.at);
    const ids = rows.map((r) => r.id);
    let names: Record<string, { name?: string }> = {};
    try { names = (await this.user?.profiles(ids)) ?? {}; } catch { /* names optional */ }
    rows.forEach((r) => { r.name = names[r.id]?.name || (r.me ? 'You' : 'Driver'); });
    return rows.slice(0, n);
  }

  async submit(trackId: string, time: number, splits: number[], version: string, replay?: string) {
    const me = await this.me();
    if (!me) throw new Error('not signed in');
    const ref = this.col(trackId).doc(me);
    const cur = await withTimeout<Any>(ref.get(), 10000);
    const old = cur?.exists ? cur.data()?.time : null;
    if (typeof old === 'number' && old <= time) return;
    await ref.set({ time, splits, version, at: Date.now(), ...(replay && replay.length < 60000 ? { replay } : {}) });
  }

  async replay(row: LbRow) { return row.replay ?? null; }
  async myName() {
    try {
      const me = await this.me();
      if (!me) return 'Guest';
      const p = await this.user?.profiles([me]);
      return p?.[me]?.name || 'You';
    } catch { return 'You'; }
  }
}

let store: LeaderboardStore = new LocalStore();
let ready: Promise<LeaderboardStore> | null = null;

/** Resolves to the shared store if this page can use it, else this-device storage. */
export function getLeaderboard(): Promise<LeaderboardStore> {
  if (ready) return ready;
  ready = (async () => {
    if (ONLINE_ENABLED) { store = new OnlineStore(); return store; }
    let c = (window as Any).claude;
    for (let i = 0; i < 15 && !c?.use; i++) { await new Promise((r) => setTimeout(r, 200)); c = (window as Any).claude; }
    if (!c?.use) return store;
    try {
      const [db, user] = await Promise.all([withTimeout<Any>(c.use('db'), 12000), withTimeout<Any>(c.use('user'), 12000)]);
      if (db) store = new SharedStore(db, user);
    } catch { /* stay local */ }
    return store;
  })();
  return ready;
}
