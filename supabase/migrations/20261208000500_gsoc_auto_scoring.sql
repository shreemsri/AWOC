-- The organising team's final answers (8 Dec 2026):
--   * GSoC orgs only (Track B); sponsor tracks (the dormant Track A machinery) may be added later
--   * score = (category base + size bonus) × difficulty × stars multiplier, computed automatically
--   * opened 1–28 Feb, merged by 3 Mar (3-day grace period); disputes close 3 Mar; results at the 4 Mar ceremony
--   * leaderboard on session days, Monday and Thursday at 20:00 IST, counting decisions made by 12:00 IST
--   * everything is automatic; reviewers see everything, and only flagged contributions wait for one
--   * Unstop matched by the GitHub username on the form first, then email (a typed Unstop ID stays as a last resort)

-- ---------- what the automatic scoring stores ----------
alter table public.contributions
  add column category text check (category in ('typo', 'docs', 'tests', 'bugfix', 'feature', 'major', 'deps')),
  add column difficulty text check (difficulty in ('easy', 'normal', 'hard')),
  add column meaningful_lines int,        -- additions + deletions, leaving out lockfiles, generated, vendored and binary files
  add column labels text[] not null default '{}';  -- the PR's and its linked issues' labels, for reviewers

-- no more random spot-checks: everything clean is automatic
alter table public.contributions alter column sampled set default false;
update public.contributions set sampled = false where sampled;

-- the formula from the rulebook (mirrored in supabase/functions/_shared/rules.ts); whole numbers until the final rounding
create function public.points_b(cat text, lines int, diff text, org_level int) returns int
language sql immutable set search_path = public as $$
  select case when cat = 'deps' then 0 else round(
      ((case cat when 'typo' then 2 when 'docs' then 5 when 'tests' then 6 when 'bugfix' then 10
                 when 'feature' then 15 when 'major' then 18 end)
       + (case when lines is null or lines < 10 then 0 when lines < 50 then 2 when lines <= 200 then 4 else 6 end))
      * (case diff when 'easy' then 10 when 'normal' then 12 when 'hard' then 15 end)
      * (array[100, 125, 150])[org_level] / 1000.0)::int end
$$;

create function public.category_label(cat text) returns text
language sql immutable as $$
  select case cat when 'typo' then 'typo / minor docs' when 'docs' then 'substantial docs' when 'tests' then 'tests / CI'
    when 'bugfix' then 'bug fix' when 'feature' then 'feature' when 'major' then 'performance / security / refactor'
    when 'deps' then 'lockfiles or generated files only' end
$$;

-- ---------- automatic approval ----------
-- Clean contributions (merged, no warning flags) are scored 24 hours after merging, so the day's flags (many PRs to
-- one repo, matching diffs) have time to appear. On results day (4 Mar) the 24 hours no longer apply.
create or replace function public.auto_approve() returns int
language plpgsql security definer set search_path = public as $$
declare c contributions; pts int; n int := 0; results_day boolean := now() >= '2027-03-04 00:00:00+05:30';
begin
  perform refresh_flags();
  for c in
    select * from contributions
     where stage = 'awaiting_review' and not hand_applied and cardinality(flags) = 0
       and (merged_at < now() - interval '24 hours' or results_day)
       and ((track = 'A' and issue_label is not null and suggested_points > 0 and suggested_level is not null)
         or (track = 'B' and category is not null and difficulty is not null and org_level is not null))
     order by id
     for update skip locked
  loop
    if c.track = 'B' and c.category = 'deps' then
      update contributions set stage = 'rejected', points = 0, decided_at = now() where id = c.id;
      insert into decisions (contribution_id, mentor_id, outcome, points, note)
      values (c.id, null, 'reject', 0, 'Only lockfiles, generated or vendored files changed, which score 0.');
    elsif c.track = 'B' then
      pts := points_b(c.category, c.meaningful_lines, c.difficulty, c.org_level);
      update contributions set stage = 'approved', points = pts, decided_at = now() where id = c.id;
      insert into decisions (contribution_id, mentor_id, outcome, points, note)
      values (c.id, null, 'approve', pts, 'Scored automatically: ' || category_label(c.category) || ', '
              || coalesce(c.meaningful_lines::text, 'unknown') || ' meaningful lines, difficulty ' || c.difficulty
              || ', repo size level ' || c.org_level || '.');
    else
      pts := points_for(c.track, c.org_level, c.suggested_level);
      update contributions set stage = 'approved', level = c.suggested_level, points = pts, decided_at = now() where id = c.id;
      insert into decisions (contribution_id, mentor_id, outcome, level, points, note)
      values (c.id, null, 'approve', c.suggested_level, pts, 'Approved automatically: issue labelled ' || c.issue_label);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------- reviewer decisions on flagged contributions ----------
