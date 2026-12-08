-- health() is public so the daily GitHub check (which prints it to public Actions logs) can read it with the anon key.
-- Only staff now see the details: the last error text, GitHub budget, queue size and participant count.
create or replace function public.health() returns json
language sql stable security definer set search_path = public as $$
  select case when is_staff() then json_build_object(
    'now', now(),
    'last_sweep', s.last_run, 'last_detect', s.last_detect, 'last_webhook', s.last_webhook, 'last_publish', s.last_publish,
    'github_remaining', s.gh_remaining, 'last_error', s.last_error, 'last_error_at', s.last_error_at,
    'queue', (select count(*) from contributions where stage in ('awaiting_review', 'awaiting_second')),
    'participants', (select count(*) from participants))
  else json_build_object('now', now(), 'last_sweep', s.last_run, 'last_publish', s.last_publish) end
  from sweep_state s where s.id = 1
$$;
