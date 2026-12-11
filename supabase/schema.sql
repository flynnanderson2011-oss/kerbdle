-- ════════════════════════════════════════════════════════════════════════
-- Kerbdle database. Run once in the Supabase SQL editor (safe to re-run).
--
-- Rules this follows:
--  * Every table has row-level security. Clients can READ what they need,
--    but every write that touches scores, coins, ranks or roles goes through
--    a SECURITY DEFINER function below that checks the caller.
--  * The daily seed is derived from a secret salt that clients never see,
--    so tomorrow's track can't be generated before it drops (06:00 UTC).
-- ════════════════════════════════════════════════════════════════════════

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_cron;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.secrets (key text primary key, value text not null);
insert into private.secrets (key, value)
values ('daily_salt', encode(extensions.gen_random_bytes(32), 'hex')),
       ('admin_claim_code', upper(encode(extensions.gen_random_bytes(5), 'hex'))),
       ('render_key', encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (key) do nothing;

-- ── helpers ─────────────────────────────────────────────────────────────
create or replace function public.current_day() returns date
language sql stable as $$ select ((now() at time zone 'utc') - interval '6 hours')::date $$;

-- ── settings (admin-editable config) ────────────────────────────────────
create table if not exists public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.settings enable row level security;

insert into public.settings (key, value) values
  ('coin_rewards', '{"daily_finish":10,"pb":3,"pb_daily_cap":5,"participation":5,"top100":25,"top10":75,"first":200,"mp_podium":[30,20,10],"mp_daily_cap":3,"achievement":20}'),
  ('season_points', '[100,90,82,75,69,64,60,56,53,50,48,47,47,46,46,45,45,44,44,43,43,42,42,41,41,40,40,39,39,38,38,37,37,36,36,35,35,34,34,33,32,32,31,31,30,30,29,29,28,28,27,27,26,26,25,25,24,24,23,23,22,22,21,21,20,20,19,19,18,18,17,16,16,15,15,14,14,13,13,12,12,11,11,10,10,9,9,8,8,7,7,6,6,5,5,4,4,3,3,2]'),
  ('season_participation', '1'),
  ('season_rewards', '{"1":1000,"10":400,"100":100}'),
  ('features', '{"multiplayer":true,"shop":true,"creators":true}'),
  ('maintenance', 'false'),
  ('physics_version', 'null'),
  ('videos', '{"youtube_channel":"UC5_yyjTiONWL5r4xQ33WVsQ","youtube_playlist":"","live":false,"live_url":"","live_platform":"youtube"}'),
  ('profanity', '["fuck","shit","cunt","nigg","fag","rape","nazi","hitler","slut","whore","retard","bitch","dick","pussy","cock"]'),
  ('min_time_ms', '20000')
on conflict (key) do nothing;

-- ── profiles ────────────────────────────────────────────────────────────
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text check (username ~ '^[A-Za-z0-9_]{3,16}$'),
  role text not null default 'player' check (role in ('player', 'creator', 'admin')),
  is_bot boolean not null default false,
  banned boolean not null default false,
  ban_reason text,
  equipped_paint text not null default 'harbour',
  badges text[] not null default '{}',
  created_at timestamptz not null default now()
);
create unique index if not exists profiles_username_lower on public.profiles (lower(username));
alter table public.profiles enable row level security;
drop policy if exists "profiles readable" on public.profiles;
create policy "profiles readable" on public.profiles for select using (true);

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin')
$$;

create or replace function public.ensure_profile() returns public.profiles
language plpgsql security definer set search_path = public as $$
declare p profiles;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  insert into profiles (id) values (auth.uid()) on conflict (id) do nothing;
  select * into p from profiles where id = auth.uid();
  return p;
end $$;

-- ── audit log ───────────────────────────────────────────────────────────
create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  admin_id uuid,
  action text not null,
  target text,
  detail jsonb,
  created_at timestamptz not null default now()
);
alter table public.admin_audit_log enable row level security;
drop policy if exists "audit admin read" on public.admin_audit_log;
create policy "audit admin read" on public.admin_audit_log for select using (public.is_admin());

create or replace function public.audit(p_action text, p_target text, p_detail jsonb default null) returns void
language sql security definer set search_path = public as $$
  insert into admin_audit_log (admin_id, action, target, detail) values (auth.uid(), p_action, p_target, p_detail)
$$;

create or replace function public.require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
end $$;

create or replace function public.claim_admin(p_code text) returns boolean
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  perform ensure_profile();
  select value into c from private.secrets where key = 'admin_claim_code';
  if c is null or upper(trim(p_code)) <> c then raise exception 'Wrong code'; end if;
  update profiles set role = 'admin' where id = auth.uid();
  delete from private.secrets where key = 'admin_claim_code';
  perform audit('claim_admin', auth.uid()::text);
  return true;
end $$;

-- ── coins ───────────────────────────────────────────────────────────────
create table if not exists public.coin_transactions (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles on delete cascade,
  amount int not null,
  reason text not null,
  ref text not null default '',
  created_at timestamptz not null default now(),
  unique (user_id, reason, ref)
);
create index if not exists coin_tx_user on public.coin_transactions (user_id, created_at desc);
alter table public.coin_transactions enable row level security;
drop policy if exists "own coins" on public.coin_transactions;
create policy "own coins" on public.coin_transactions for select using (user_id = auth.uid() or public.is_admin());

create or replace function public.award_coins(p_user uuid, p_amount int, p_reason text, p_ref text default '') returns int
language plpgsql security definer set search_path = public as $$
begin
  if p_amount = 0 then return 0; end if;
  insert into coin_transactions (user_id, amount, reason, ref) values (p_user, p_amount, p_reason, coalesce(p_ref, ''))
  on conflict (user_id, reason, ref) do nothing;
  if found then return p_amount; end if;
  return 0;
end $$;

create or replace function public.balance_of(p_user uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(amount), 0)::int from coin_transactions where user_id = p_user
$$;

create or replace function public.cfg(p_key text) returns jsonb
language sql stable security definer set search_path = public as $$ select value from settings where key = p_key $$;

