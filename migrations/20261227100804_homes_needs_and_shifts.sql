-- homes, the hours somebody is needed, and who has taken them

create extension if not exists "btree_gist" with schema extensions cascade;
create schema private;

create table public.homes (
  id         uuid primary key default gen_random_uuid(),
  person     text not null check (char_length(btrim(person)) between 1 and 60),
  tz         text not null,
  created_at timestamptz not null default now()
);

create table public.members (
  id         uuid primary key default gen_random_uuid(),
  home_id    uuid not null references public.homes(id) on delete cascade,
  user_id    text references auth."user"(id) on delete set null,
  name       text not null check (char_length(btrim(name)) between 1 and 40),
  role       text not null default 'helper' check (role in ('organizer', 'helper')),
  created_at timestamptz not null default now(),
  unique (home_id, id),
  unique (home_id, user_id)
);
create index members_user_idx on public.members (user_id);

create table public.invites (
  home_id    uuid primary key references public.homes(id) on delete cascade,
  code       uuid not null unique default gen_random_uuid(),
  expires_at timestamptz not null default now() + interval '7 days'
);

-- Wall-clock rules in the home's own time zone. ends <= starts runs past midnight;
-- 00:00 to 00:00 is the whole day.
create table public.needs (
  id      bigint generated always as identity primary key,
  home_id uuid not null references public.homes(id) on delete cascade,
  dow     smallint not null check (dow between 1 and 7),  -- 1 = Monday
  starts  time not null,
  ends    time not null
);
create index needs_home_idx on public.needs (home_id);

create table public.shifts (
  id         bigint generated always as identity primary key,
  home_id    uuid not null references public.homes(id) on delete cascade,
  member_id  uuid not null,
  during     tstzrange not null,
  created_at timestamptz not null default now(),
  foreign key (home_id, member_id) references public.members (home_id, id) on delete cascade,
  constraint shift_is_a_real_range check (
    not isempty(during) and lower_inc(during) and not upper_inc(during)
    and lower(during) is not null and upper(during) is not null
    and upper(during) - lower(during) <= interval '24 hours'
  ),
  -- One person cannot be booked twice for the same minute.
  constraint one_person_one_place exclude using gist (member_id with =, during with &&)
);
create index shifts_home_during_idx on public.shifts using gist (home_id, during);

-- Which homes is the caller in? Read past RLS once, here, so that the policy on
-- members does not have to read members (42P17, infinite recursion).
create function private.my_homes() returns setof uuid
  language sql stable security definer set search_path = ''
  as $$ select home_id from public.members where user_id = (select auth.uid()) $$;

create function private.my_member_id(p_home uuid) returns uuid
  language sql stable security definer set search_path = ''
  as $$ select id from public.members where home_id = p_home and user_id = (select auth.uid()) $$;

revoke execute on all functions in schema private from public;
grant usage on schema private to authenticated;
grant execute on function private.my_homes(), private.my_member_id(uuid) to authenticated;

alter table public.homes   enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.needs   enable row level security;
alter table public.shifts  enable row level security;

create policy "home_members_read" on public.homes for select to authenticated
  using (id in (select private.my_homes()));
create policy "home_members_read" on public.members for select to authenticated
  using (home_id in (select private.my_homes()));
create policy "home_members_read" on public.needs for select to authenticated
  using (home_id in (select private.my_homes()));
create policy "home_members_read" on public.shifts for select to authenticated
  using (home_id in (select private.my_homes()));
-- invites has no policy on purpose: codes leave only through invite_code().

-- Reads only. There is no insert, update or delete grant on any table: every write
-- goes through one of the functions below, which check the caller first.
grant select on public.homes, public.needs, public.shifts to authenticated;
grant select (id, home_id, name, role, created_at) on public.members to authenticated;

-- ---------------------------------------------------------------- wall clock

-- The first instant at which the clock on the wall reads p_local or later.
create function private.wall_start(p_local timestamp, p_tz text) returns timestamptz
  language plpgsql stable set search_path = '' as $$
declare
  t timestamptz := p_local at time zone p_tz;
begin
  if (t at time zone p_tz) <> p_local then
    -- Clocks jumped over this time. Use the moment of the jump.
    return (select min(g) from generate_series(
              date_bin('15 minutes', t, timestamptz '2000-01-01 00:00+00') - interval '3 hours',
              t + interval '3 hours', interval '15 minutes') g
            where (g at time zone p_tz) >= p_local);
  end if;
  -- Clocks went back over this time, so it happens twice. Use the first.
  return (select min(t + d) from unnest(array[
            '-2 hours', '-1 hour', '-30 minutes', '0', '30 minutes', '1 hour', '2 hours']::interval[]) d
          where ((t + d) at time zone p_tz) = p_local);
end $$;

-- The instant after which the clock on the wall never again reads earlier than p_local.
create function private.wall_end(p_local timestamp, p_tz text) returns timestamptz
  language plpgsql stable set search_path = '' as $$
declare
  first_t timestamptz := private.wall_start(p_local, p_tz);
  last_t  timestamptz;
