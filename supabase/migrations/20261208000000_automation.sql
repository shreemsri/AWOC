-- Automation: less manual work, same rules.
--  * clean contributions are approved automatically; mentors review flagged, L3, hand-applied and a random 10%
--  * the leaderboard publishes itself every night (a lead can still publish by hand)
--  * participants can type their Unstop ID and show as unverified until an import confirms it
--  * health data for /admin and the daily check
--  * the sweep runs every 10 minutes from pg_cron; its secret lives in Vault, never in this file

-- ---------- unverified Unstop IDs ----------
alter table public.participants add column unstop_claimed text;

-- ---------- review sampling and system decisions ----------
-- fixed when the contribution is created, so nobody can predict or change which ones a mentor sees
alter table public.contributions add column sampled boolean not null default (random() < 0.1);
alter table public.decisions alter column mentor_id drop not null;   -- null = decided automatically

-- the review queue sorts by stage then age; flags and the nightly job group by participant and repo
drop index if exists public.contributions_stage;
create index contributions_queue on public.contributions (stage, created_at);
create index contributions_user_repo on public.contributions (user_id, repo, merged_at);

alter table public.leaderboard add column verified boolean not null default true;

-- ---------- health ----------
alter table public.sweep_state
  add column last_webhook timestamptz,
  add column last_detect  timestamptz,
  add column last_publish timestamptz,
  add column gh_remaining int,
  add column last_error   text,
  add column last_error_at timestamptz;

-- ---------- automatic approval ----------
-- Approves at the suggested level when nothing needs a human:
--   merged (not hand-applied), no warning flags, not picked for the 10% spot-check,
--   Track A with a labelled issue (no flags means it has one), Track B at L1 or L2 (L3 always needs two mentors),
--   merged over 24 hours ago so the day's flags (many PRs, similar diffs) have had time to appear.
create function public.auto_approve() returns int
language plpgsql security definer set search_path = public as $$
declare c contributions; pts int; n int := 0;
begin
  perform refresh_flags();
  for c in
    select * from contributions
     where stage = 'awaiting_review' and not sampled and not hand_applied and cardinality(flags) = 0
       and merged_at < now() - interval '24 hours'
       and suggested_level is not null
       and ((track = 'A' and issue_label is not null and suggested_points > 0)
         or (track = 'B' and suggested_level in (1, 2) and org_level is not null))
     order by id
     for update skip locked
  loop
    pts := points_for(c.track, c.org_level, c.suggested_level);
    update contributions set stage = 'approved', level = c.suggested_level, points = pts, decided_at = now() where id = c.id;
    insert into decisions (contribution_id, mentor_id, outcome, level, points, note)
    values (c.id, null, 'approve', c.suggested_level, pts,
            'Approved automatically: merged by the maintainer, no warning flags, '
            || case when c.track = 'A' then 'issue labelled ' || c.issue_label else 'size suggests L' || c.suggested_level end);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------- publish: a lead from /admin, or the nightly job (by_user null) ----------
-- Verified participants always appear; unverified ones (typed Unstop ID not yet in an import) appear
-- with a badge until disputes close on 7 Mar, after which only verified participants are ranked.
create or replace function public.publish_leaderboard(by_user uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int; t timestamptz := now(); show_unverified boolean := now() < '2027-03-08 00:00:00+05:30';
begin
  if by_user is not null and not exists (select 1 from staff where user_id = by_user and role in ('lead', 'organiser')) then
    raise exception 'Only a mentor lead or organiser can publish';
  end if;
  update contributions set published_at = t where published_at is null and stage in ('approved', 'rejected', 'bad_faith');
  delete from leaderboard where true;
  insert into leaderboard (track, user_id, login, name, avatar_url, points, approved, rank, published_at, verified)
  select track, user_id, github_login, name, avatar_url, pts, approved, rank() over (partition by track order by pts desc), t, verified
    from (select c.track, p.user_id, p.github_login, p.name, p.avatar_url, sum(c.points) as pts,
                 count(*) filter (where c.stage = 'approved') as approved, p.unstop_id is not null as verified
            from contributions c join participants p using (user_id)
           where c.published_at is not null and c.stage in ('approved', 'bad_faith')
             and (p.unstop_id is not null or (show_unverified and p.unstop_claimed is not null))
           group by c.track, p.user_id) s;
  get diagnostics n = row_count;
  insert into publishes (published_by, published_at, rows) values (by_user, t, n);
  update sweep_state set last_publish = t where id = 1;
  return n;
end $$;

-- ---------- Unstop: verify typed IDs as well as emails ----------
create or replace function public.rematch_unstop() returns int
language plpgsql security definer set search_path = public as $$
declare n int := 0; p record; reg text;
begin
  for p in select user_id, emails, unstop_claimed from participants where unstop_id is null loop
    select r.unstop_id into reg from unstop_registrations r
     where (r.email = any (p.emails) or r.unstop_id = p.unstop_claimed)
       and not exists (select 1 from participants q where q.unstop_id = r.unstop_id)
     order by (r.email = any (p.emails)) desc limit 1;
    if reg is not null then
      update participants set unstop_id = reg, unstop_claimed = null, updated_at = now() where user_id = p.user_id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- ---------- health: timestamps and counts only, safe to show anyone ----------
create function public.health() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'now', now(),
    'last_sweep', s.last_run, 'last_detect', s.last_detect, 'last_webhook', s.last_webhook, 'last_publish', s.last_publish,
    'github_remaining', s.gh_remaining, 'last_error', s.last_error, 'last_error_at', s.last_error_at,
    'queue', (select count(*) from contributions where stage in ('awaiting_review', 'awaiting_second')),
    'participants', (select count(*) from participants))
  from sweep_state s where s.id = 1
$$;

revoke execute on function public.auto_approve() from public, anon, authenticated;
grant execute on function public.auto_approve() to service_role;
grant execute on function public.health() to anon, authenticated, service_role;
