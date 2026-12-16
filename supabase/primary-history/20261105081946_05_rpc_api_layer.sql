-- MIGRATION 05 - RPC API LAYER
-- Collapses multi-request client flows into single round trips and moves
-- gameable logic (XP values) server-side.

-- ============ 1. XP: server decides the amount, client only names the event ============
create or replace function public.award_xp(p_type text, p_description text default '')
returns public.reputation
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid   uuid := (select auth.uid());
  amt   integer;
  rep   public.reputation;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  amt := case lower(coalesce(p_type, ''))
           when 'post_created'      then 5
           when 'comment_created'   then 2
           when 'check_in'          then 5
           when 'brain_created'     then 25
           when 'brain_published'   then 15
           when 'mission_completed' then 50
           when 'habit_completed'   then 10
           when 'skill_published'   then 20
           else 0
         end;

  insert into public.reputation (user_id) values (uid)
  on conflict (user_id) do nothing;

  insert into public.xp_events (user_id, type, xp_gained, description)
  values (uid, left(coalesce(p_type, 'unknown'), 64), amt, left(coalesce(p_description, ''), 500));

  update public.reputation r
     set xp  = greatest(0, r.xp + amt),
         level = greatest(1, (greatest(0, r.xp + amt) / 250) + 1),
         streak = case
                    when r.last_active_date = current_date then r.streak
                    when r.last_active_date = current_date - 1 then r.streak + 1
                    else 1
                  end,
         total_missions_completed = r.total_missions_completed + (case when lower(coalesce(p_type,'')) = 'mission_completed' then 1 else 0 end),
         total_brains_created     = r.total_brains_created     + (case when lower(coalesce(p_type,'')) = 'brain_created'     then 1 else 0 end),
         total_check_ins          = r.total_check_ins          + (case when lower(coalesce(p_type,'')) = 'check_in'          then 1 else 0 end),
         last_active_date = current_date,
         updated_at = now()
   where r.user_id = uid
  returning * into rep;

  return rep;
end;
$$;

-- ============ 2. Brain engagement counters ============
create or replace function public.record_brain_event(p_brain_id text, p_kind text)
returns public.brain_scores
language plpgsql
security definer
set search_path = ''
as $$
declare
  result public.brain_scores;
  k      text := lower(coalesce(p_kind, ''));
begin
  if k not in ('launch', 'save', 'share') then
    raise exception 'p_kind must be launch, save or share' using errcode = '22023';
  end if;

  insert into public.brain_scores (brain_id) values (p_brain_id)
  on conflict (brain_id) do nothing;

  update public.brain_scores s
     set launch_count = s.launch_count + (case when k = 'launch' then 1 else 0 end),
         save_count   = s.save_count   + (case when k = 'save'   then 1 else 0 end),
         share_count  = s.share_count  + (case when k = 'share'  then 1 else 0 end),
         recommendation_score =
             (s.launch_count + (case when k = 'launch' then 1 else 0 end)) * 1.0
           + (s.save_count   + (case when k = 'save'   then 1 else 0 end)) * 3.0
           + (s.share_count  + (case when k = 'share'  then 1 else 0 end)) * 5.0,
         updated_at = now()
   where s.brain_id = p_brain_id
  returning * into result;

  return result;
end;
$$;

-- ============ 3. Direct messages: one call to open a thread ============
create or replace function public.get_or_create_dm(p_other_user uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid  uuid := (select auth.uid());
  conv text;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_other_user is null or p_other_user = uid then
    raise exception 'invalid conversation partner' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = p_other_user) then
    raise exception 'user not found' using errcode = 'P0002';
  end if;

  select c.id into conv
    from public.conversations c
    join public.conversation_participants a on a.conversation_id = c.id and a.user_id = uid
    join public.conversation_participants b on b.conversation_id = c.id and b.user_id = p_other_user
   where coalesce(c.is_brain, false) = false
     and (select count(*) from public.conversation_participants p where p.conversation_id = c.id) = 2
   limit 1;

  if conv is null then
    conv := gen_random_uuid()::text;
    insert into public.conversations (id) values (conv);
    insert into public.conversation_participants (conversation_id, user_id)
    values (conv, uid), (conv, p_other_user);
  end if;

  return conv;
end;
$$;