-- A reviewer approves (optionally correcting the category or difficulty), rejects, or marks bad faith.
-- One reviewer is enough now; nobody reviews their own work.
drop function public.decide(bigint, public.outcome, int, text);
create function public.decide(cid bigint, o public.outcome, cat text default null, diff text default null, note text default null)
returns public.contributions
language plpgsql security definer set search_path = public as $$
declare
  c contributions;
  pts int;
  lvl int;
begin
  if not is_staff() then raise exception 'Only mentors and organisers can review'; end if;
  select * into c from contributions where id = cid for update;
  if not found then raise exception 'No such contribution'; end if;
  if c.user_id = auth.uid() then raise exception 'You can''t review your own contribution. Another mentor will.'; end if;
  if c.stage not in ('awaiting_review', 'awaiting_second') then raise exception 'This contribution is already decided'; end if;
  note := nullif(trim(note), '');
  if o in ('reject', 'bad_faith') and note is null then raise exception 'Write a reason the participant can see'; end if;
  if o = 'approve_hand_applied' and coalesce(c.proof_url, '') = '' then
    raise exception 'A hand-applied approval needs proof that the change landed';
  end if;

  if o in ('approve', 'approve_hand_applied') then
    if c.track = 'A' then
      lvl := coalesce(c.level, c.suggested_level);
      if lvl is null then raise exception 'The issue level is missing'; end if;
      pts := points_for('A', null, lvl);
      update contributions set stage = 'approved', level = lvl, points = pts, decided_at = now() where id = cid returning * into c;
    else
      cat := coalesce(nullif(cat, ''), c.category);
      diff := coalesce(nullif(diff, ''), c.difficulty);
      if cat is null or cat not in ('typo', 'docs', 'tests', 'bugfix', 'feature', 'major', 'deps') then raise exception 'Choose a category'; end if;
      if diff is null or diff not in ('easy', 'normal', 'hard') then raise exception 'Choose a difficulty'; end if;
      if c.org_level is null then raise exception 'The repo size is missing'; end if;
      pts := points_b(cat, c.meaningful_lines, diff, c.org_level);
      update contributions set stage = 'approved', category = cat, difficulty = diff, points = pts, decided_at = now()
       where id = cid returning * into c;
    end if;
  elsif o = 'reject' then
    pts := 0;
    update contributions set stage = 'rejected', points = 0, decided_at = now() where id = cid returning * into c;
  else
    pts := -5;
    update contributions set stage = 'bad_faith', points = -5, decided_at = now() where id = cid returning * into c;
  end if;

  insert into decisions (contribution_id, mentor_id, outcome, level, points, note) values (cid, auth.uid(), o, lvl, pts, note);
  return c;
end $$;
revoke execute on function public.decide(bigint, public.outcome, text, text, text) from public, anon;
grant execute on function public.decide(bigint, public.outcome, text, text, text) to authenticated;

