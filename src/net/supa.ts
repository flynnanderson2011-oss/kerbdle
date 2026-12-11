/**
 * Supabase client + thin wrappers around the database functions in
 * supabase/schema.sql. The publishable key is designed to ship in browsers;
 * every write that matters goes through a server-side function with checks.
 */
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? 'https://gwnpzohxkrijnpfoefzm.supabase.co';
export const SUPABASE_KEY = (import.meta.env.VITE_SUPABASE_KEY as string | undefined) ?? 'sb_publishable_kF0R0sZalwlJGLFvNWuAeQ_PxbLpch0';

let client: SupabaseClient | null = null;
export function supa(): SupabaseClient {
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: typeof localStorage !== 'undefined', autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'kerbdle.auth' },
      realtime: { params: { eventsPerSecond: 30 } },
    });
  }
  return client;
}

/** The online features are off in the single-file Claude preview (its sandbox blocks other hosts). */
export const ONLINE_ENABLED = !__SINGLE__;

export async function session(): Promise<Session | null> {
  if (!ONLINE_ENABLED) return null;
  const { data } = await supa().auth.getSession();
  return data.session;
}

/** Make sure there's a user (a guest account if they haven't signed in). */
export async function ensureUser(): Promise<Session> {
  const s = await session();
  if (s) return s;
  const { data, error } = await supa().auth.signInAnonymously();
  if (error || !data.session) throw new Error(error?.message ?? 'Could not start a guest account');
  return data.session;
}

export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supa().rpc(fn, args);
  if (error) throw new Error(cleanError(error.message));
  return data as T;
}

function cleanError(m: string): string {
  return m.replace(/^.*?ERROR:\s*/, '').replace(/\s*\(SQLSTATE.*$/, '');
}

// ── typed shapes ─────────────────────────────────────────────────────────
export interface Wallet {
  coins: number; equipped: string; role: 'player' | 'creator' | 'admin'; username: string | null; banned: boolean;
  badges: string[]; owned: string[]; achievements: string[]; application: string | null;
}
export interface PublicInfo {
  day: string;
  features: { multiplayer: boolean; shop: boolean; creators: boolean };
  maintenance: boolean;
  videos: { youtube_channel: string; youtube_playlist: string; live: boolean; live_url: string; live_platform: string };
  coin_rewards: Record<string, unknown>;
  physics_version: string | null;
  announcement: { text: string; kind: string } | null;
  season: { id: number; name: string; starts: string; ends: string } | null;
  achievements: { id: string; name: string; description: string }[];
}
export interface DailyInfo { day: string; seed: number; location: string | null; mutator: string | null; track: unknown | null; next_drop: string }
export interface BoardRow { rank: number; run_id: number; user_id: string; username: string; time_ms: number; splits: number[]; status: string; paint: string; has_replay: boolean; me: boolean }
export interface SubmitResult { run_id: number; status: string; reasons: string[]; rank: number | null; coins: number; achievements: string[]; pb: boolean }
export interface ShopItem { id: string; name: string; price: number; colors: PaintColors; livery_url: string | null; creator: string | null; creator_id: string | null; featured: boolean; sales: number; created_at: string; owned: boolean }
export interface PaintColors { body: string; roof: string; stripe: string }
export interface SeasonRow { rank: number; user_id: string; username: string; points: number; me: boolean }
export interface Profile {
  id: string; username: string | null; role: string; badges: string[]; paint: string; joined: string; achievements: string[];
  runs: number; days: number; best_rank: number | null; wins: number;
  placements: { day: string; rank: number; time_ms: number; points: number }[];
  seasons: { season: string; points: number }[];
  mp: { races: number; wins: number; podiums: number; avg: number | null };
}

export const api = {
  public: () => rpc<PublicInfo>('get_public'),
  daily: (day?: string) => rpc<DailyInfo>('get_daily', day ? { p_day: day } : {}),
  board: (track: string, limit = 100) => rpc<BoardRow[]>('get_leaderboard', { p_track: track, p_limit: limit }),
  replay: (run: number) => rpc<string | null>('get_replay', { p_run: run }),
  submit: (a: { track: string; timeMs: number; splits: number[]; physics: string; replay: string; frames: number; clean: number }) =>
    rpc<SubmitResult>('submit_run', { p_track: a.track, p_time_ms: a.timeMs, p_splits: a.splits, p_physics: a.physics, p_replay: a.replay, p_frames: a.frames, p_clean: a.clean }),
  reportResim: (run: number, simMs: number | null) => rpc('report_resim', { p_run: run, p_sim_ms: simMs }),
  wallet: () => rpc<Wallet | null>('get_wallet'),
  setUsername: (name: string) => rpc<string>('set_username', { p_name: name }),
  shop: () => rpc<ShopItem[]>('get_shop'),
  buy: (id: string) => rpc<number>('buy_paint', { p_id: id }),
  equip: (id: string) => rpc('equip_paint', { p_id: id }),
  seasonBoard: (season?: number) => rpc<SeasonRow[]>('get_season_board', season ? { p_season: season } : {}),
  profile: (user?: string) => rpc<Profile>('get_profile', user ? { p_user: user } : {}),
  applyCreator: (name: string, why: string, links: string) => rpc('apply_creator', { p_name: name, p_why: why, p_links: links }),
  submitPaint: (name: string, colors: PaintColors, liveryUrl: string | null, price: number) =>
    rpc<string>('submit_paint', { p_name: name, p_colors: colors, p_livery_url: liveryUrl, p_price: price }),
  creator: (user: string) => rpc<{ username: string; designs: ShopItem[]; sales: number }>('get_creator', { p_user: user }),
  mpResult: (lobby: string, position: number, players: number, timeMs: number | null) =>
    rpc<number>('record_mp_result', { p_lobby: lobby, p_position: position, p_players: players, p_time_ms: timeMs }),
  claimAdmin: (code: string) => rpc<boolean>('claim_admin', { p_code: code }),
  recordAttempt: (track: string) => rpc<number>('record_attempt', { p_track: track }),
  daySummary: (day: string) => rpc<{ players: number; attempts: number; most: { username: string; count: number } | null }>('get_day_summary', { p_day: day }),
};

/** Upload a creator's livery PNG to Storage and return its public URL. */
export async function uploadLivery(png: Blob): Promise<string> {
  const s = await ensureUser();
  const path = `${s.user.id}/${Date.now().toString(36)}.png`;
  const { error } = await supa().storage.from('liveries').upload(path, png, { contentType: 'image/png', upsert: false });
  if (error) throw new Error(error.message);
  return supa().storage.from('liveries').getPublicUrl(path).data.publicUrl;
}