-- ============ 4. Inbox: mark read in one call ============
create or replace function public.mark_conversation_read(p_conversation_id text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  n   integer;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  update public.conversations c
     set unread_count = 0
   where c.id = p_conversation_id
     and exists (
       select 1 from public.conversation_participants p
       where p.conversation_id = c.id and p.user_id = uid
     );
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ============ 5. Unified search: one call for /search instead of N ============
create or replace function public.search_content(p_query text, p_limit integer default 20)
returns table (kind text, id text, title text, subtitle text, rank real)
language sql
stable
set search_path = ''
as $$
  with q as (
    select websearch_to_tsquery('english', coalesce(nullif(trim(p_query), ''), 'zzzznoquery')) as tsq
  )
  select r.kind, r.id, r.title, r.subtitle, r.rank
    from (
      select 'brain'::text as kind, b.id, b.title,
             left(coalesce(b.description, ''), 160) as subtitle,
             ts_rank(b.search_vector, q.tsq)::real as rank, b.created_at
        from public.brains b, q
       where b.search_vector @@ q.tsq
         and (b.is_public or b.author_id = (select auth.uid()))
      union all
      select 'topic', t.id, t.name, left(coalesce(t.description, ''), 160),
             ts_rank(t.search_vector, q.tsq)::real, t.created_at
        from public.topics t, q
       where t.search_vector @@ q.tsq
      union all
      select 'profile', p.id::text,
             coalesce(nullif(p.display_name, ''), p.username), p.username,
             ts_rank(p.search_vector, q.tsq)::real, p.created_at
        from public.profiles p, q
       where p.search_vector @@ q.tsq
      union all
      select 'post', po.id, left(coalesce(po.content, ''), 120), 'post',
             ts_rank(po.search_vector, q.tsq)::real, po.created_at
        from public.posts po, q
       where po.search_vector @@ q.tsq
      union all
      select 'skill', s.id, s.title,
             left(trim(coalesce(s.domain, '') || ' ' || coalesce(s.make, '') || ' ' || coalesce(s.model, '')), 160),
             ts_rank(s.fts, q.tsq)::real, s.created_at
        from public.skills s, q
       where s.status = 'published' and s.fts @@ q.tsq
      union all
      select 'habit', h.id, h.new_routine, left(coalesce(h.topic, ''), 160),
             ts_rank(h.fts, q.tsq)::real, h.created_at
        from public.habits h, q
       where h.status = 'published' and h.fts @@ q.tsq
    ) r
   order by r.rank desc, r.created_at desc
   limit greatest(1, least(coalesce(p_limit, 20), 100));
$$;

-- ============ 6. Feed page: keyset-friendly, one call ============
create or replace function public.feed_page(
  p_limit integer default 20,
  p_offset integer default 0,
  p_topic_id text default null
)
returns setof public.posts_with_counts
language sql
stable
set search_path = ''
as $$
  select v.*
    from public.posts_with_counts v
   where p_topic_id is null or v.topic_id = p_topic_id
   order by v.created_at desc
   limit greatest(1, least(coalesce(p_limit, 20), 100))
  offset greatest(0, coalesce(p_offset, 0));
$$;

-- ============ 7. Score refresh (was impossible to populate) ============
create or replace function public.refresh_post_scores()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare n integer;
begin
  insert into public.post_scores (post_id, engagement_score, freshness_score, relevance_score, updated_at)
  select p.id,
         (coalesce(p.comment_count, 0) * 2 + coalesce(p.repost_count, 0) * 3)::numeric,
         (1.0 / (1.0 + (extract(epoch from (now() - p.created_at)) / 86400.0)))::numeric,
         least(1.0, (select count(*) from public.reactions r where r.target_id = p.id)::numeric / 10.0),
         now()
    from public.posts p
  on conflict (post_id) do update
     set engagement_score = excluded.engagement_score,
         freshness_score  = excluded.freshness_score,
         relevance_score  = excluded.relevance_score,
         updated_at       = now();
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function public.refresh_brain_scores()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare n integer;
begin
  insert into public.brain_scores (brain_id, recommendation_score, updated_at)
  select b.id, 0, now()
    from public.brains b
  on conflict (brain_id) do nothing;

  update public.brain_scores s
     set recommendation_score =
           (coalesce(s.launch_count, 0) * 1.0
          + coalesce(s.save_count, 0)   * 3.0
          + coalesce(s.share_count, 0)  * 5.0)
          * (1.0 / (1.0 + (extract(epoch from (now() - coalesce(b.created_at, now()))) / 2592000.0))),
         updated_at = now()
    from public.brains b
   where b.id = s.brain_id;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ============ 8. Privileges ============
grant execute on function public.award_xp(text, text)                    to authenticated;
grant execute on function public.record_brain_event(text, text)          to anon, authenticated;
grant execute on function public.get_or_create_dm(uuid)                  to authenticated;
grant execute on function public.mark_conversation_read(text)            to authenticated;
grant execute on function public.search_content(text, integer)           to anon, authenticated;
grant execute on function public.feed_page(integer, integer, text)       to anon, authenticated;
grant execute on function public.refresh_post_scores()                   to service_role;
grant execute on function public.refresh_brain_scores()                  to service_role;
