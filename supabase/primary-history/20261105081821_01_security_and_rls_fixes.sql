-- MIGRATION 01 - SECURITY & RLS CORRECTNESS

-- 1. ANALYTICS: allow client-side inserts (removes need for service_role in browser)
drop policy if exists "clients can log analytics" on public.analytics_events;
create policy "clients can log analytics" on public.analytics_events
for insert to anon, authenticated
with check (
  (user_id is null or user_id = (select auth.uid()))
  and char_length(type) between 1 and 64
  and char_length(route) <= 512
  and char_length(session_id) between 1 and 128
);

-- 2. CONVERSATIONS: creation + mutation
create policy "authenticated users can start conversations" on public.conversations
for insert to authenticated with check ((select auth.uid()) is not null);

create policy "participants can update conversations" on public.conversations
for update to authenticated
using (exists (select 1 from public.conversation_participants p where p.conversation_id = conversations.id and p.user_id = (select auth.uid())))
with check (exists (select 1 from public.conversation_participants p where p.conversation_id = conversations.id and p.user_id = (select auth.uid())));

-- 3. MISSING OWNER WRITE PATHS
drop policy if exists "authors can edit their own comments" on public.comments;
create policy "authors can edit their own comments" on public.comments for update to authenticated
using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "users can update their own check-ins" on public.check_ins;
create policy "users can update their own check-ins" on public.check_ins for update to authenticated
using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "senders can delete their own messages" on public.messages;
create policy "senders can delete their own messages" on public.messages for delete to authenticated
using ((select auth.uid()) = sender_id);

-- 4. DEAD SCORE TABLES: make derived metrics readable
create policy "brain scores are readable by everyone" on public.brain_scores for select to anon, authenticated using (true);
create policy "post scores are readable by everyone" on public.post_scores for select to anon, authenticated using (true);
create policy "users can read their own mission scores" on public.mission_scores for select to authenticated
using (exists (select 1 from public.missions m where m.id = mission_scores.mission_id and m.user_id = (select auth.uid())));
create policy "users can read their own topic affinity" on public.user_topic_affinity for select to authenticated
using ((select auth.uid()) = user_id);

-- 5. RLS-BYPASSING VIEW
alter view public.posts_with_counts set (security_invoker = true);

-- 6. HARDEN SECURITY DEFINER FUNCTIONS
alter function public.handle_new_user() set search_path = '';
alter function public.update_post_comment_count() set search_path = '';

-- 7. CACHE auth.uid() IN HOT POLICIES (InitPlan: once per query, not per row)
drop policy if exists "profiles are readable by everyone" on public.profiles;
create policy "profiles are readable by everyone" on public.profiles for select to anon, authenticated using (true);
drop policy if exists "users can update their own profile" on public.profiles;
create policy "users can update their own profile" on public.profiles for update to authenticated
using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

drop policy if exists "posts are readable by everyone" on public.posts;
create policy "posts are readable by everyone" on public.posts for select to anon, authenticated using (true);
drop policy if exists "users can create their own posts" on public.posts;
create policy "users can create their own posts" on public.posts for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "authors can update their own posts" on public.posts;
create policy "authors can update their own posts" on public.posts for update to authenticated
using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "authors can delete their own posts" on public.posts;
create policy "authors can delete their own posts" on public.posts for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "comments are readable by everyone" on public.comments;
create policy "comments are readable by everyone" on public.comments for select to anon, authenticated using (true);
drop policy if exists "users can create their own comments" on public.comments;
create policy "users can create their own comments" on public.comments for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "authors can delete their own comments" on public.comments;
create policy "authors can delete their own comments" on public.comments for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "reactions are readable by everyone" on public.reactions;
create policy "reactions are readable by everyone" on public.reactions for select to anon, authenticated using (true);
drop policy if exists "users can manage their own reactions" on public.reactions;
create policy "users can manage their own reactions" on public.reactions for all to authenticated
using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "brains readable if public or own" on public.brains;
create policy "brains readable if public or own" on public.brains for select to anon, authenticated
using (is_public = true or author_id = (select auth.uid()));
drop policy if exists "authors can insert their own brains" on public.brains;
create policy "authors can insert their own brains" on public.brains for insert to authenticated with check (author_id = (select auth.uid()));
drop policy if exists "authors can update their own brains" on public.brains;
create policy "authors can update their own brains" on public.brains for update to authenticated
using (author_id = (select auth.uid())) with check (author_id = (select auth.uid()));
drop policy if exists "authors can delete their own brains" on public.brains;
create policy "authors can delete their own brains" on public.brains for delete to authenticated using (author_id = (select auth.uid()));

drop policy if exists "brain nodes readable for readable brains" on public.brain_nodes;
create policy "brain nodes readable for readable brains" on public.brain_nodes for select to anon, authenticated
using (exists (select 1 from public.brains b where b.id = brain_nodes.brain_id and (b.is_public = true or b.author_id = (select auth.uid()))));
drop policy if exists "authors can write their own brain nodes" on public.brain_nodes;
create policy "authors can write their own brain nodes" on public.brain_nodes for all to authenticated
using (exists (select 1 from public.brains b where b.id = brain_nodes.brain_id and b.author_id = (select auth.uid())))
with check (exists (select 1 from public.brains b where b.id = brain_nodes.brain_id and b.author_id = (select auth.uid())));

drop policy if exists "users can read their own notifications" on public.notifications;
create policy "users can read their own notifications" on public.notifications for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "users can mark their notifications read" on public.notifications;
create policy "users can mark their notifications read" on public.notifications for update to authenticated
using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "participants can read messages" on public.messages;
create policy "participants can read messages" on public.messages for select to authenticated
using (exists (select 1 from public.conversation_participants p where p.conversation_id = messages.conversation_id and p.user_id = (select auth.uid())));
drop policy if exists "users can send messages as themselves" on public.messages;
create policy "users can send messages as themselves" on public.messages for insert to authenticated
with check ((select auth.uid()) = sender_id and exists (select 1 from public.conversation_participants p where p.conversation_id = messages.conversation_id and p.user_id = (select auth.uid())));
