-- The two high-priority problems from the 8 Dec 2026 report:
--   1. staff could review their own contributions (and settle their own disputes and Unstop links);
--   2. reverted pull requests kept their points.

-- ---------- 1. nobody reviews their own work ----------
create or replace function public.decide(cid bigint, o public.outcome, lvl int default null, note text default null)
returns public.contributions
language plpgsql security definer set search_path = public as $$
declare
  c contributions;
  pts int;
  first_by uuid;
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
    lvl := coalesce(lvl, c.level, c.suggested_level);
    if lvl is null or lvl < 1 or lvl > (case when c.track = 'A' then 2 else 3 end) then raise exception 'Choose a level'; end if;
    if c.track = 'B' and c.org_level is null then raise exception 'The org level is missing'; end if;
    pts := points_for(c.track, c.org_level, lvl);
    if c.track = 'B' and lvl = 3 then
      if c.stage = 'awaiting_review' then
        insert into decisions (contribution_id, mentor_id, outcome, level, points, note)
        values (cid, auth.uid(), o, lvl, pts, coalesce(note, 'First approval at L3; waiting for a second mentor'));
        update contributions set stage = 'awaiting_second', level = lvl where id = cid returning * into c;
        return c;
      end if;
      select mentor_id into first_by from decisions where contribution_id = cid order by created_at desc limit 1;
      if first_by = auth.uid() then raise exception 'A different mentor must give the second approval'; end if;
    end if;
    update contributions set stage = 'approved', level = lvl, points = pts, decided_at = now() where id = cid returning * into c;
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

create or replace function public.reopen(cid bigint, note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if my_staff_role() not in ('lead', 'organiser') then raise exception 'Only a mentor lead or organiser can reopen a decision'; end if;
  if exists (select 1 from contributions where id = cid and user_id = auth.uid()) then
    raise exception 'You can''t reopen your own contribution. Another lead or organiser will.';
  end if;
  if nullif(trim(note), '') is null then raise exception 'Say why it is being reopened'; end if;
  update contributions set stage = 'awaiting_review', level = null, points = null, decided_at = null, published_at = null
   where id = cid and stage in ('approved', 'rejected', 'bad_faith');
  if not found then raise exception 'Only a decided contribution can be reopened'; end if;
  insert into decisions (contribution_id, mentor_id, outcome, note) values (cid, auth.uid(), 'reopen', trim(note));
end $$;

create or replace function public.resolve_conflict(conflict_id bigint, give boolean) returns void
language plpgsql security definer set search_path = public as $$
declare k link_conflicts;
begin
  if my_staff_role() not in ('lead', 'organiser') then raise exception 'Only a mentor lead or organiser can settle links'; end if;
  select * into k from link_conflicts where id = conflict_id and resolved_at is null for update;
  if not found then raise exception 'Already settled'; end if;
  if k.user_id = auth.uid() or exists (select 1 from participants where unstop_id = k.unstop_id and user_id = auth.uid()) then
    raise exception 'You can''t settle a link that involves your own account. Another lead or organiser will.';
  end if;
  if give then
    update participants set unstop_id = null, updated_at = now() where unstop_id = k.unstop_id;
    update participants set unstop_id = k.unstop_id, updated_at = now() where user_id = k.user_id;
  end if;
  update link_conflicts set resolved_at = now(), resolved_by = auth.uid(), resolution = case when give then 'linked' else 'dismissed' end
   where id = conflict_id;
end $$;

-- staff settle disputes, but never their own
drop policy "staff resolve" on public.disputes;
create policy "staff resolve" on public.disputes for update
  using ((select public.is_staff()) and user_id <> (select auth.uid()));

-- ---------- 2. reverts ----------
-- The background job checks merged GitHub contributions for reverts until results are final (see _shared/reverts.ts).
alter table public.contributions
  add column revert_checked_at timestamptz,   -- when it was last checked; oldest first
  add column revert_seen text;                -- the revert already acted on, so a mentor's later decision sticks
create index contributions_revert_queue on public.contributions (revert_checked_at nulls first, id)
  where provider = 'github' and not hand_applied;

-- A merged pull request in the same repo reverted it: the contribution scores 0, with a reason the participant can see.
create function public.mark_reverted(cid bigint, by_url text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update contributions set stage = 'rejected', points = 0, decided_at = now(), revert_seen = by_url,
         flags = case when 'reverted' = any (flags) then flags else array_append(flags, 'reverted') end
   where id = cid and stage in ('awaiting_review', 'awaiting_second', 'approved') and revert_seen is distinct from by_url;
  if not found then return false; end if;
  insert into decisions (contribution_id, mentor_id, outcome, points, note)
  values (cid, null, 'reject', 0, 'Reverted by the project in ' || by_url || '. Reverted work scores 0. '
          || 'If the revert had nothing to do with your change (for example, it was re-landed), raise a dispute.');
  return true;
end $$;

-- Only a revert commit was found (it may not have landed): a mentor decides.
create function public.flag_possible_revert(cid bigint, by_url text) returns boolean
language plpgsql security definer set search_path = public as $$
declare was public.stage;
begin
  select stage into was from contributions
   where id = cid and stage in ('awaiting_review', 'awaiting_second', 'approved') and revert_seen is distinct from by_url for update;
  if not found then return false; end if;
  update contributions set revert_seen = by_url,
         flags = case when 'possibly_reverted' = any (flags) then flags else array_append(flags, 'possibly_reverted') end,
         stage = case when was = 'approved' then 'awaiting_review'::public.stage else stage end,
         level = case when was = 'approved' then null else level end,
         points = case when was = 'approved' then null else points end,
         decided_at = case when was = 'approved' then null else decided_at end,
         published_at = case when was = 'approved' then null else published_at end
   where id = cid;
  if was = 'approved' then
    insert into decisions (contribution_id, mentor_id, outcome, note)
    values (cid, null, 'reopen', 'Sent back for review: a commit that may revert it was found (' || by_url || ').');
  end if;
  return true;
end $$;

revoke execute on function public.mark_reverted(bigint, text) from public, anon, authenticated;
revoke execute on function public.flag_possible_revert(bigint, text) from public, anon, authenticated;
grant execute on function public.mark_reverted(bigint, text) to service_role;
grant execute on function public.flag_possible_revert(bigint, text) to service_role;
