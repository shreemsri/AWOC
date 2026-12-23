-- The website's help bot (supabase/functions/ask). Adds a rate limit and nothing else:
-- no existing table, function or scoring rule changes.
-- Each question stores a hash of the visitor's IP address and the time, for two days, so the free Gemini quota
-- can't be used up by one visitor or by the whole site.

create table public.ask_usage (
  id  bigserial primary key,
  who text not null,                    -- sha256 of (salt | IP address); the address itself is never stored
  at  timestamptz not null default now()
);
create index ask_usage_who_at on public.ask_usage (who, at);
create index ask_usage_at on public.ask_usage (at);

alter table public.ask_usage enable row level security;   -- no policies: browsers can't read or write it
revoke all on public.ask_usage from anon, authenticated;
grant select, insert, delete on public.ask_usage to service_role;
grant usage on sequence public.ask_usage_id_seq to service_role;

-- 'ok' (and records the question), or why not: 'minute', 'day' (this visitor) or 'global' (the whole site, last 24 hours)
create or replace function public.ask_allow(p_who text, p_per_min int, p_per_day int, p_global_day int)
returns text language plpgsql security definer set search_path = public as $$
declare n_min int; n_day int; n_all int;
begin
  perform pg_advisory_xact_lock(hashtext('ask_allow'));   -- one check at a time, so bursts can't overshoot the limits
  if random() < 0.05 then delete from ask_usage where at < now() - interval '2 days'; end if;
  select count(*) filter (where at > now() - interval '1 minute'), count(*)
    into n_min, n_day from ask_usage where who = p_who and at > now() - interval '1 day';
  if n_min >= p_per_min then return 'minute'; end if;
  if n_day >= p_per_day then return 'day'; end if;
  select count(*) into n_all from ask_usage where at > now() - interval '1 day';
  if n_all >= p_global_day then return 'global'; end if;
  insert into ask_usage (who) values (p_who);
  return 'ok';
end $$;

revoke all on function public.ask_allow(text, int, int, int) from public, anon, authenticated;
grant execute on function public.ask_allow(text, int, int, int) to service_role;