begin
  if (first_t at time zone p_tz) <> p_local then
    return first_t;
  end if;
  select max(first_t + d) into last_t
    from unnest(array['0', '30 minutes', '1 hour', '2 hours']::interval[]) d
   where ((first_t + d) at time zone p_tz) = p_local;
  if ((last_t - interval '1 minute') at time zone p_tz) < p_local then
    return last_t;
  end if;
  return first_t;
end $$;

-- ------------------------------------------------------- needed, taken, open

create function private.needed(p_home uuid, p_win tstzrange) returns tstzmultirange
  language sql stable set search_path = '' as $$
  select coalesce(range_agg(r.span), '{}'::tstzmultirange) * tstzmultirange(p_win)
    from public.homes h
    join public.needs n on n.home_id = h.id
   cross join lateral generate_series(
           (lower(p_win) at time zone h.tz)::date - 1,
           (upper(p_win) at time zone h.tz)::date, interval '1 day') day
   cross join lateral (select
           private.wall_start(day::date + n.starts, h.tz) as a,
           private.wall_end(day::date + n.ends
             + case when n.ends <= n.starts then interval '1 day' else interval '0' end, h.tz) as b) x
   cross join lateral (select case when x.a < x.b then tstzrange(x.a, x.b) else 'empty'::tstzrange end as span) r
   where h.id = p_home and extract(isodow from day) = n.dow
$$;

-- The heart of the app: needed hours minus taken hours.
create function private.open_hours(p_home uuid, p_win tstzrange) returns tstzmultirange
  language sql stable set search_path = '' as $$
  select private.needed(p_home, p_win)
       - coalesce((select range_agg(s.during) from public.shifts s
                    where s.home_id = p_home and s.during && p_win), '{}'::tstzmultirange)
$$;

create function private.minutes(p tstzmultirange) returns int
  language sql immutable set search_path = '' as $$
  select coalesce(round(extract(epoch from sum(upper(r) - lower(r))) / 60), 0)::int from unnest(p) r
$$;

revoke execute on all functions in schema private from public;
grant execute on function private.wall_start(timestamp, text), private.wall_end(timestamp, text),
  private.needed(uuid, tstzrange), private.open_hours(uuid, tstzrange),
  private.minutes(tstzmultirange) to authenticated;

-- ------------------------------------------------------------ taking hours

-- You can only take hours for yourself, and only hours that are open right now.
-- p_weeks repeats the same wall-clock hours in the following weeks, and skips any week
-- in which they are no longer open.
create function public.take_hours(p_home uuid, p_from timestamptz, p_to timestamptz, p_weeks int default 1) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  me    uuid := private.my_member_id(p_home);
  zone  text;
  start timestamptz;
  span  tstzrange;
  again tstzrange;
  taken int := 1;
begin
  if me is null then return jsonb_build_object('ok', false, 'reason', 'not_a_member'); end if;
  select tz into zone from public.homes where id = p_home for update;  -- one change per home at a time
  start := greatest(date_trunc('minute', p_from), date_trunc('minute', clock_timestamp()));
  if p_from is null or p_to is null or date_trunc('minute', p_to) <= start then
    return jsonb_build_object('ok', false, 'reason', 'empty_range');
  end if;
  span := tstzrange(start, date_trunc('minute', p_to));
  if upper(span) - lower(span) > interval '24 hours' then
    return jsonb_build_object('ok', false, 'reason', 'too_long');
  end if;
  if not span <@ private.open_hours(p_home, span) then
    return jsonb_build_object('ok', false, 'reason', 'not_open');
  end if;
  insert into public.shifts (home_id, member_id, during) values (p_home, me, span);
  for k in 1 .. least(greatest(coalesce(p_weeks, 1), 1), 8) - 1 loop
    again := tstzrange(
      private.wall_start((lower(span) at time zone zone) + k * interval '7 days', zone),
      private.wall_end((upper(span) at time zone zone) + k * interval '7 days', zone));
    -- 25 h happens when the clocks go back during a full day; that week is skipped too.
    if upper(again) - lower(again) <= interval '24 hours' and again <@ private.open_hours(p_home, again) then
      insert into public.shifts (home_id, member_id, during) values (p_home, me, again);
      taken := taken + 1;
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'taken', taken);
end $$;

-- Giving hours back opens them again at once. Hours already worked stay on the record.
create function public.give_back(p_shift bigint) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  s   public.shifts;
  cut timestamptz;
begin
  select * into s from public.shifts where id = p_shift;
  if s.id is null or s.member_id is distinct from private.my_member_id(s.home_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_yours');
  end if;
  perform 1 from public.homes where id = s.home_id for update;
  cut := date_trunc('minute', clock_timestamp());
  if upper(s.during) <= cut then return jsonb_build_object('ok', false, 'reason', 'already_over'); end if;
  if lower(s.during) >= cut then
    delete from public.shifts where id = s.id;
  else
    update public.shifts set during = tstzrange(lower(s.during), cut) where id = s.id;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- A new function is executable by PUBLIC in stock Postgres. Say who may call it.
revoke execute on function public.take_hours(uuid, timestamptz, timestamptz, int), public.give_back(bigint) from public;
grant execute on function public.take_hours(uuid, timestamptz, timestamptz, int), public.give_back(bigint) to authenticated;
