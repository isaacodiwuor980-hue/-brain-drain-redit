-- MIGRATION 03 - DENORMALIZED COUNTERS, NOTIFICATIONS, FULL-TEXT SEARCH

-- ============ 1. COUNTER TRIGGERS (were drifting / always zero) ============

create or replace function public.sync_community_member_count()
returns trigger language plpgsql security definer set search_path = '' as $$
declare target text;
begin
  target := case when tg_op = 'DELETE' then old.community_id else new.community_id end;
  update public.communities c
     set member_count = (select count(*) from public.community_members m where m.community_id = target)
   where c.id = target;
  return null;
end $$;

create trigger community_member_count_sync
  after insert or delete on public.community_members
  for each row execute function public.sync_community_member_count();

create or replace function public.sync_topic_follower_count()
returns trigger language plpgsql security definer set search_path = '' as $$
declare target text;
begin
  target := case when tg_op = 'DELETE' then old.topic_id else new.topic_id end;
  update public.topics t
     set follower_count = (select count(*) from public.topic_followers f where f.topic_id = target)
   where t.id = target;
  return null;
end $$;

create trigger topic_follower_count_sync
  after insert or delete on public.topic_followers
  for each row execute function public.sync_topic_follower_count();

create or replace function public.sync_follow_counts()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    update public.profiles p set following_count = greatest(0, p.following_count - 1) where p.id = old.follower_id;
    update public.profiles p set follower_count  = greatest(0, p.follower_count  - 1) where p.id = old.following_id;
    return null;
  end if;
  update public.profiles p set following_count = p.following_count + 1 where p.id = new.follower_id;
  update public.profiles p set follower_count  = p.follower_count  + 1 where p.id = new.following_id;
  return null;
end $$;

create trigger follow_counts_sync
  after insert or delete on public.follows
  for each row execute function public.sync_follow_counts();

create or replace function public.sync_post_repost_count()
returns trigger language plpgsql security definer set search_path = '' as $$
declare target text;
begin
  if (tg_op = 'DELETE') then
    if old.target_type <> 'post' or old.reaction_type <> 'repost' then return null; end if;
    target := old.target_id;
  else
    if new.target_type <> 'post' or new.reaction_type <> 'repost' then return null; end if;
    target := new.target_id;
  end if;
  update public.posts p
     set repost_count = (select count(*) from public.reactions r where r.target_type = 'post' and r.target_id = target and r.reaction_type = 'repost')
   where p.id = target;
  return null;
end $$;

create trigger repost_count_sync
  after insert or delete on public.reactions
  for each row execute function public.sync_post_repost_count();

-- ============ 2. NOTIFICATION TRIGGERS (table was never written) ============

create or replace function public.notify_on_comment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  post_author uuid;
  actor       text;
begin
  select user_id into post_author from public.posts where id = new.post_id;
  if post_author is null or post_author = new.user_id then return null; end if;
  select coalesce(nullif(display_name,''), username, 'Someone') into actor
    from public.profiles where id = new.user_id;
  insert into public.notifications (id, user_id, type, actor_name, content, post_id)
  values (gen_random_uuid()::text, post_author, 'comment', coalesce(actor,'Someone'), left(new.content, 140), new.post_id);
  return null;
end $$;

create trigger notify_comment_created
  after insert on public.comments
  for each row execute function public.notify_on_comment();

create or replace function public.notify_on_reaction()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid;
  actor    text;
  pid      text;
begin
  if new.target_type <> 'post' then return null; end if;
  select user_id into owner_id from public.posts where id = new.target_id;
  if owner_id is null or owner_id = new.user_id then return null; end if;
  select coalesce(nullif(display_name,''), username, 'Someone') into actor
    from public.profiles where id = new.user_id;
  pid := new.target_id;
  insert into public.notifications (id, user_id, type, actor_name, content, post_id)
  values (gen_random_uuid()::text, owner_id, new.reaction_type, coalesce(actor,'Someone'), '', pid);
  return null;
end $$;

create trigger notify_reaction_created
  after insert on public.reactions
  for each row execute function public.notify_on_reaction();

create or replace function public.notify_on_follow()
returns trigger language plpgsql security definer set search_path = '' as $$
declare actor text;
begin
  select coalesce(nullif(display_name,''), username, 'Someone') into actor
    from public.profiles where id = new.follower_id;
  insert into public.notifications (id, user_id, type, actor_name, content)
  values (gen_random_uuid()::text, new.following_id, 'follow', coalesce(actor,'Someone'), '');
  return null;
end $$;

create trigger notify_follow_created
  after insert on public.follows
  for each row execute function public.notify_on_follow();

-- ============ 3. FULL-TEXT SEARCH (was ILIKE-only on most entities) ============

create extension if not exists pg_trgm;

alter table public.brains add column if not exists search_vector tsvector
  generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(category, '')), 'C')
  ) stored;

alter table public.posts add column if not exists search_vector tsvector
  generated always as (
    setweight(to_tsvector('english', coalesce(content, '')), 'A')
  ) stored;

alter table public.topics add column if not exists search_vector tsvector
  generated always as (
    setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(category, '')), 'C')
  ) stored;

alter table public.profiles add column if not exists search_vector tsvector
  generated always as (
    setweight(to_tsvector('english', coalesce(username, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(display_name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(bio, '')), 'C')
  ) stored;

create index if not exists brains_search_idx   on public.brains   using gin (search_vector);
create index if not exists posts_search_idx    on public.posts    using gin (search_vector);
create index if not exists topics_search_idx   on public.topics   using gin (search_vector);
create index if not exists profiles_search_idx on public.profiles using gin (search_vector);

-- skills.fts / habits.fts existed but nothing ever populated them -> add maintainers
create or replace function public.skills_fts_sync()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.fts :=
      setweight(to_tsvector('english', coalesce(new.title,  '')), 'A') ||
      setweight(to_tsvector('english', coalesce(new.domain, '')), 'B') ||
      setweight(to_tsvector('english', coalesce(new.make,   '')), 'B') ||
      setweight(to_tsvector('english', coalesce(new.model,  '')), 'B') ||
      setweight(to_tsvector('english', coalesce(new.part,   '')), 'C');
  return new;
end $$;

create trigger skills_fts_sync
  before insert or update on public.skills
  for each row execute function public.skills_fts_sync();

create or replace function public.habits_fts_sync()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.fts :=
      setweight(to_tsvector('english', coalesce(new.new_routine,  '')), 'A') ||
      setweight(to_tsvector('english', coalesce(new.anchor_habit, '')), 'B') ||
      setweight(to_tsvector('english', coalesce(new.topic,        '')), 'B') ||
      setweight(to_tsvector('english', coalesce(new.reward,       '')), 'C');
  return new;
end $$;

create trigger habits_fts_sync
  before insert or update on public.habits
  for each row execute function public.habits_fts_sync();

-- ============ 4. REACTION TARGETS: allow reacting to check-ins and brains ============
alter table public.reactions drop constraint if exists reactions_target_type_check;
alter table public.reactions
  add constraint reactions_target_type_check
  check (target_type in ('post','comment','check_in','brain'));
