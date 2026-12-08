-- Dry run (16–24 Jan): with the server setting DRY_RUN_FROM, PRs opened in January count until 1 Feb, so every path
-- can be tested (see BACKEND.md). From 1 Feb the sweep calls clear_dry_run() on every run. Outside a dry run the rules
-- never accept a contribution opened before 1 Feb, so anything opened before then is dry-run data and is removed:
-- its decisions, disputes about it, and the leaderboard built from it. Participants and their Unstop links stay.
create function public.clear_dry_run() returns int
language plpgsql security definer set search_path = public as $$
declare n int; opens constant timestamptz := '2027-02-01 00:00:00+05:30';
begin
  if now() < opens then return 0; end if;
  delete from disputes where contribution_id in (select id from contributions where opened_at < opens);
  delete from contributions where opened_at < opens;          -- decisions go with them (on delete cascade)
  get diagnostics n = row_count;
  if n > 0 then
    delete from leaderboard where true;                       -- rebuilt by the next publish
    delete from publishes where published_at < opens;
    update sweep_state set last_publish = null where id = 1 and last_publish < opens;
  end if;
  delete from repo_stars where recorded_at < opens;
  delete from orgs o where o.slug = 'awoc-dry-run'           -- the test org, if one was added for the dry run
   and not exists (select 1 from contributions c where c.org_slug = o.slug);
  return n;
end $$;
revoke execute on function public.clear_dry_run() from public, anon, authenticated;
grant execute on function public.clear_dry_run() to service_role;
