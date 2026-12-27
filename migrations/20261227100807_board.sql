-- Setting up a home, and the one read the screen makes.

create function private.write_needs(p_home uuid, p_needs jsonb) returns void
  language plpgsql set search_path = '' as $$
begin
  if jsonb_typeof(p_needs) <> 'array' or jsonb_array_length(p_needs) > 28 then
    raise exception 'bad_needs' using errcode = 'check_violation';
  end if;
  delete from public.needs where home_id = p_home;
  insert into public.needs (home_id, dow, starts, ends)
    select p_home, x.dow, x.starts, x.ends
      from jsonb_to_recordset(p_needs) as x(dow smallint, starts time, ends time);
end $$;
revoke execute on function private.write_needs(uuid, jsonb) from public;

create function public.create_home(p_person text, p_tz text, p_name text, p_needs jsonb, p_here boolean) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  uid text := (select auth.uid());
  h   uuid;
  m   uuid;
begin
  if uid is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) then
    return jsonb_build_object('ok', false, 'reason', 'bad_time_zone');
  end if;
  if (select count(*) from public.members where user_id = uid) >= 5 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_homes');
  end if;
  insert into public.homes (person, tz) values (btrim(p_person), p_tz) returning id into h;
  insert into public.members (home_id, user_id, name, role) values (h, uid, btrim(p_name), 'organizer') returning id into m;
  perform private.write_needs(h, p_needs);
  insert into public.custody (home_id, member_id, started_at)
    values (h, case when p_here then m end, clock_timestamp());
  return jsonb_build_object('ok', true, 'home', h);
end $$;

create function private.is_organizer(p_home uuid) returns boolean
  language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members
                  where home_id = p_home and user_id = (select auth.uid()) and role = 'organizer')
$$;
revoke execute on function private.is_organizer(uuid) from public;

create function public.set_needs(p_home uuid, p_needs jsonb) returns jsonb
  language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_organizer(p_home) then return jsonb_build_object('ok', false, 'reason', 'not_the_organizer'); end if;
  perform 1 from public.homes where id = p_home for update;
  perform private.write_needs(p_home, p_needs);
  return jsonb_build_object('ok', true);
end $$;

create function public.invite_code(p_home uuid) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  i public.invites;
begin
  if not private.is_organizer(p_home) then return jsonb_build_object('ok', false, 'reason', 'not_the_organizer'); end if;
  delete from public.invites where home_id = p_home and expires_at < now();
  insert into public.invites (home_id) values (p_home) on conflict (home_id) do nothing;
  select * into i from public.invites where home_id = p_home;
  return jsonb_build_object('ok', true, 'code', i.code, 'expires_at', i.expires_at);
end $$;

create function public.join_home(p_code uuid, p_name text) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  uid text := (select auth.uid());
  h   uuid;
begin
  if uid is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  select home_id into h from public.invites where code = p_code and expires_at > now();
  if h is null then return jsonb_build_object('ok', false, 'reason', 'bad_invite'); end if;
  perform 1 from public.homes where id = h for update;
  if exists (select 1 from public.members where home_id = h and user_id = uid) then
    return jsonb_build_object('ok', true, 'home', h);
  end if;
  if (select count(*) from public.members where home_id = h) >= 12 then
    return jsonb_build_object('ok', false, 'reason', 'home_full');
  end if;
  insert into public.members (home_id, user_id, name) values (h, uid, btrim(p_name));
  return jsonb_build_object('ok', true, 'home', h);
end $$;

create function public.delete_home(p_home uuid) returns jsonb
  language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_organizer(p_home) then return jsonb_build_object('ok', false, 'reason', 'not_the_organizer'); end if;
  delete from public.homes where id = p_home;
  return jsonb_build_object('ok', true);
end $$;

-- Everything one screen shows, from one snapshot. Runs as the caller, so RLS decides:
-- for somebody outside the home it returns null.
create function public.board(p_home uuid) returns jsonb
  language plpgsql stable set search_path = '' as $$
declare
  h     public.homes;
  me    uuid := private.my_member_id(p_home);
  t     timestamptz := date_trunc('minute', now());
  day0  timestamptz;
  win   tstzrange;
  cur   public.custody;
  need  tstzmultirange;
  open_ tstzmultirange;
  mine  tstzmultirange;     -- the holder's own planned hours
  since timestamptz;
  st    text;
