-- MIGRATION 04 - INDEXES FOR EVERY QUERY PATH
-- Tables are empty, so plain CREATE INDEX is instantaneous.

-- ---- foreign keys that had no supporting index (seq scan on every join) ----
create index if not exists community_members_user_idx        on public.community_members (user_id);
create index if not exists conv_participants_user_idx         on public.conversation_participants (user_id, conversation_id);
create index if not exists check_ins_user_idx                 on public.check_ins (user_id, created_at desc);
create index if not exists comments_user_idx                  on public.comments (user_id, created_at desc);
create index if not exists posts_brain_idx                    on public.posts (brain_id) where brain_id is not null;
create index if not exists pathways_author_idx                on public.pathways (author_id);
create index if not exists topic_followers_user_idx           on public.topic_followers (user_id);
create index if not exists milestones_pending_idx             on public.milestones (mission_id, "order") where completed = false;
create index if not exists missions_due_idx                   on public.missions (target_date) where status = 'active';

-- ---- sort paths ----
create index if not exists conversations_last_message_idx     on public.conversations (last_message_at desc nulls last);
create index if not exists posts_hot_idx                      on public.posts (repost_count desc, comment_count desc, created_at desc);
create index if not exists brains_score_idx                   on public.brain_scores (recommendation_score desc);
create index if not exists reputation_xp_idx                  on public.reputation (xp desc);

-- ---- partial indexes for the hot filters ----
create index if not exists notifications_unread_idx           on public.notifications (user_id, created_at desc) where read = false;
create index if not exists skills_published_idx                on public.skills (published_at desc) where status = 'published';
create index if not exists habits_published_idx                on public.habits (published_at desc) where status = 'published';
create index if not exists brains_public_recent_idx            on public.brains (created_at desc) where is_public = true;

-- ---- analytics (the only table that actually grows) ----
create index if not exists analytics_type_created_idx         on public.analytics_events (type, client_created_at desc);
create index if not exists analytics_user_created_idx         on public.analytics_events (user_id, client_created_at desc);
create index if not exists analytics_route_created_idx        on public.analytics_events (route, client_created_at desc);
create index if not exists analytics_server_created_idx       on public.analytics_events (server_created_at desc);

-- ---- trigram indexes so ILIKE / partial match stops doing seq scans ----
create index if not exists profiles_username_trgm_idx   on public.profiles using gin (username gin_trgm_ops);
create index if not exists profiles_display_trgm_idx    on public.profiles using gin (display_name gin_trgm_ops);
create index if not exists brains_title_trgm_idx        on public.brains   using gin (title gin_trgm_ops);
create index if not exists topics_name_trgm_idx         on public.topics   using gin (name gin_trgm_ops);
create index if not exists posts_content_trgm_idx       on public.posts    using gin (content gin_trgm_ops);

-- ---- realtime: publication existed but had ZERO tables ----
do $$
begin
  begin
    alter publication supabase_realtime add table public.messages;
  exception when duplicate_object then null; end;
  begin
    alter publication supabase_realtime add table public.conversations;
  exception when duplicate_object then null; end;
  begin
    alter publication supabase_realtime add table public.notifications;
  exception when duplicate_object then null; end;
  begin
    alter publication supabase_realtime add table public.comments;
  exception when duplicate_object then null; end;
  begin
    alter publication supabase_realtime add table public.reactions;
  exception when duplicate_object then null; end;
  begin
    alter publication supabase_realtime add table public.check_ins;
  exception when duplicate_object then null; end;
end $$;

-- replica identity so UPDATE/DELETE payloads carry full rows for realtime filters
alter table public.messages      replica identity full;
alter table public.conversations replica identity full;
alter table public.notifications replica identity full;
