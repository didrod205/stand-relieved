-- Count minutes the way the clocks on the screen show them. Rounding made 3:28:40 read
-- as "29 min past the plan" next to a clock that said 3:28.
create or replace function private.minutes(p tstzmultirange) returns int
  language sql immutable set search_path = '' as $$
  select coalesce(sum(floor(extract(epoch from upper(r)) / 60) - floor(extract(epoch from lower(r)) / 60)), 0)::int
    from unnest(p) r
$$;