begin
  select * into h from public.homes where id = p_home;
  if h.id is null or me is null then return null; end if;

  day0  := private.wall_start((now() at time zone h.tz)::date::timestamp, h.tz);
  win   := tstzrange(day0, private.wall_start(((now() at time zone h.tz)::date + 7)::timestamp, h.tz));
  need  := private.needed(p_home, win);
  open_ := private.open_hours(p_home, tstzrange(t, upper(win)));
  select * into cur from public.custody where home_id = p_home and ended_at is null;
  select coalesce(range_agg(during), '{}'::tstzmultirange) into mine
    from public.shifts where home_id = p_home and member_id = cur.member_id;

  if cur.member_id is null then
    st := case when need @> now() then 'unconfirmed' else 'not_needed' end;
  elsif mine @> now() then
    st := 'on_plan';
  elsif not need @> now() then
    st := 'free_to_go';
  else
    st := 'held_over';
    -- Held over since the plan let them go, or since they took over if they were never on it.
    select greatest(max(upper(r)), cur.started_at) into since
      from unnest(mine) r where upper(r) <= now() and upper(r) > cur.started_at;
    since := coalesce(since, cur.started_at);
  end if;

  return jsonb_build_object(
    'now', now(),
    'home', jsonb_build_object('id', h.id, 'person', h.person, 'tz', h.tz),
    'me', me,
    'members', (select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'role', m.role) order by m.created_at, m.id)
                  from public.members m where m.home_id = p_home),
    'state', st,
    'holder', cur.member_id,
    'holder_since', cur.started_at,
    'held_over_since', since,
    -- Who the plan expects right now, if it is not the person who has them.
    'expected', (select s.member_id from public.shifts s
                  where s.home_id = p_home and s.during @> now() and s.member_id is distinct from cur.member_id
                  order by lower(s.during) desc, s.id limit 1),
    'expected_from', (select lower(s.during) from public.shifts s
                  where s.home_id = p_home and s.during @> now() and s.member_id is distinct from cur.member_id
                  order by lower(s.during) desc, s.id limit 1),
    'offer', (select jsonb_build_object('id', o.id, 'from', o.from_member, 'to', o.to_member, 'note', o.note, 'offered_at', o.offered_at)
                from public.handoffs o where o.home_id = p_home and o.status = 'offered'),
    'declined', (select jsonb_build_object('by', o.answered_by, 'at', o.answered_at)
                from public.handoffs o where o.custody_id = cur.id and o.status = 'declined'
                order by o.id desc limit 1),
    'from', lower(win), 'to', upper(win),
    'needed', (select coalesce(jsonb_agg(jsonb_build_array(lower(r), upper(r)) order by lower(r)), '[]') from unnest(need) r),
    'needed_minutes', private.minutes(need * tstzmultirange(tstzrange(t, upper(win)))),
    'open_minutes', private.minutes(open_),
    -- Each open stretch, and whose evening it takes: the person who is there when it starts.
    'open', (select coalesce(jsonb_agg(jsonb_build_object(
                'from', lower(r), 'to', upper(r),
                'falls_on', coalesce(
                   (select s.member_id from public.shifts s
                     where s.home_id = p_home and upper(s.during) = lower(r)
                     order by s.id desc limit 1),
                   case when lower(r) <= now() then cur.member_id end)) order by lower(r)), '[]')
              from unnest(open_) r),
    'shifts', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'member', s.member_id,
                  'from', lower(s.during), 'to', upper(s.during)) order by lower(s.during), s.id), '[]')
                from public.shifts s where s.home_id = p_home and s.during && win),
    'custody', (select coalesce(jsonb_agg(jsonb_build_object('member', c.member_id, 'from', c.started_at, 'to', c.ended_at,
                    'beyond_plan', c.beyond, 'unoffered', c.unoffered) order by c.started_at desc), '[]')
                from (select k.*, case when k.member_id is null then 0 else private.minutes(
                         private.needed(p_home, tstzrange(greatest(k.started_at, now() - interval '7 days'), greatest(coalesce(k.ended_at, now()), k.started_at)))
                         - coalesce((select range_agg(s.during) from public.shifts s
                                      where s.home_id = p_home and s.member_id = k.member_id), '{}'::tstzmultirange)) end as beyond
                        from public.custody k where k.home_id = p_home and k.during && tstzrange(now() - interval '7 days', null)
                       order by k.started_at desc limit 40) c),
    'needs', (select coalesce(jsonb_agg(jsonb_build_object('dow', n.dow, 'starts', n.starts, 'ends', n.ends) order by n.dow, n.starts), '[]')
                from public.needs n where n.home_id = p_home)
  );
end $$;

revoke execute on function public.create_home(text, text, text, jsonb, boolean), public.set_needs(uuid, jsonb),
  public.invite_code(uuid), public.join_home(uuid, text), public.delete_home(uuid), public.board(uuid) from public;
grant execute on function public.create_home(text, text, text, jsonb, boolean), public.set_needs(uuid, jsonb),
  public.invite_code(uuid), public.join_home(uuid, text), public.delete_home(uuid), public.board(uuid) to authenticated;
