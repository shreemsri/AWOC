-- Fixes from the full project check (8 Dec 2026).

-- 1. Staff invites matched the GitHub username in auth.users.raw_user_meta_data, which the user can edit
--    (supabase.auth.updateUser({ data }) or an email sign-up), so anyone could claim an open invite.
--    Match instead on the GitHub identity, which only Supabase Auth writes, from GitHub's own answer.
drop trigger if exists apply_staff_invite on auth.users;

create or replace function public.apply_staff_invite() returns trigger
language plpgsql security definer set search_path = public as $$
declare inv public.staff_invites;
begin
  if new.provider <> 'github' then return new; end if;
  select * into inv from public.staff_invites where login = lower(new.identity_data ->> 'user_name');
  if found then
    insert into public.staff (user_id, role, name, assigned) values (new.user_id, inv.role, inv.name, inv.assigned)
    on conflict (user_id) do update set role = excluded.role, name = coalesce(excluded.name, staff.name), assigned = excluded.assigned;
  end if;
  return new;
end $$;
revoke execute on function public.apply_staff_invite() from public, anon, authenticated;

create trigger apply_staff_invite after insert or update of identity_data on auth.identities
  for each row execute function public.apply_staff_invite();

-- 2. Pin points_for's search_path like every other function.
alter function public.points_for(public.track, int, int) set search_path = public;

-- 3. Row security: evaluate auth.uid() and is_staff() once per query, not once per row.
drop policy "own or staff" on public.participants;
drop policy "own or staff" on public.contributions;
drop policy "own or staff" on public.decisions;
drop policy "own or staff" on public.link_conflicts;
drop policy "own or staff" on public.disputes;
drop policy "staff" on public.staff;
drop policy "staff" on public.unstop_registrations;
drop policy "staff" on public.issue_claims;
drop policy "raise own" on public.disputes;
drop policy "staff resolve" on public.disputes;
drop policy "own" on public.notices;
drop policy "dismiss own" on public.notices;

create policy "own or staff" on public.participants for select using (user_id = (select auth.uid()) or (select public.is_staff()));
create policy "own or staff" on public.contributions for select using (user_id = (select auth.uid()) or (select public.is_staff()));
create policy "own or staff" on public.decisions for select using (
  (select public.is_staff()) or exists (select 1 from public.contributions c where c.id = contribution_id and c.user_id = (select auth.uid())));
create policy "own or staff" on public.link_conflicts for select using (user_id = (select auth.uid()) or (select public.is_staff()));
create policy "own or staff" on public.disputes for select using (user_id = (select auth.uid()) or (select public.is_staff()));
create policy "staff" on public.staff for select using (user_id = (select auth.uid()) or (select public.is_staff()));
create policy "staff" on public.unstop_registrations for select using ((select public.is_staff()));
create policy "staff" on public.issue_claims for select using ((select public.is_staff()));
create policy "raise own" on public.disputes for insert with check (
  user_id = (select auth.uid()) and now() <= '2027-03-07 23:59:59+05:30'
  and (contribution_id is null or exists (select 1 from public.contributions c where c.id = contribution_id and c.user_id = (select auth.uid()))));
create policy "staff resolve" on public.disputes for update using ((select public.is_staff()));
create policy "own" on public.notices for select using (user_id = (select auth.uid()));
create policy "dismiss own" on public.notices for update using (user_id = (select auth.uid()));
