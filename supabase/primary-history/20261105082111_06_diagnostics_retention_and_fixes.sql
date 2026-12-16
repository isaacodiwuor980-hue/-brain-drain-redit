-- MIGRATION 06 - DIAGNOSTICS, RETENTION, REMAINING SECURITY HOLE

-- ---------- 1. SECURITY: anyone could insert themselves into ANY conversation ----------
drop policy if exists "users can insert themselves into a conversation" on public.conversation_participants;
create policy "users can bootstrap their own new conversation"
on public.conversation_participants
for insert to authenticated
with check (
  (select auth.uid()) = user_id
  and not exists (
    select 1 from public.conversation_participants p
    where p.conversation_id = conversation_participants.conversation_id
  )
);

-- ---------- 2. ANALYTICS RETENTION ----------
create or replace function public.prune_analytics(p_keep_days integer default 90)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare n integer;
begin
  if coalesce(p_keep_days, 0) < 7 then
    raise exception 'p_keep_days must be >= 7' using errcode = '22023';
  end if;
  delete from public.analytics_events
   where server_created_at < now() - make_interval(days => p_keep_days);
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------- 3. SELF-SERVE DIAGNOSTICS ----------
create or replace function public.db_diagnostics()
returns table (severity text, area text, object text, finding text, fix text)
language sql
stable
set search_path = ''
as $$
  select d.severity, d.area, d.object, d.finding, d.fix
    from (
      select 'critical'::text as severity, 'rls'::text as area, c.relname::text as object,
             'RLS is disabled'::text as finding,
             format('alter table public.%I enable row level security;', c.relname) as fix
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity

      union all
      select 'high', 'rls', c.relname,
             'RLS enabled with 0 policies (invisible to anon/authenticated)',
             format('add a policy on public.%I', c.relname)
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
         and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)

      union all
      select 'medium', 'rls', p.tablename,
             format('INSERT policy "%s" has no WITH CHECK', p.policyname),
             'add with check (...) to the policy'
        from pg_policies p
       where p.schemaname = 'public' and p.cmd = 'INSERT' and p.with_check is null

      union all
      select 'high', 'index', con.conrelid::regclass::text,
             format('FK %s on (%s) has no supporting index', con.conname, cols.names),
             format('create index on public.%I (%s);', con.conrelid::regclass, cols.names)
        from pg_constraint con
        cross join lateral (
          select string_agg(a.attname, ', ' order by k.ord) as names
            from unnest(con.conkey) with ordinality k(attnum, ord)
            join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum
        ) cols
       where con.contype = 'f'
         and con.connamespace = 'public'::regnamespace
         and not exists (
           select 1 from pg_index i
            where i.indrelid = con.conrelid
              and (i.indkey::int2[])[1:array_length(con.conkey, 1)] = con.conkey
         )

      union all
      select 'medium', 'index', c.relname, 'table has no primary key', 'add a primary key'
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r'
         and not exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'p')

      union all
      select 'low', 'realtime', c.relname, 'not in supabase_realtime publication',
             format('alter publication supabase_realtime add table public.%I;', c.relname)
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r'
         and c.relname in ('messages','conversations','notifications')
         and not exists (
           select 1 from pg_publication_tables pt
            where pt.pubname = 'supabase_realtime' and pt.schemaname = 'public' and pt.tablename = c.relname
         )

      union all
      select 'high', 'rls', c.relname, 'view runs as owner and bypasses RLS',
             format('alter view public.%I set (security_invoker = true);', c.relname)
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'v'
         and coalesce((select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'), 'false') <> 'true'

      union all
      select 'medium', 'data', 'posts',
             format('%s rows have comment_count out of sync', count(*)),
             'update public.posts p set comment_count = (select count(*) from public.comments c where c.post_id = p.id);'
        from public.posts p
       where p.comment_count <> (select count(*) from public.comments c where c.post_id = p.id)
      having count(*) > 0

      union all
      select 'medium', 'data', 'communities',
             format('%s rows have member_count out of sync', count(*)),
             'update public.communities x set member_count = (select count(*) from public.community_members m where m.community_id = x.id);'
        from public.communities x
       where x.member_count <> (select count(*) from public.community_members m where m.community_id = x.id)
      having count(*) > 0

      union all
      select 'high', 'function', p.proname, 'SECURITY DEFINER without search_path pinned',
             format('alter function public.%I(%s) set search_path = '''';', p.proname, pg_get_function_identity_arguments(p.oid))
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosecdef
         and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%')
    ) d
   order by case d.severity when 'critical' then 1 when 'high' then 2 when 'medium' then 3 else 4 end,
            d.area, d.object;
$$;

grant execute on function public.db_diagnostics()          to service_role;
grant execute on function public.prune_analytics(integer) to service_role;

-- ---------- 4. refresh planner stats ----------
analyze;