-- ── achievements ────────────────────────────────────────────────────────
create table if not exists public.achievements (
  id text primary key,
  name text not null,
  description text not null,
  sort int not null default 0
);
alter table public.achievements enable row level security;
drop policy if exists "achievements readable" on public.achievements;
create policy "achievements readable" on public.achievements for select using (true);
insert into public.achievements (id, name, description, sort) values
  ('first_finish', 'First Finish', 'Finish a daily track', 1),
  ('runs_100', 'Regular', 'Finish 100 runs', 2),
  ('streak_7', 'Seven Straight', 'Race on 7 days in a row', 3),
  ('clean_50', 'Tidy Lines', 'Drive 50 clean sectors', 4),
  ('top100', 'Top 100', 'Finish a day in the top 100', 5),
  ('top10', 'Top 10', 'Finish a day in the top 10', 6),
  ('daily_1', 'Daily Winner', 'Finish a day at number 1', 7),
  ('mp_win', 'Head to Head', 'Win a multiplayer race', 8),
  ('season_top10', 'Season Top 10', 'Finish a season in the top 10', 9)
on conflict (id) do nothing;

create table if not exists public.user_achievements (
  user_id uuid not null references public.profiles on delete cascade,
  achievement_id text not null references public.achievements on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, achievement_id)
);
alter table public.user_achievements enable row level security;
drop policy if exists "user achievements readable" on public.user_achievements;
create policy "user achievements readable" on public.user_achievements for select using (true);

