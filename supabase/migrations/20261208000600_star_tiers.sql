-- Repo stars: lower multipliers and a fixed count.
--   * under 1,000 stars ×1.0 · 1,000–10,000 ×1.1 · over 10,000 ×1.2 (the cap: popularity shouldn't outweigh the work)
--   * a repo's star count is recorded the first time one of its PRs is checked during the event, and that number is used
--     for every later PR to it, so a repo can't change tier halfway through
--   * a reviewer can set the tier by hand, e.g. for a mirror whose main repo is bigger

create or replace function public.points_b(cat text, lines int, diff text, org_level int) returns int
language sql immutable set search_path = public as $$
  select case when cat = 'deps' then 0 else round(
      ((case cat when 'typo' then 2 when 'docs' then 5 when 'tests' then 6 when 'bugfix' then 10
                 when 'feature' then 15 when 'major' then 18 end)
       + (case when lines is null or lines < 10 then 0 when lines < 50 then 2 when lines <= 200 then 4 else 6 end))
      * (case diff when 'easy' then 10 when 'normal' then 12 when 'hard' then 15 end)
      * (array[100, 110, 120])[org_level] / 1000.0)::int end
$$;

-- star counts fixed for the event; only the edge functions (service role) read or write it
create table public.repo_stars (
  provider    text not null check (provider in ('github', 'gitlab')),
  repo        text not null,
  stars       int not null check (stars >= 0),
  recorded_at timestamptz not null default now(),
  primary key (provider, repo)
);
alter table public.repo_stars enable row level security;
revoke all on public.repo_stars from anon, authenticated;

-- contributions not decided yet move to the new tiers and the new suggested score
update public.contributions
   set org_level = case when stars > 10000 then 3 when stars >= 1000 then 2 else 1 end
 where track = 'B' and stars is not null and stage in ('awaiting_review', 'awaiting_second');
update public.contributions
   set suggested_points = points_b(category, meaningful_lines, difficulty, org_level)
 where track = 'B' and category is not null and difficulty is not null and org_level is not null
   and stage in ('awaiting_review', 'awaiting_second');

-- the automatic note names the multiplier rather than a level number
create or replace function public.stars_label(org_level int) returns text
language sql immutable as $$ select (array['×1.0', '×1.1', '×1.2'])[org_level] $$;

-- reviewer decisions: as before, plus an optional repo tier (1 = ×1.0, 2 = ×1.1, 3 = ×1.2)
drop function public.decide(bigint, public.outcome, text, text, text);
create function public.decide(cid bigint, o public.outcome, cat text default null, diff text default null, note text default null,
                              tier int default null)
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
      tier := coalesce(tier, c.org_level);
      if cat is null or cat not in ('typo', 'docs', 'tests', 'bugfix', 'feature', 'major', 'deps') then raise exception 'Choose a category'; end if;
      if diff is null or diff not in ('easy', 'normal', 'hard') then raise exception 'Choose a difficulty'; end if;
      if tier is null or tier not between 1 and 3 then raise exception 'Choose the repo size'; end if;
      pts := points_b(cat, c.meaningful_lines, diff, tier);
      update contributions set stage = 'approved', category = cat, difficulty = diff, org_level = tier, points = pts, decided_at = now()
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
revoke execute on function public.decide(bigint, public.outcome, text, text, text, int) from public, anon;
grant execute on function public.decide(bigint, public.outcome, text, text, text, int) to authenticated;

-- automatic approval: unchanged except that its note gives the stars multiplier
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
              || ', repo stars ' || stars_label(c.org_level) || '.');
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

