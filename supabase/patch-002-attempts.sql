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