-- ---------- publishing ----------
-- upto: decisions made after it wait for the next publish (the Monday/Thursday run passes 12:00 IST; the button, now).
-- Only a participant's first 3 approved typo/minor-docs contributions (by merge time) count.
-- Unverified participants show with a badge until results day (4 Mar); from then only verified participants are ranked.
drop function public.publish_leaderboard(uuid);
create function public.publish_leaderboard(by_user uuid, upto timestamptz default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int; t timestamptz := now(); cut timestamptz := coalesce(upto, now());
        show_unverified boolean := now() < '2027-03-04 00:00:00+05:30';
begin
  if by_user is not null and not exists (select 1 from staff where user_id = by_user and role in ('lead', 'organiser')) then
    raise exception 'Only a mentor lead or organiser can publish';
  end if;
  update contributions set published_at = t
   where published_at is null and stage in ('approved', 'rejected', 'bad_faith') and decided_at <= cut;
  delete from leaderboard where true;
  insert into leaderboard (track, user_id, login, name, avatar_url, points, approved, rank, published_at, verified)
  select track, user_id, github_login, name, avatar_url, pts, approved, rank() over (partition by track order by pts desc), t, verified
    from (select c.track, p.user_id, p.github_login, p.name, p.avatar_url,
                 sum(case when c.capped then 0 else c.points end) as pts,
                 count(*) filter (where c.stage = 'approved') as approved, p.unstop_id is not null as verified
            from (select x.*, (x.stage = 'approved' and x.category = 'typo'
                               and row_number() over (partition by x.user_id, x.track, (x.stage = 'approved' and x.category = 'typo')
                                                      order by x.merged_at, x.id) > 3) as capped
                    from contributions x
                   where x.published_at is not null and x.stage in ('approved', 'bad_faith')) c
            join participants p using (user_id)
           where p.unstop_id is not null or (show_unverified and p.unstop_claimed is not null)
           group by c.track, p.user_id) s;
  get diagnostics n = row_count;
  insert into publishes (published_by, published_at, rows) values (by_user, t, n);
  update sweep_state set last_publish = t where id = 1;
  return n;
end $$;
revoke execute on function public.publish_leaderboard(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.publish_leaderboard(uuid, timestamptz) to service_role;

-- ---------- disputes close with the merge deadline, 3 Mar 23:59 IST ----------
drop policy "raise own" on public.disputes;
create policy "raise own" on public.disputes for insert with check (
  user_id = (select auth.uid()) and now() <= '2027-03-03 23:59:59+05:30'
  and (contribution_id is null or exists (select 1 from public.contributions c where c.id = contribution_id and c.user_id = (select auth.uid()))));

-- ---------- Unstop: the GitHub username typed on the form ----------
alter table public.unstop_registrations add column github text;   -- lower-case, cleaned (see normGithub in util.ts)
create index unstop_registrations_github on public.unstop_registrations (github);

-- link everyone still waiting: their GitHub username (if exactly one registration has it), then a verified email,
-- then an Unstop ID they typed
create or replace function public.rematch_unstop() returns int
language plpgsql security definer set search_path = public as $$
declare n int := 0; p record; reg text;
begin
  for p in select user_id, lower(github_login) as login, emails, unstop_claimed from participants where unstop_id is null loop
    reg := null;
    select r.unstop_id into reg from unstop_registrations r
     where r.github = p.login
       and (select count(*) from unstop_registrations r2 where r2.github = p.login) = 1
       and not exists (select 1 from participants q where q.unstop_id = r.unstop_id);
    if reg is null then
      select r.unstop_id into reg from unstop_registrations r
       where (r.email = any (p.emails) or r.unstop_id = p.unstop_claimed)
         and not exists (select 1 from participants q where q.unstop_id = r.unstop_id)
       order by (r.email = any (p.emails)) desc limit 1;
    end if;
    if reg is not null then
      update participants set unstop_id = reg, unstop_claimed = null, updated_at = now() where user_id = p.user_id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
