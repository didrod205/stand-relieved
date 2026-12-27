-- "Ask the family": a link to one open stretch, to paste into whatever chat a family uses.
-- The link holds a random code and nothing else. It is not a key: only people who are
-- already in the home get an answer, and everybody else gets the same null as for a typo.

create table public.asks (
  code       uuid primary key default gen_random_uuid(),
  home_id    uuid not null references public.homes(id) on delete cascade,
  during     tstzrange not null,
  created_at timestamptz not null default now(),
  constraint one_link_per_stretch unique (home_id, during)
);
alter table public.asks enable row level security;
-- No policy and no grant on purpose: codes leave through ask_family(), answers through open_ask().

create function public.ask_family(p_home uuid, p_from timestamptz, p_to timestamptz) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  span tstzrange;
  c    uuid;
begin
  if private.my_member_id(p_home) is null then return jsonb_build_object('ok', false, 'reason', 'not_a_member'); end if;
  perform 1 from public.homes where id = p_home for update;
  if p_from is null or p_to is null or p_to <= greatest(p_from, clock_timestamp()) or p_to - p_from > interval '8 days' then
    return jsonb_build_object('ok', false, 'reason', 'empty_range');
  end if;
  -- A stretch that is already running starts now, not at the minute the screen was drawn.
  span := tstzrange(greatest(date_trunc('minute', p_from), date_trunc('minute', clock_timestamp())), date_trunc('minute', p_to));
  if isempty(span) or not span <@ private.open_hours(p_home, span) then
    return jsonb_build_object('ok', false, 'reason', 'not_open');
  end if;
  delete from public.asks where home_id = p_home and upper(during) <= now();
  insert into public.asks (home_id, during) values (p_home, span) on conflict (home_id, during) do nothing;
  select code into c from public.asks where home_id = p_home and during = span;
  return jsonb_build_object('ok', true, 'code', c);
end $$;

-- What is still open of the stretch somebody asked about.
create function public.open_ask(p_code uuid) returns jsonb
  language plpgsql stable security definer set search_path = '' as $$
declare
  a public.asks;
  w tstzrange;
begin
  select * into a from public.asks where code = p_code;
  if a.code is null or private.my_member_id(a.home_id) is null then return null; end if;
  w := a.during * tstzrange(date_trunc('minute', now()), null);
  return jsonb_build_object('home', a.home_id, 'over', isempty(w), 'open',
    case when isempty(w) then '[]'::jsonb else
      (select coalesce(jsonb_agg(jsonb_build_object('from', lower(r), 'to', upper(r)) order by lower(r)), '[]')
         from unnest(private.open_hours(a.home_id, w)) r) end);
end $$;

revoke execute on function public.ask_family(uuid, timestamptz, timestamptz), public.open_ask(uuid) from public;
grant execute on function public.ask_family(uuid, timestamptz, timestamptz), public.open_ask(uuid) to authenticated;
