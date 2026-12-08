-- Limits from the full project check (8 Dec 2026): one participant can't fill the free database
-- or spend the shared GitHub budget.

-- 1. Dispute evidence is capped like the message, and a participant may have at most 5 open disputes at once.
alter table public.disputes add constraint disputes_evidence_len check (evidence is null or length(evidence) <= 2000);

create function public.limit_open_disputes() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from disputes where user_id = new.user_id and status = 'open') >= 5 then
    raise exception 'You already have 5 open disputes. Please wait for the organisers to answer those first.';
  end if;
  return new;
end $$;
revoke execute on function public.limit_open_disputes() from public, anon, authenticated;
create trigger limit_open_disputes before insert on public.disputes for each row execute function public.limit_open_disputes();

-- 2. Track B submissions: each one costs GitHub requests from the shared hourly budget, so count them per person.
create table public.submit_attempts (
  user_id uuid not null references auth.users on delete cascade,
  at      timestamptz not null default now()
);
create index submit_attempts_user_at on public.submit_attempts (user_id, at);
alter table public.submit_attempts enable row level security;   -- no policies: never readable from the browser
grant all on public.submit_attempts to service_role;

-- records an attempt, forgets that person's attempts older than an hour, and returns how many they've made in the last hour
create function public.note_submit(uid uuid) returns int
language sql security definer set search_path = public as $$
  delete from submit_attempts where user_id = uid and at < now() - interval '1 hour';
  insert into submit_attempts (user_id) values (uid);
  select count(*)::int from submit_attempts where user_id = uid;
$$;
revoke execute on function public.note_submit(uuid) from public, anon, authenticated;
grant execute on function public.note_submit(uuid) to service_role;
