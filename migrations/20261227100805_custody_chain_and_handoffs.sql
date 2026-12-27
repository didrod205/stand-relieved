-- Who actually has the person, minute by minute, and the two-step handover.
--
-- custody is a chain. Each row starts at the exact instant the row before it ended,
-- and that is a foreign key, so a hole or an overlap cannot be stored. A row with no
-- member is a real answer too: nobody has confirmed.

create table public.custody (
  id                bigint generated always as identity primary key,
  home_id           uuid not null references public.homes(id) on delete cascade,
  member_id         uuid,
  started_at        timestamptz not null,
  ended_at          timestamptz,
  previous_ended_at timestamptz,
  unoffered         boolean not null default false,  -- taken over although nobody had offered
  during            tstzrange not null generated always as (tstzrange(started_at, ended_at)) stored,
  foreign key (home_id, member_id) references public.members (home_id, id),
  constraint custody_runs_forward check (ended_at > started_at),
  constraint custody_starts_where_the_last_ended check (previous_ended_at = started_at),
  constraint custody_end_once unique (home_id, ended_at),
  constraint custody_no_fork unique (home_id, previous_ended_at),
  constraint custody_no_hole foreign key (home_id, previous_ended_at) references public.custody (home_id, ended_at),
  constraint custody_one_at_a_time exclude using gist (home_id with =, during with &&)
);
create unique index custody_one_first_link on public.custody (home_id) where previous_ended_at is null;

-- Checked at commit: you may close a row only if somebody opens the next one in the
-- same transaction. "I left" on its own does not commit.
create function private.custody_must_stay_open() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.homes where id = new.home_id)
     and not exists (select 1 from public.custody where home_id = new.home_id and ended_at is null) then
    raise exception 'custody_must_stay_open: somebody has to take over before this can end'
      using errcode = 'integrity_constraint_violation';
  end if;
  return null;
end $$;
create constraint trigger custody_must_stay_open after insert or update on public.custody
  deferrable initially deferred for each row execute function private.custody_must_stay_open();

-- The record is append-only. The single edit allowed is closing the open row.
create function private.custody_is_a_record() returns trigger
  language plpgsql set search_path = '' as $$
begin
  if old.ended_at is not null or new.ended_at is null
     or (new.id, new.home_id, new.member_id, new.started_at, new.previous_ended_at, new.unoffered)
        is distinct from (old.id, old.home_id, old.member_id, old.started_at, old.previous_ended_at, old.unoffered) then
    raise exception 'custody_is_a_record: past custody cannot be rewritten'
      using errcode = 'integrity_constraint_violation';
  end if;
  return new;
end $$;
create trigger custody_is_a_record before update on public.custody
  for each row execute function private.custody_is_a_record();

create table public.handoffs (
  id          bigint generated always as identity primary key,
  home_id     uuid not null references public.homes(id) on delete cascade,
  custody_id  bigint not null references public.custody(id) on delete cascade,
  from_member uuid not null,
  to_member   uuid,          -- null: whoever comes first
  note        text not null default '' check (char_length(note) <= 500),
  status      text not null default 'offered' check (status in ('offered', 'accepted', 'declined', 'withdrawn')),
  offered_at  timestamptz not null default now(),
  answered_at timestamptz,
  answered_by uuid,
  foreign key (home_id, from_member) references public.members (home_id, id) on delete cascade,
  foreign key (home_id, to_member)   references public.members (home_id, id) on delete cascade,
  foreign key (home_id, answered_by) references public.members (home_id, id) on delete cascade,
  check (to_member <> from_member),
  check ((status = 'offered') = (answered_at is null))
);
create unique index handoffs_one_open_offer on public.handoffs (home_id) where status = 'offered';
create index handoffs_custody_idx on public.handoffs (custody_id);

alter table public.custody  enable row level security;
alter table public.handoffs enable row level security;
create policy "home_members_read" on public.custody for select to authenticated
  using (home_id in (select private.my_homes()));
create policy "home_members_read" on public.handoffs for select to authenticated
  using (home_id in (select private.my_homes()));
grant select on public.custody, public.handoffs to authenticated;

-- Close the open row and open the next one at the same instant. Callers hold the lock on homes.
create function private.pass_custody(p_home uuid, p_to uuid, p_unoffered boolean default false) returns void
  language plpgsql set search_path = '' as $$
declare
  cur public.custody;
  t   timestamptz;
begin
  select * into strict cur from public.custody where home_id = p_home and ended_at is null;
  -- clock_timestamp(), not now(): now() is when this transaction began, which can be
  -- before the row we are closing if we waited for the lock.
  t := greatest(clock_timestamp(), cur.started_at + interval '1 microsecond');
  update public.custody set ended_at = t where id = cur.id;
  insert into public.custody (home_id, member_id, started_at, previous_ended_at, unoffered)
    values (p_home, p_to, t, t, p_unoffered);
end $$;
revoke execute on all functions in schema private from public;

create function public.offer_handoff(p_home uuid, p_to uuid default null, p_note text default '') returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  me  uuid := private.my_member_id(p_home);
  cur public.custody;