create or replace function public.grant_achievement(p_user uuid, p_id text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  insert into user_achievements (user_id, achievement_id) values (p_user, p_id) on conflict do nothing;
  if found then
    perform award_coins(p_user, coalesce((cfg('coin_rewards')->>'achievement')::int, 20), 'achievement', p_id);
    return true;
  end if;
  return false;
end $$;

-- ── daily schedule (admin queue + secret seeds) ─────────────────────────
create table if not exists public.daily (
  day date primary key,
  location text,
  mutator text,
  track jsonb,
  source text not null default 'admin',
  closed_at timestamptz,
  created_by uuid
);
alter table public.daily enable row level security;
drop policy if exists "daily admin read" on public.daily;
create policy "daily admin read" on public.daily for select using (public.is_admin());

create or replace function public.daily_seed(p_day date) returns bigint
language sql stable security definer set search_path = public as $$
  select ('x' || substr(encode(extensions.hmac(p_day::text, (select value from private.secrets where key = 'daily_salt'), 'sha256'), 'hex'), 1, 8))::bit(32)::bigint
$$;

-- What a client needs to build a day's track. Only released once the day has started.
create or replace function public.get_daily(p_day date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d date := coalesce(p_day, current_day()); r daily;
begin
  if d > current_day() and not is_admin() then raise exception 'That track has not dropped yet'; end if;
  select * into r from daily where day = d;
  return jsonb_build_object('day', d, 'seed', daily_seed(d), 'location', r.location, 'mutator', r.mutator, 'track', r.track,
    'next_drop', (date_trunc('day', now() at time zone 'utc' - interval '6 hours') + interval '30 hours') at time zone 'utc');
end $$;

-- ── seasons ─────────────────────────────────────────────────────────────
create table if not exists public.seasons (
  id serial primary key,
  name text not null,
  starts date not null,
  ends date not null,
  status text not null default 'active' check (status in ('active', 'ended')),
  rewards jsonb
);
alter table public.seasons enable row level security;
drop policy if exists "seasons readable" on public.seasons;
create policy "seasons readable" on public.seasons for select using (true);
insert into public.seasons (name, starts, ends)
select 'Season 1', current_day(), current_day() + 41
where not exists (select 1 from public.seasons);

create table if not exists public.season_points (
  season_id int not null references public.seasons on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  points int not null default 0,
  primary key (season_id, user_id)
);
alter table public.season_points enable row level security;
drop policy if exists "season points readable" on public.season_points;
create policy "season points readable" on public.season_points for select using (true);

create table if not exists public.season_standings (
  season_id int not null references public.seasons on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  rank int not null,
  points int not null,
  primary key (season_id, user_id)
);
alter table public.season_standings enable row level security;
drop policy if exists "standings readable" on public.season_standings;
create policy "standings readable" on public.season_standings for select using (true);

create table if not exists public.daily_results (
  day date not null,
  user_id uuid not null references public.profiles on delete cascade,
  rank int not null,
  time_ms int not null,
  points int not null default 0,
  season_id int references public.seasons on delete set null,
  primary key (day, user_id)
);
alter table public.daily_results enable row level security;
drop policy if exists "daily results readable" on public.daily_results;
create policy "daily results readable" on public.daily_results for select using (true);

-- ── runs ────────────────────────────────────────────────────────────────
create table if not exists public.runs (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles on delete cascade,
  track_id text not null,
  day date,
  kind text not null check (kind in ('daily', 'archive', 'practice', 'creator')),
  time_ms int not null check (time_ms > 0),
  splits real[] not null,
  physics text not null,
  replay text,
  frames int not null default 0,
  clean_sectors int not null default 0,
  status text not null default 'pending' check (status in ('pending', 'verified', 'flagged', 'removed', 'rejected')),
  flag_reasons text[] not null default '{}',
  verified_time_ms int,
  created_at timestamptz not null default now()
);
create index if not exists runs_board on public.runs (track_id, status, time_ms);
create index if not exists runs_user on public.runs (user_id, created_at desc);
alter table public.runs enable row level security;
drop policy if exists "runs visible" on public.runs;
create policy "runs visible" on public.runs for select using (
  user_id = auth.uid() or public.is_admin()
  or (status in ('pending', 'verified') and exists (select 1 from public.profiles p where p.id = user_id and not p.is_bot and not p.banned))
);

create table if not exists public.flags (
  id bigint generated always as identity primary key,
  run_id bigint references public.runs on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  reason text not null,
  detail jsonb,
  reporter uuid,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolution text
);
alter table public.flags enable row level security;
drop policy if exists "flags admin" on public.flags;
create policy "flags admin" on public.flags for select using (public.is_admin());

-- Best visible run per user on a track, ranked.
create or replace function public.ranked_board(p_track text)
returns table (rank int, run_id bigint, user_id uuid, time_ms int, splits real[], status text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select (row_number() over (order by b.time_ms, b.created_at))::int, b.id, b.user_id, b.time_ms, b.splits, b.status, b.created_at
  from (
    select distinct on (r.user_id) r.*
    from runs r join profiles p on p.id = r.user_id
    where r.track_id = p_track and r.kind = 'daily' and r.status in ('pending', 'verified') and not p.is_bot and not p.banned
    order by r.user_id, r.time_ms, r.created_at
  ) b
$$;

create or replace function public.get_leaderboard(p_track text, p_limit int default 100, p_offset int default 0)
returns table (rank int, run_id bigint, user_id uuid, username text, time_ms int, splits real[], status text, paint text, has_replay boolean, me boolean)
language sql stable security definer set search_path = public as $$
  select b.rank, b.run_id, b.user_id, coalesce(p.username, 'Driver' || substr(b.user_id::text, 1, 4)), b.time_ms, b.splits, b.status,
         p.equipped_paint, (select r.replay is not null from runs r where r.id = b.run_id), b.user_id = auth.uid()
  from ranked_board(p_track) b join profiles p on p.id = b.user_id
  where b.rank > p_offset and b.rank <= p_offset + least(p_limit, 200)
     or b.user_id = auth.uid()
  order by b.rank
$$;

create or replace function public.get_replay(p_run bigint) returns text
language sql stable security definer set search_path = public as $$
  select r.replay from runs r join profiles p on p.id = r.user_id
  where r.id = p_run and (r.status in ('pending', 'verified') and not p.is_bot and not p.banned or r.user_id = auth.uid() or is_admin())
$$;

create or replace function public.submit_run(
  p_track text, p_time_ms int, p_splits real[], p_physics text, p_replay text, p_frames int, p_clean int default 0
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  prof profiles;
  k text; d date;
  reasons text[] := '{}';
  st text := 'pending';
  rid bigint;
  prev_best int;
  coins int := 0;
  rw jsonb := cfg('coin_rewards');
  my_rank int;
  leader int;
  new_ach text[] := '{}';
  pv jsonb := cfg('physics_version');
begin
  if uid is null then raise exception 'Sign in to post times'; end if;
  prof := ensure_profile();
  if prof.banned then raise exception 'This account is banned'; end if;
  if cfg('maintenance') = 'true'::jsonb then raise exception 'Kerbdle is in maintenance, try again soon'; end if;
  if (select count(*) from runs where user_id = uid and created_at > now() - interval '1 minute') >= 8 then
    raise exception 'Slow down a little, too many runs in a minute';
  end if;
  if (select count(*) from runs where user_id = uid and created_at > now() - interval '1 hour') >= 200 then
    raise exception 'Hourly run limit reached';
  end if;
  if length(coalesce(p_replay, '')) > 120000 then raise exception 'Replay too large'; end if;
  if pv is not null and pv <> 'null'::jsonb and pv #>> '{}' <> p_physics then
    raise exception 'Your game is out of date. Refresh the page to get the latest version.';
  end if;

  if p_track ~ '^daily-\d{4}-\d{2}-\d{2}$' then
    d := substr(p_track, 7)::date;
    if d > current_day() then raise exception 'That track has not dropped yet'; end if;
    k := case when d = current_day() then 'daily' else 'archive' end;
  elsif p_track like 'practice-%' then k := 'practice';
  elsif p_track like 'creator-%' then k := 'creator';
  else raise exception 'Unknown track'; end if;

  -- plausibility checks (full re-simulation happens in the verifier)
  if array_length(p_splits, 1) is null or array_length(p_splits, 1) < 2 or array_length(p_splits, 1) > 8 then reasons := array_append(reasons, 'bad_splits'); end if;
  for i in 2 .. coalesce(array_length(p_splits, 1), 0) loop
    if p_splits[i] <= p_splits[i - 1] then reasons := array_append(reasons, 'bad_splits'); exit; end if;
  end loop;
  if abs(p_splits[array_length(p_splits, 1)] * 1000 - p_time_ms) > 2 then reasons := array_append(reasons, 'split_time_mismatch'); end if;
  if p_time_ms < coalesce((cfg('min_time_ms') #>> '{}')::int, 20000) then reasons := array_append(reasons, 'too_fast'); end if;
  if p_frames < floor(p_time_ms * 0.12) then reasons := array_append(reasons, 'too_few_inputs'); end if;
  if p_replay is null then reasons := array_append(reasons, 'no_replay'); end if;
  select min(time_ms) into leader from runs where track_id = p_track and status in ('pending', 'verified');
  if leader is not null and p_time_ms < leader - 3000 then reasons := array_append(reasons, 'big_jump'); end if;
  if prof.created_at > now() - interval '10 minutes' and leader is not null and p_time_ms < leader then reasons := array_append(reasons, 'new_account_first'); end if;
  if array_length(reasons, 1) > 0 then st := 'flagged'; end if;

  select min(time_ms) into prev_best from runs where user_id = uid and track_id = p_track and status in ('pending', 'verified');

  insert into runs (user_id, track_id, day, kind, time_ms, splits, physics, replay, frames, clean_sectors, status, flag_reasons)
  values (uid, p_track, d, k, p_time_ms, p_splits, p_physics, p_replay, p_frames, greatest(0, least(p_clean, 8)), st, reasons)
  returning id into rid;
  if st = 'flagged' then
    insert into flags (run_id, user_id, reason, detail) values (rid, uid, array_to_string(reasons, ', '), jsonb_build_object('time_ms', p_time_ms, 'leader', leader));
  end if;

  if st = 'pending' and k in ('daily', 'archive') then
    if k = 'daily' then coins := coins + award_coins(uid, (rw->>'daily_finish')::int, 'daily_finish', p_track); end if;
    if prev_best is not null and p_time_ms < prev_best
       and (select count(*) from coin_transactions where user_id = uid and reason = 'pb' and created_at > now() - interval '1 day') < (rw->>'pb_daily_cap')::int then
      coins := coins + award_coins(uid, (rw->>'pb')::int, 'pb', rid::text);
    end if;
    if k = 'daily' and grant_achievement(uid, 'first_finish') then new_ach := array_append(new_ach, 'first_finish'); end if;
  end if;
  if (select count(*) from runs where user_id = uid) >= 100 and grant_achievement(uid, 'runs_100') then new_ach := array_append(new_ach, 'runs_100'); end if;
  if (select coalesce(sum(clean_sectors), 0) from runs where user_id = uid and status in ('pending', 'verified')) >= 50 and grant_achievement(uid, 'clean_50') then new_ach := array_append(new_ach, 'clean_50'); end if;
  if (select count(distinct ((created_at at time zone 'utc') - interval '6 hours')::date) from runs
      where user_id = uid and created_at > now() - interval '7 days') >= 7 and grant_achievement(uid, 'streak_7') then new_ach := array_append(new_ach, 'streak_7'); end if;

  select b.rank into my_rank from ranked_board(p_track) b where b.user_id = uid;
  return jsonb_build_object('run_id', rid, 'status', st, 'reasons', reasons, 'rank', my_rank, 'coins', coins, 'achievements', new_ach,
                            'pb', st = 'pending' and (prev_best is null or p_time_ms < prev_best));
end $$;

-- Anyone who re-simulates a pending replay (for a ghost or to watch it) reports the result.
create or replace function public.report_resim(p_run bigint, p_sim_ms int) returns void
language plpgsql security definer set search_path = public as $$
declare r runs;
begin
  if auth.uid() is null then return; end if;
  select * into r from runs where id = p_run;
  if r.id is null then return; end if;
  if p_sim_ms is null or abs(p_sim_ms - r.time_ms) > 2 then
    if (select count(*) from flags where run_id = p_run and reason = 'resim_mismatch') = 0 then
      insert into flags (run_id, user_id, reason, detail, reporter)
      values (p_run, r.user_id, 'resim_mismatch', jsonb_build_object('claimed', r.time_ms, 'simulated', p_sim_ms), auth.uid());
    end if;
    if r.status = 'pending' then
      update runs set status = 'flagged', flag_reasons = array_append(flag_reasons, 'resim_mismatch') where id = p_run;
    end if;
  end if;
end $$;

-- Verifier result (admin browser or the GitHub Actions verifier with the render key).
create or replace function public.verify_run(p_run bigint, p_sim_ms int, p_key text default null) returns text
language plpgsql security definer set search_path = public as $$
declare r runs; ok boolean;
begin
  if not is_admin() and coalesce(p_key, '') <> (select value from private.secrets where key = 'render_key') then
    raise exception 'Not allowed';
  end if;
  select * into r from runs where id = p_run;
  if r.id is null then return 'missing'; end if;
  ok := p_sim_ms is not null and abs(p_sim_ms - r.time_ms) <= 2;
  if ok then
    update runs set status = case when status = 'pending' then 'verified' else status end, verified_time_ms = p_sim_ms where id = p_run;
  else
    update runs set status = 'flagged', verified_time_ms = p_sim_ms, flag_reasons = array_append(flag_reasons, 'resim_mismatch') where id = p_run;
    insert into flags (run_id, user_id, reason, detail) values (p_run, r.user_id, 'resim_mismatch', jsonb_build_object('claimed', r.time_ms, 'simulated', p_sim_ms));
  end if;
  return case when ok then 'verified' else 'flagged' end;
end $$;

create or replace function public.pending_runs(p_limit int default 20, p_key text default null)
returns table (id bigint, track_id text, time_ms int, physics text, replay text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() and coalesce(p_key, '') <> (select value from private.secrets where key = 'render_key') then
    raise exception 'Not allowed';
  end if;
  return query select r.id, r.track_id, r.time_ms, r.physics, r.replay from runs r
    where r.status = 'pending' and r.replay is not null order by r.time_ms limit least(p_limit, 100);
end $$;

-- ── daily close: ranks, season points, coins, achievements ──────────────
create or replace function public.close_day(p_day date) returns int
language plpgsql security definer set search_path = public as $$
declare
  t text := 'daily-' || p_day;
  sid int;
  pts jsonb := cfg('season_points');
  part int := coalesce((cfg('season_participation') #>> '{}')::int, 1);
  rw jsonb := cfg('coin_rewards');
  r record;
  n int := 0;
begin
  -- undo a previous close of this day so it can be recalculated
  update season_points sp set points = sp.points - dr.points
    from daily_results dr where dr.day = p_day and sp.season_id = dr.season_id and sp.user_id = dr.user_id;
  delete from daily_results where day = p_day;

  select id into sid from seasons where p_day between starts and ends and status = 'active' order by id limit 1;
  for r in select * from ranked_board(t) loop
    n := n + 1;
    insert into daily_results (day, user_id, rank, time_ms, points, season_id)
    values (p_day, r.user_id, r.rank, r.time_ms, coalesce((pts->>(r.rank - 1))::int, 0) + part, sid);
    if sid is not null then
      insert into season_points (season_id, user_id, points) values (sid, r.user_id, coalesce((pts->>(r.rank - 1))::int, 0) + part)
      on conflict (season_id, user_id) do update set points = season_points.points + excluded.points;
    end if;
    perform award_coins(r.user_id, (rw->>'participation')::int, 'daily_participation', t);
    if r.rank <= 100 then perform award_coins(r.user_id, (rw->>'top100')::int, 'daily_top100', t); perform grant_achievement(r.user_id, 'top100'); end if;
    if r.rank <= 10 then perform award_coins(r.user_id, (rw->>'top10')::int, 'daily_top10', t); perform grant_achievement(r.user_id, 'top10'); end if;
    if r.rank = 1 then perform award_coins(r.user_id, (rw->>'first')::int, 'daily_first', t); perform grant_achievement(r.user_id, 'daily_1'); end if;
  end loop;
  insert into daily (day, source, closed_at) values (p_day, 'generator', now())
  on conflict (day) do update set closed_at = now();
  insert into video_jobs (day) values (p_day) on conflict (day) do nothing;
  return n;
end $$;

create or replace function public.end_season(p_season int) returns int
language plpgsql security definer set search_path = public as $$
declare s seasons; r record; n int := 0; rw jsonb; k text; nm text;
begin
  select * into s from seasons where id = p_season;
  if s.id is null or s.status = 'ended' then return 0; end if;
  rw := coalesce(s.rewards, cfg('season_rewards'));
  delete from season_standings where season_id = p_season;
  for r in select sp.user_id, sp.points, (row_number() over (order by sp.points desc))::int as rank
           from season_points sp join profiles p on p.id = sp.user_id
           where sp.season_id = p_season and not p.is_bot and not p.banned loop
    n := n + 1;
    insert into season_standings values (p_season, r.user_id, r.rank, r.points);
    for k in select x from jsonb_object_keys(rw) x order by x::int loop
      if r.rank <= k::int then
        perform award_coins(r.user_id, (rw->>k)::int, 'season_reward', p_season || ':' || k);
        nm := s.name || case when k = '1' then ' Champion' else ' Top ' || k end;
        update profiles set badges = array_append(badges, nm) where id = r.user_id and not (nm = any(badges));
        exit;
      end if;
    end loop;
    if r.rank <= 10 then perform grant_achievement(r.user_id, 'season_top10'); end if;
  end loop;
  update seasons set status = 'ended' where id = p_season;
  insert into seasons (name, starts, ends)
  values ('Season ' || (p_season + 1), s.ends + 1, s.ends + 42);
  return n;
end $$;

create or replace function public.nightly() returns void
language plpgsql security definer set search_path = public as $$
declare s int;
begin
  perform close_day(current_day() - 1);
  for s in select id from seasons where status = 'active' and ends < current_day() loop
    perform end_season(s);
  end loop;
end $$;

-- ── paints, shop, creators ──────────────────────────────────────────────
create table if not exists public.paints (
  id text primary key,
  name text not null,
  price int not null default 0 check (price >= 0),
  colors jsonb not null,
  livery_url text,
  creator_id uuid references public.profiles on delete set null,
  status text not null default 'approved' check (status in ('approved', 'pending', 'rejected', 'removed')),
  featured boolean not null default false,
  sales int not null default 0,
  reject_reason text,
  created_at timestamptz not null default now()
);
alter table public.paints enable row level security;
drop policy if exists "paints visible" on public.paints;
create policy "paints visible" on public.paints for select using (status = 'approved' or creator_id = auth.uid() or public.is_admin());
insert into public.paints (id, name, price, colors, featured) values
  ('harbour', 'Harbour Blue', 0, '{"body":"#2f7fe0","roof":"#f3f1ec","stripe":"#f3f1ec"}', false),
  ('ember', 'Ember', 0, '{"body":"#e0482b","roof":"#1d232b","stripe":"#1d232b"}', false),
  ('wattle', 'Wattle', 150, '{"body":"#f2c230","roof":"#1d232b","stripe":"#1d232b"}', true),
  ('eucalypt', 'Eucalypt', 150, '{"body":"#5f8f6e","roof":"#e9e4d8","stripe":"#e9e4d8"}', false),
  ('chalk', 'Chalk', 250, '{"body":"#eeebe4","roof":"#22272e","stripe":"#ff5a1f"}', true),
  ('night', 'Night Shift', 300, '{"body":"#22272e","roof":"#22272e","stripe":"#f2c230"}', false),
  ('surf', 'Surf Club', 400, '{"body":"#1fb3b0","roof":"#f3f1ec","stripe":"#e0482b"}', true),
  ('clay', 'Red Clay', 600, '{"body":"#b35a3c","roof":"#e7dcc4","stripe":"#e7dcc4"}', false)
on conflict (id) do nothing;

create table if not exists public.owned_paints (
  user_id uuid not null references public.profiles on delete cascade,
  paint_id text not null references public.paints on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, paint_id)
);
alter table public.owned_paints enable row level security;
drop policy if exists "own paints" on public.owned_paints;
create policy "own paints" on public.owned_paints for select using (user_id = auth.uid() or public.is_admin());

create table if not exists public.creator_applications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles on delete cascade,
  name text not null,
  why text not null,
  links text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reason text,
  created_at timestamptz not null default now()
);
alter table public.creator_applications enable row level security;
drop policy if exists "own applications" on public.creator_applications;
create policy "own applications" on public.creator_applications for select using (user_id = auth.uid() or public.is_admin());

create or replace function public.get_shop() returns table (
  id text, name text, price int, colors jsonb, livery_url text, creator text, creator_id uuid, featured boolean, sales int, created_at timestamptz, owned boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.price, p.colors, p.livery_url, pr.username, p.creator_id, p.featured, p.sales, p.created_at,
         p.price = 0 or exists (select 1 from owned_paints o where o.user_id = auth.uid() and o.paint_id = p.id)
  from paints p left join profiles pr on pr.id = p.creator_id
  where p.status = 'approved' order by p.featured desc, p.created_at desc
$$;

create or replace function public.get_wallet() returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles;
begin
  if auth.uid() is null then return null; end if;
  p := ensure_profile();
  return jsonb_build_object('coins', balance_of(auth.uid()), 'equipped', p.equipped_paint, 'role', p.role, 'username', p.username,
    'banned', p.banned, 'badges', p.badges,
    'owned', coalesce((select jsonb_agg(paint_id) from owned_paints where user_id = auth.uid()), '[]'::jsonb),
    'achievements', coalesce((select jsonb_agg(achievement_id) from user_achievements where user_id = auth.uid()), '[]'::jsonb),
    'application', (select status from creator_applications where user_id = auth.uid() order by id desc limit 1));
end $$;

create or replace function public.buy_paint(p_id text) returns int
language plpgsql security definer set search_path = public as $$
declare pt paints; bal int; uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Sign in to buy paints'; end if;
  if cfg('features')->>'shop' = 'false' then raise exception 'The shop is closed right now'; end if;
  perform pg_advisory_xact_lock(hashtext(uid::text));
  select * into pt from paints where id = p_id and status = 'approved';
  if pt.id is null then raise exception 'That paint is not for sale'; end if;
  if pt.price = 0 or exists (select 1 from owned_paints where user_id = uid and paint_id = p_id) then return balance_of(uid); end if;
  bal := balance_of(uid);
  if bal < pt.price then raise exception 'Not enough coins'; end if;
  insert into owned_paints (user_id, paint_id) values (uid, p_id);
  insert into coin_transactions (user_id, amount, reason, ref) values (uid, -pt.price, 'buy_paint', p_id);
  update paints set sales = sales + 1 where id = p_id;
  return bal - pt.price;
end $$;

create or replace function public.equip_paint(p_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform ensure_profile();
  if not exists (select 1 from paints where id = p_id and (price = 0 or exists (select 1 from owned_paints where user_id = auth.uid() and paint_id = p_id))) then
    raise exception 'You do not own that paint';
  end if;
  update profiles set equipped_paint = p_id where id = auth.uid();
end $$;

create or replace function public.set_username(p_name text) returns text
language plpgsql security definer set search_path = public as $$
declare w text;
begin
  perform ensure_profile();
  if p_name !~ '^[A-Za-z0-9_]{3,16}$' then raise exception 'Use 3 to 16 letters, numbers or _'; end if;
  for w in select jsonb_array_elements_text(cfg('profanity')) loop
    if position(w in lower(p_name)) > 0 then raise exception 'Pick a different name'; end if;
  end loop;
  if exists (select 1 from profiles where lower(username) = lower(p_name) and id <> auth.uid()) then raise exception 'That name is taken'; end if;
  update profiles set username = p_name where id = auth.uid();
  return p_name;
end $$;

create or replace function public.apply_creator(p_name text, p_why text, p_links text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform ensure_profile();
  if exists (select 1 from creator_applications where user_id = auth.uid() and status = 'pending') then raise exception 'Your application is already waiting for review'; end if;
  if length(p_why) < 10 then raise exception 'Tell us a bit more about why'; end if;
  insert into creator_applications (user_id, name, why, links) values (auth.uid(), left(p_name, 60), left(p_why, 1000), left(p_links, 500));
end $$;

create or replace function public.submit_paint(p_name text, p_colors jsonb, p_livery_url text, p_price int) returns text
language plpgsql security definer set search_path = public as $$
declare pid text := 'c-' || substr(encode(extensions.gen_random_bytes(6), 'hex'), 1, 10); p profiles;
begin
  p := ensure_profile();
  if p.role not in ('creator', 'admin') then raise exception 'Only approved creators can submit paints'; end if;
  if (select count(*) from paints where creator_id = auth.uid() and status = 'pending') >= 10 then raise exception 'You have 10 designs waiting already'; end if;
  insert into paints (id, name, price, colors, livery_url, creator_id, status)
  values (pid, left(p_name, 40), greatest(0, least(p_price, 5000)), p_colors, p_livery_url, auth.uid(), 'pending');
  return pid;
end $$;

create or replace function public.get_creator(p_user uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('username', pr.username,
    'designs', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'price', price, 'colors', colors, 'livery_url', livery_url, 'sales', sales) order by created_at desc)
                         from paints where creator_id = p_user and status = 'approved'), '[]'::jsonb),
    'sales', (select coalesce(sum(sales), 0) from paints where creator_id = p_user))
  from profiles pr where pr.id = p_user
$$;

-- Livery images (creators upload PNGs into their own folder)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('liveries', 'liveries', true, 524288, array['image/png'])
on conflict (id) do nothing;
drop policy if exists "liveries read" on storage.objects;
create policy "liveries read" on storage.objects for select using (bucket_id = 'liveries');
drop policy if exists "liveries creator upload" on storage.objects;
create policy "liveries creator upload" on storage.objects for insert to authenticated with check (
  bucket_id = 'liveries' and (storage.foldername(name))[1] = auth.uid()::text
  and exists (select 1 from public.profiles where id = auth.uid() and role in ('creator', 'admin'))
);

-- ── multiplayer results ─────────────────────────────────────────────────
create table if not exists public.mp_results (
  id bigint generated always as identity primary key,
  lobby text not null,
  user_id uuid not null references public.profiles on delete cascade,
  position int not null,
  players int not null,
  time_ms int,
  created_at timestamptz not null default now(),
  unique (lobby, user_id)
);
alter table public.mp_results enable row level security;
drop policy if exists "mp readable" on public.mp_results;
create policy "mp readable" on public.mp_results for select using (true);

create or replace function public.record_mp_result(p_lobby text, p_position int, p_players int, p_time_ms int) returns int
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); rw jsonb := cfg('coin_rewards'); c int := 0;
begin
  if uid is null then return 0; end if;
  perform ensure_profile();
  if p_players < 1 or p_players > 10 or p_position < 1 or p_position > p_players then raise exception 'Bad result'; end if;
  insert into mp_results (lobby, user_id, position, players, time_ms) values (left(p_lobby, 40), uid, p_position, p_players, p_time_ms)
  on conflict (lobby, user_id) do nothing;
  if not found then return 0; end if;
  if p_players >= 2 and p_position <= 3
     and (select count(*) from coin_transactions where user_id = uid and reason = 'mp_podium' and created_at > now() - interval '1 day') < (rw->>'mp_daily_cap')::int then
    c := award_coins(uid, (rw->'mp_podium'->>(p_position - 1))::int, 'mp_podium', p_lobby);
  end if;
  if p_players >= 2 and p_position = 1 then perform grant_achievement(uid, 'mp_win'); end if;
  return c;
end $$;

-- ── announcements, videos ───────────────────────────────────────────────
create table if not exists public.announcements (
  id bigint generated always as identity primary key,
  text text not null,
  kind text not null default 'info',
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.announcements enable row level security;
drop policy if exists "announcements readable" on public.announcements;
create policy "announcements readable" on public.announcements for select using (active or public.is_admin());

create table if not exists public.video_jobs (
  day date primary key,
  status text not null default 'queued' check (status in ('queued', 'rendering', 'done', 'failed')),
  url text,
  error text,
  settings jsonb,
  updated_at timestamptz not null default now()
);
alter table public.video_jobs enable row level security;
drop policy if exists "videos readable" on public.video_jobs;
create policy "videos readable" on public.video_jobs for select using (true);

create or replace function public.video_job_update(p_key text, p_day date, p_status text, p_url text default null, p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p_key, '') <> (select value from private.secrets where key = 'render_key') then raise exception 'Not allowed'; end if;
  insert into video_jobs (day, status, url, error, updated_at) values (p_day, p_status, p_url, p_error, now())
  on conflict (day) do update set status = excluded.status, url = coalesce(excluded.url, video_jobs.url), error = excluded.error, updated_at = now();
end $$;

-- Things every client reads on boot.
create or replace function public.get_public() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'day', current_day(),
    'features', cfg('features'),
    'maintenance', cfg('maintenance'),
    'videos', cfg('videos'),
    'coin_rewards', cfg('coin_rewards'),
    'physics_version', cfg('physics_version'),
    'announcement', (select jsonb_build_object('text', text, 'kind', kind) from announcements where active order by id desc limit 1),
    'season', (select jsonb_build_object('id', id, 'name', name, 'starts', starts, 'ends', ends) from seasons where status = 'active' order by id limit 1),
    'achievements', (select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'description', description) order by sort) from achievements)
  )
$$;

create or replace function public.get_season_board(p_season int default null, p_limit int default 100)
returns table (rank int, user_id uuid, username text, points int, me boolean)
language sql stable security definer set search_path = public as $$
  with s as (select coalesce(p_season, (select id from seasons where status = 'active' order by id limit 1)) as id),
  b as (
    select sp.user_id, sp.points, (row_number() over (order by sp.points desc, sp.user_id))::int as rank
    from season_points sp join profiles p on p.id = sp.user_id, s
    where sp.season_id = s.id and not p.is_bot and not p.banned
  )
  select b.rank, b.user_id, coalesce(p.username, 'Driver' || substr(b.user_id::text, 1, 4)), b.points, b.user_id = auth.uid()
  from b join profiles p on p.id = b.user_id
  where b.rank <= least(p_limit, 500) or b.user_id = auth.uid() order by b.rank
$$;

create or replace function public.get_profile(p_user uuid default null) returns jsonb
language sql stable security definer set search_path = public as $$
  with u as (select coalesce(p_user, auth.uid()) as id)
  select jsonb_build_object(
    'id', p.id, 'username', p.username, 'role', p.role, 'badges', p.badges, 'paint', p.equipped_paint, 'joined', p.created_at,
    'achievements', coalesce((select jsonb_agg(achievement_id) from user_achievements where user_id = p.id), '[]'::jsonb),
    'runs', (select count(*) from runs where user_id = p.id),
    'days', (select count(distinct day) from runs where user_id = p.id and kind = 'daily'),
    'best_rank', (select min(rank) from daily_results where user_id = p.id),
    'wins', (select count(*) from daily_results where user_id = p.id and rank = 1),
    'placements', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'rank', rank, 'time_ms', time_ms, 'points', points) order by day desc)
                            from (select * from daily_results where user_id = p.id order by day desc limit 30) x), '[]'::jsonb),
    'seasons', coalesce((select jsonb_agg(jsonb_build_object('season', s.name, 'points', sp.points) order by s.id desc)
                         from season_points sp join seasons s on s.id = sp.season_id where sp.user_id = p.id), '[]'::jsonb),
    'mp', (select jsonb_build_object('races', count(*), 'wins', count(*) filter (where position = 1), 'podiums', count(*) filter (where position <= 3),
                                     'avg', round(avg(position)::numeric, 2)) from mp_results where user_id = p.id)
  ) from profiles p, u where p.id = u.id
