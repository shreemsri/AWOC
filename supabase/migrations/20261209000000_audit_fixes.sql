-- Fixes from the 9 Dec audit.

-- 1. The server functions could not read or write repo_stars (new tables get no default grants on this project),
--    so star counts were never recorded. Only the service role uses it.
grant select, insert, update, delete on public.repo_stars to service_role;

-- 2. A reopened contribution must wait for a reviewer. Without a flag, automatic approval picked it up again
--    within 10 minutes at the same score.
create or replace function public.reopen(cid bigint, note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if my_staff_role() not in ('lead', 'organiser') then raise exception 'Only a mentor lead or organiser can reopen a decision'; end if;
  if exists (select 1 from contributions where id = cid and user_id = auth.uid()) then
    raise exception 'You can''t reopen your own contribution. Another lead or organiser will.';
  end if;
  if nullif(trim(note), '') is null then raise exception 'Say why it is being reopened'; end if;
  update contributions set stage = 'awaiting_review', level = null, points = null, decided_at = null, published_at = null,
         flags = case when 'reopened' = any (flags) then flags else array_append(flags, 'reopened') end
   where id = cid and stage in ('approved', 'rejected', 'bad_faith');
  if not found then raise exception 'Only a decided contribution can be reopened'; end if;
  insert into decisions (contribution_id, mentor_id, outcome, note) values (cid, auth.uid(), 'reopen', trim(note));
end $$;

-- 3. A typed Unstop ID links only if that registration's GitHub username is empty or is the participant's own.
--    Otherwise anyone could claim someone else's registration by typing its ID.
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
       where (r.email = any (p.emails)
              or (r.unstop_id = p.unstop_claimed and (r.github is null or r.github = p.login)))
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

-- a link an organiser grants clears the typed claim too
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
    update participants set unstop_id = k.unstop_id, unstop_claimed = null, updated_at = now() where user_id = k.user_id;
  end if;
  update link_conflicts set resolved_at = now(), resolved_by = auth.uid(), resolution = case when give then 'linked' else 'dismissed' end
   where id = conflict_id;
end $$;
