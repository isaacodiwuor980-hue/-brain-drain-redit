-- MIGRATION 02 - DATA INTEGRITY, SIGNUP BUG, MISSING OBJECTS

-- ---------- 1. SIGNUP BUG: unique username collision aborts signup ----------
-- Old version used on conflict (id) only; a duplicate username raised
-- unique_violation and the whole auth.users insert failed. Also never
-- created the companion reputation row.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  desired    text;
  candidate  text;
  attempt    int := 0;
begin
  desired := coalesce(
    nullif(trim(new.raw_user_meta_data->>'username'), ''),
    nullif(trim(new.raw_user_meta_data->>'preferred_username'), ''),
    'user_' || substr(new.id::text, 1, 8)
  );
  desired := lower(regexp_replace(desired, '[^a-zA-Z0-9_.-]', '', 'g'));
  if desired = '' then
    desired := 'user_' || substr(new.id::text, 1, 8);
  end if;
  desired := left(desired, 24);
  if char_length(desired) < 3 then
    desired := desired || substr(md5(new.id::text), 1, 4);
  end if;

  candidate := desired;
  loop
    begin
      insert into public.profiles (id, username, display_name, avatar_url)
      values (
        new.id,
        candidate,
        coalesce(
          nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
          nullif(trim(new.raw_user_meta_data->>'display_name'), ''),
          ''
        ),
        nullif(trim(new.raw_user_meta_data->>'avatar_url'), '')
      )
      on conflict (id) do nothing;
      exit;
    exception when unique_violation then
      attempt := attempt + 1;
      if attempt >= 5 then
        candidate := left(desired, 18) || '_' || substr(replace(new.id::text, '-', ''), 1, 5);
        begin
          insert into public.profiles (id, username, display_name)
          values (new.id, candidate, '')
          on conflict (id) do nothing;
        exception when others then
          null;
        end;
        exit;
      end if;
      candidate := left(desired, 20) || '_' || attempt::text;
    end;
  end loop;

  insert into public.reputation (user_id) values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

-- default the gamification counters so the reputation row is always valid
alter table public.reputation alter column xp set default 0;
alter table public.reputation alter column level set default 1;
alter table public.reputation alter column streak set default 0;
alter table public.reputation alter column total_missions_completed set default 0;
alter table public.reputation alter column total_brains_created set default 0;
alter table public.reputation alter column total_check_ins set default 0;
alter table public.reputation alter column badges set default '{}';

-- ---------- 2. DANGLING FOREIGN KEYS (all tables empty => zero risk) ----------
alter table public.habits
  add constraint habits_mission_id_fkey foreign key (mission_id)
  references public.missions(id) on delete set null;
alter table public.habits
  add constraint habits_milestone_id_fkey foreign key (milestone_id)
  references public.milestones(id) on delete set null;
alter table public.skills
  add constraint skills_source_brain_id_fkey foreign key (source_brain_id)
  references public.brains(id) on delete set null;
alter table public.check_ins
  add constraint check_ins_linked_brain_id_fkey foreign key (linked_brain_id)
  references public.brains(id) on delete set null;

-- ---------- 3. MODERATION (fixes the client-side stub) ----------
create table if not exists public.app_admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  granted_at timestamptz not null default now()
);
alter table public.app_admins enable row level security;
-- intentionally no policies: only service_role / SQL can read or write

create or replace function public.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.app_admins where user_id = (select auth.uid()));
$$;
grant execute on function public.is_moderator() to anon, authenticated;

create table if not exists public.reports (
  id          uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references auth.users(id) on delete cascade,
  target_type text not null check (target_type in ('post','comment','brain','check_in','profile','message')),
  target_id   text not null,
  reason      text not null default '',
  status      text not null default 'open' check (status in ('open','reviewing','actioned','dismissed')),
  reviewer_id uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at  timestamptz not null default now()
);
alter table public.reports enable row level security;