$$;

-- ── admin ───────────────────────────────────────────────────────────────
create or replace function public.admin_dashboard() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t text := 'daily-' || current_day();
begin
  perform require_admin();
  return jsonb_build_object(
    'day', current_day(),
    'players_today', (select count(distinct user_id) from runs where track_id = t),
    'runs_today', (select count(*) from runs where track_id = t),
    'signups_today', (select count(*) from profiles where created_at > now() - interval '1 day'),
    'users', (select count(*) from profiles),
    'flagged', (select count(*) from runs where status = 'flagged'),
    'pending_verify', (select count(*) from runs where status = 'pending'),
    'applications', (select count(*) from creator_applications where status = 'pending'),
    'paint_queue', (select count(*) from paints where status = 'pending'),
    'claim_code_used', not exists (select 1 from private.secrets where key = 'admin_claim_code'));
end $$;

create or replace function public.admin_flagged() returns table (
  run_id bigint, user_id uuid, username text, track_id text, time_ms int, reasons text[], created_at timestamptz, is_bot boolean, banned boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return query select r.id, r.user_id, p.username, r.track_id, r.time_ms, r.flag_reasons, r.created_at, p.is_bot, p.banned
    from runs r join profiles p on p.id = r.user_id where r.status = 'flagged' order by r.created_at desc limit 200;
end $$;

create or replace function public.admin_runs(p_track text) returns table (
  run_id bigint, user_id uuid, username text, time_ms int, status text, reasons text[], created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return query select r.id, r.user_id, p.username, r.time_ms, r.status, r.flag_reasons, r.created_at
    from runs r join profiles p on p.id = r.user_id where r.track_id = p_track order by r.time_ms limit 500;
end $$;

create or replace function public.admin_run_action(p_run bigint, p_action text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  update runs set status = case p_action when 'clear' then 'verified' when 'remove' then 'removed' when 'restore' then 'pending' when 'reject' then 'rejected' else status end
  where id = p_run;
  update flags set resolved_at = now(), resolution = p_action where run_id = p_run and resolved_at is null;
  perform audit('run_' || p_action, p_run::text);
end $$;

create or replace function public.admin_users(p_query text default '') returns table (
  id uuid, username text, role text, is_bot boolean, banned boolean, coins int, runs bigint, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return query select p.id, p.username, p.role, p.is_bot, p.banned, balance_of(p.id), (select count(*) from runs r where r.user_id = p.id), p.created_at
    from profiles p where p_query = '' or p.username ilike '%' || p_query || '%' or p.id::text like p_query || '%'
    order by p.created_at desc limit 100;
end $$;

create or replace function public.admin_user_action(p_user uuid, p_action text, p_arg text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  case p_action
    when 'ban' then update profiles set banned = true, ban_reason = p_arg where id = p_user;
    when 'unban' then update profiles set banned = false, ban_reason = null where id = p_user;
    when 'bot' then update profiles set is_bot = true where id = p_user;
    when 'unbot' then update profiles set is_bot = false where id = p_user;
    when 'role' then update profiles set role = p_arg where id = p_user;
    when 'reset_username' then update profiles set username = null where id = p_user;
    when 'coins' then insert into coin_transactions (user_id, amount, reason, ref)
                      values (p_user, split_part(p_arg, '|', 1)::int, 'admin', split_part(p_arg, '|', 2) || ' @' || now()::text);
    else raise exception 'Unknown action';
  end case;
  perform audit('user_' || p_action, p_user::text, jsonb_build_object('arg', p_arg));
end $$;

create or replace function public.admin_applications() returns table (
  id bigint, user_id uuid, username text, name text, why text, links text, status text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return query select a.id, a.user_id, p.username, a.name, a.why, a.links, a.status, a.created_at
    from creator_applications a join profiles p on p.id = a.user_id order by (a.status = 'pending') desc, a.created_at desc limit 200;
end $$;

create or replace function public.admin_review_application(p_id bigint, p_approve boolean, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare a creator_applications;
begin
  perform require_admin();
  select * into a from creator_applications where id = p_id;
  update creator_applications set status = case when p_approve then 'approved' else 'rejected' end, reason = p_reason where id = p_id;
  if p_approve then update profiles set role = 'creator' where id = a.user_id and role = 'player'; end if;
  perform audit(case when p_approve then 'creator_approve' else 'creator_reject' end, a.user_id::text, jsonb_build_object('reason', p_reason));
end $$;

create or replace function public.admin_paints(p_status text default 'pending') returns table (
  id text, name text, price int, colors jsonb, livery_url text, creator text, status text, featured boolean, sales int, reject_reason text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return query select p.id, p.name, p.price, p.colors, p.livery_url, pr.username, p.status, p.featured, p.sales, p.reject_reason, p.created_at
    from paints p left join profiles pr on pr.id = p.creator_id where p_status = 'all' or p.status = p_status order by p.created_at desc;
end $$;

create or replace function public.admin_paint_action(p_id text, p_action text, p_price int default null, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  case p_action
    when 'approve' then update paints set status = 'approved', price = coalesce(p_price, price), reject_reason = null where id = p_id;
    when 'reject' then update paints set status = 'rejected', reject_reason = p_reason where id = p_id;
    when 'remove' then update paints set status = 'removed' where id = p_id;
    when 'feature' then update paints set featured = true where id = p_id;
    when 'unfeature' then update paints set featured = false where id = p_id;
    when 'price' then update paints set price = p_price where id = p_id;
    else raise exception 'Unknown action';
  end case;
  perform audit('paint_' || p_action, p_id, jsonb_build_object('price', p_price, 'reason', p_reason));
end $$;

create or replace function public.admin_set_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  insert into settings (key, value, updated_at) values (p_key, p_value, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  perform audit('setting', p_key, p_value);
end $$;

create or replace function public.admin_settings() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return (select jsonb_object_agg(key, value) from settings);
end $$;

create or replace function public.admin_schedule(p_day date, p_location text, p_mutator text, p_track jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_day <= current_day() then raise exception 'Pick a future day'; end if;
  insert into daily (day, location, mutator, track, source, created_by) values (p_day, p_location, p_mutator, p_track, 'admin', auth.uid())
  on conflict (day) do update set location = excluded.location, mutator = excluded.mutator, track = excluded.track, source = 'admin', created_by = auth.uid();
  perform audit('schedule', p_day::text, jsonb_build_object('location', p_location, 'mutator', p_mutator, 'custom', p_track is not null));
end $$;

create or replace function public.admin_unschedule(p_day date) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  delete from daily where day = p_day and day > current_day();
  perform audit('unschedule', p_day::text);
end $$;

create or replace function public.admin_close_day(p_day date) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform require_admin();
  n := close_day(p_day);
  perform audit('close_day', p_day::text, jsonb_build_object('ranked', n));
  return n;
end $$;

create or replace function public.admin_season(p_id int, p_name text, p_starts date, p_ends date, p_rewards jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare sid int;
begin
  perform require_admin();
  if p_id is null then
    insert into seasons (name, starts, ends, rewards) values (p_name, p_starts, p_ends, p_rewards) returning id into sid;
  else
    update seasons set name = p_name, starts = p_starts, ends = p_ends, rewards = p_rewards where id = p_id returning id into sid;
  end if;
  perform audit('season_save', sid::text, jsonb_build_object('name', p_name, 'starts', p_starts, 'ends', p_ends));
  return sid;
end $$;

create or replace function public.admin_end_season(p_id int) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform require_admin();
  n := end_season(p_id);
  perform audit('season_end', p_id::text, jsonb_build_object('ranked', n));
  return n;
end $$;

create or replace function public.admin_coin_log(p_limit int default 200) returns table (
  id bigint, username text, amount int, reason text, ref text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return query select c.id, p.username, c.amount, c.reason, c.ref, c.created_at from coin_transactions c join profiles p on p.id = c.user_id
    order by c.id desc limit least(p_limit, 1000);
end $$;

create or replace function public.admin_audit_log(p_limit int default 200) returns table (
  id bigint, admin text, action text, target text, detail jsonb, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return query select a.id, p.username, a.action, a.target, a.detail, a.created_at from admin_audit_log a left join profiles p on p.id = a.admin_id
    order by a.id desc limit least(p_limit, 1000);
end $$;

create or replace function public.admin_announce(p_text text, p_kind text default 'info') returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  update announcements set active = false where active;
  if coalesce(trim(p_text), '') <> '' then insert into announcements (text, kind) values (left(p_text, 280), p_kind); end if;
  perform audit('announce', null, jsonb_build_object('text', p_text));
end $$;

create or replace function public.admin_render_key() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return (select value from private.secrets where key = 'render_key');
end $$;

-- ── who may call what ───────────────────────────────────────────────────
revoke execute on function public.award_coins(uuid, int, text, text) from public, anon, authenticated;
revoke execute on function public.grant_achievement(uuid, text) from public, anon, authenticated;
revoke execute on function public.close_day(date) from public, anon, authenticated;
revoke execute on function public.end_season(int) from public, anon, authenticated;
revoke execute on function public.nightly() from public, anon, authenticated;
revoke execute on function public.audit(text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.daily_seed(date) from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.balance_of(uuid) from public, anon, authenticated;
revoke execute on function public.ranked_board(text) from public, anon, authenticated;

-- ── schedule: close each day at 06:05 UTC (4:05 pm AEST) ─────────────────
select cron.unschedule(jobid) from cron.job where jobname = 'kerbdle-nightly';
select cron.schedule('kerbdle-nightly', '5 6 * * *', $$select public.nightly()$$);
-- Attempts per player per day (for "most attempts" in the daily video),
-- a day summary, and a higher leaderboard limit so the video can show everyone.
create table if not exists public.attempts (
  day date not null,
  user_id uuid not null references public.profiles on delete cascade,
  count int not null default 0,
  last_at timestamptz not null default now(),
  primary key (day, user_id)
);
alter table public.attempts enable row level security;
drop policy if exists "attempts readable" on public.attempts;
create policy "attempts readable" on public.attempts for select using (true);

create or replace function public.record_attempt(p_track text) returns int
language plpgsql security definer set search_path = public as $$
declare d date; c int;
begin
  if auth.uid() is null or p_track !~ '^daily-\d{4}-\d{2}-\d{2}$' then return 0; end if;
  d := substr(p_track, 7)::date;
  if d <> current_day() then return 0; end if;
  perform ensure_profile();
  insert into attempts (day, user_id, count) values (d, auth.uid(), 1)
  on conflict (day, user_id) do update set count = attempts.count + 1, last_at = now()
    where attempts.last_at < now() - interval '2 seconds'
  returning count into c;
  return coalesce(c, 0);
end $$;

create or replace function public.get_day_summary(p_day date) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'players', (select count(distinct r.user_id) from runs r where r.track_id = 'daily-' || p_day and r.kind = 'daily' and r.status in ('pending', 'verified')),
    'attempts', (select coalesce(sum(a.count), 0) from attempts a where a.day = p_day),
    'most', (select jsonb_build_object('username', coalesce(p.username, 'Driver' || substr(a.user_id::text, 1, 4)), 'count', a.count)
             from attempts a join profiles p on p.id = a.user_id
             where a.day = p_day and not p.is_bot and not p.banned order by a.count desc, a.last_at limit 1))
$$;

create or replace function public.get_leaderboard(p_track text, p_limit int default 100, p_offset int default 0)
returns table (rank int, run_id bigint, user_id uuid, username text, time_ms int, splits real[], status text, paint text, has_replay boolean, me boolean)
language sql stable security definer set search_path = public as $$
  select b.rank, b.run_id, b.user_id, coalesce(p.username, 'Driver' || substr(b.user_id::text, 1, 4)), b.time_ms, b.splits, b.status,
         p.equipped_paint, (select r.replay is not null from runs r where r.id = b.run_id), b.user_id = auth.uid()
  from ranked_board(p_track) b join profiles p on p.id = b.user_id
  where b.rank > p_offset and b.rank <= p_offset + least(p_limit, 1000)
     or b.user_id = auth.uid()
  order by b.rank
$$;