begin
  if me is null then return jsonb_build_object('ok', false, 'reason', 'not_a_member'); end if;
  perform 1 from public.homes where id = p_home for update;
  select * into cur from public.custody where home_id = p_home and ended_at is null;
  if cur.member_id is distinct from me then return jsonb_build_object('ok', false, 'reason', 'not_holding'); end if;
  if p_to = me or (p_to is not null and not exists
       (select 1 from public.members where home_id = p_home and id = p_to)) then
    return jsonb_build_object('ok', false, 'reason', 'bad_recipient');
  end if;
  if exists (select 1 from public.handoffs where home_id = p_home and status = 'offered') then
    return jsonb_build_object('ok', false, 'reason', 'already_offered');
  end if;
  insert into public.handoffs (home_id, custody_id, from_member, to_member, note, offered_at)
    values (p_home, cur.id, me, p_to, left(coalesce(btrim(p_note), ''), 500), clock_timestamp());
  return jsonb_build_object('ok', true);   -- and nothing else has changed: the giver still has them
end $$;

create function public.answer_handoff(p_handoff bigint, p_answer text) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  o  public.handoffs;
  me uuid;
begin
  select * into o from public.handoffs where id = p_handoff;
  me := private.my_member_id(o.home_id);
  if o.id is null or me is null then return jsonb_build_object('ok', false, 'reason', 'not_a_member'); end if;
  perform 1 from public.homes where id = o.home_id for update;
  select * into o from public.handoffs where id = p_handoff;  -- read again, now that nobody else can change it
  if o.status <> 'offered' then
    return jsonb_build_object('ok', false, 'reason', 'already_' || o.status);
  end if;
  if p_answer = 'withdraw' then
    if me <> o.from_member then return jsonb_build_object('ok', false, 'reason', 'not_yours'); end if;
    update public.handoffs set status = 'withdrawn', answered_at = clock_timestamp(), answered_by = me where id = o.id;
  elsif me = o.from_member or (o.to_member is not null and o.to_member <> me) then
    return jsonb_build_object('ok', false, 'reason', 'not_for_you');
  elsif p_answer = 'decline' then
    if o.to_member is null then return jsonb_build_object('ok', false, 'reason', 'not_for_you'); end if;
    update public.handoffs set status = 'declined', answered_at = clock_timestamp(), answered_by = me where id = o.id;
  elsif p_answer = 'accept' then
    update public.handoffs set status = 'accepted', answered_at = clock_timestamp(), answered_by = me where id = o.id;
    perform private.pass_custody(o.home_id, me);
  else
    return jsonb_build_object('ok', false, 'reason', 'bad_answer');
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Going off without a successor is allowed only while nobody is needed.
create function public.stand_down(p_home uuid) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.my_member_id(p_home);
  t  timestamptz;
begin
  if me is null then return jsonb_build_object('ok', false, 'reason', 'not_a_member'); end if;
  perform 1 from public.homes where id = p_home for update;
  if not exists (select 1 from public.custody where home_id = p_home and ended_at is null and member_id = me) then
    return jsonb_build_object('ok', false, 'reason', 'not_holding');
  end if;
  t := clock_timestamp();
  if private.needed(p_home, tstzrange(t, t + interval '1 minute')) <> '{}'::tstzmultirange then
    return jsonb_build_object('ok', false, 'reason', 'still_needed');
  end if;
  update public.handoffs set status = 'withdrawn', answered_at = t, answered_by = me
   where home_id = p_home and status = 'offered';
  perform private.pass_custody(p_home, null);
  return jsonb_build_object('ok', true);
end $$;

-- "I'm here", when nobody has confirmed. With p_instead it also works while somebody else
-- is on: their phone is dead, or they left. That is safe in the one way that matters, since
-- the person saying it is there, and the record says that it was not offered.
create function public.start_watch(p_home uuid, p_instead boolean default false) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  me  uuid := private.my_member_id(p_home);
  cur public.custody;
begin
  if me is null then return jsonb_build_object('ok', false, 'reason', 'not_a_member'); end if;
  perform 1 from public.homes where id = p_home for update;
  select * into cur from public.custody where home_id = p_home and ended_at is null;
  if cur.member_id = me then return jsonb_build_object('ok', false, 'reason', 'already_yours'); end if;
  if cur.member_id is not null and not coalesce(p_instead, false) then
    return jsonb_build_object('ok', false, 'reason', 'somebody_has_them');
  end if;
  update public.handoffs set status = 'withdrawn', answered_at = clock_timestamp(), answered_by = me
   where home_id = p_home and status = 'offered';
  perform private.pass_custody(p_home, me, cur.member_id is not null);
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.offer_handoff(uuid, uuid, text), public.answer_handoff(bigint, text),
  public.stand_down(uuid), public.start_watch(uuid, boolean) from public;
grant execute on function public.offer_handoff(uuid, uuid, text), public.answer_handoff(bigint, text),
  public.stand_down(uuid), public.start_watch(uuid, boolean) to authenticated;