create policy "users can file reports" on public.reports
for insert to authenticated with check ((select auth.uid()) = reporter_id);
create policy "users can see their own reports" on public.reports
for select to authenticated using ((select auth.uid()) = reporter_id or public.is_moderator());
create policy "moderators can triage reports" on public.reports
for update to authenticated using (public.is_moderator()) with check (public.is_moderator());

create index reports_open_idx on public.reports (created_at desc) where status = 'open';
create index reports_target_idx on public.reports (target_type, target_id);

-- ---------- 4. FOLLOWS (profiles.follower_count had no table behind it) ----------
create table if not exists public.follows (
  follower_id  uuid not null references auth.users(id) on delete cascade,
  following_id uuid not null references auth.users(id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (follower_id, following_id),
  constraint follows_no_self check (follower_id <> following_id)
);
alter table public.follows enable row level security;

create policy "follows are readable by everyone" on public.follows
for select to anon, authenticated using (true);
create policy "users can follow as themselves" on public.follows
for insert to authenticated with check ((select auth.uid()) = follower_id);
create policy "users can unfollow as themselves" on public.follows
for delete to authenticated using ((select auth.uid()) = follower_id);

create index follows_following_idx on public.follows (following_id, created_at desc);

-- ---------- 5. COMMUNITIES: nobody could create or administer one ----------
alter table public.communities
  add column if not exists created_by uuid references auth.users(id) on delete set null;
alter table public.communities
  add column if not exists is_private boolean not null default false;

alter table public.community_members alter column role set default 'member';

alter table public.community_members
  add constraint community_members_role_check check (role in ('owner','admin','moderator','member'));

create or replace function public.is_community_admin(p_community_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.community_members
    where community_id = p_community_id
      and user_id = (select auth.uid())
      and role in ('owner','admin','moderator')
  );
$$;
grant execute on function public.is_community_admin(text) to anon, authenticated;

-- creator is auto-added as owner
create or replace function public.handle_new_community()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.created_by is not null then
    insert into public.community_members (community_id, user_id, role)
    values (new.id, new.created_by, 'owner')
    on conflict (community_id, user_id) do update set role = 'owner';
  end if;
  return new;
end;
$$;

create trigger on_community_created
  after insert on public.communities
  for each row execute function public.handle_new_community();

create policy "authenticated users can create communities" on public.communities
for insert to authenticated with check ((select auth.uid()) = created_by);
create policy "community admins can update their community" on public.communities
for update to authenticated
using (public.is_community_admin(id)) with check (public.is_community_admin(id));
create policy "community owners can delete their community" on public.communities
for delete to authenticated using (public.is_community_admin(id));

-- members: no more free self-join into private circles, admins can manage
 drop policy if exists "users can join communities" on public.community_members;
create policy "users can join public communities" on public.community_members
for insert to authenticated
with check (
  (
    (select auth.uid()) = user_id
    and exists (select 1 from public.communities c where c.id = community_id and c.is_private = false)
  )
  or public.is_community_admin(community_id)
);

create policy "community admins can manage members" on public.community_members
for update to authenticated
using (public.is_community_admin(community_id) or (select auth.uid()) = user_id)
with check (public.is_community_admin(community_id) or (select auth.uid()) = user_id);

create policy "community admins can remove members" on public.community_members
for delete to authenticated
using (public.is_community_admin(community_id) or (select auth.uid()) = user_id);

-- ---------- 6. EDIT TRACKING on tables that lacked it ----------
alter table public.posts       add column if not exists updated_at timestamptz not null default now();
alter table public.comments    add column if not exists updated_at timestamptz not null default now();
alter table public.brain_nodes add column if not exists updated_at timestamptz not null default now();

create trigger set_updated_at before update on public.posts
  for each row execute function public.touch_updated_at();
create trigger set_updated_at before update on public.comments
  for each row execute function public.touch_updated_at();
create trigger set_updated_at before update on public.brain_nodes
  for each row execute function public.touch_updated_at();

-- ---------- 7. explicit grants for new tables ----------
grant select, insert, update, delete on public.follows, public.reports, public.app_admins to authenticated;
grant select on public.follows to anon;
grant all on public.follows, public.reports, public.app_admins to service_role;
