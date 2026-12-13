-- Brain Drain — seed data (idempotent)
-- Run with: psql "$DATABASE_URL" -f supabase/seeds/001_seed_data.sql
-- Or via Supabase Studio SQL editor.
--
-- All inserts use ON CONFLICT DO NOTHING so re-running is safe.

-- ── Topics ──────────────────────────────────────────────────────────────────
insert into public.topics (id, name, description, category, "order") values
  ('ai-safety', 'AI Safety', 'Alignment, interpretability, and governance of AI systems', 'Technology', 1),
  ('health', 'Health & Medicine', 'Evidence-based health, nutrition, and medical decision-making', 'Health', 2),
  ('finance', 'Personal Finance', 'Investing, saving, and financial planning', 'Finance', 3),
  ('career', 'Career & Work', 'Professional growth, job changes, and workplace decisions', 'Career', 4),
  ('relationships', 'Relationships', 'Family, dating, and social dynamics', 'Life', 5),
  ('creativity', 'Creativity & Design', 'Art, writing, product design, and creative process', 'Creativity', 6)
on conflict (id) do nothing;

-- ── Profile rows are not part of this topic seed. The active application
--    uses Supabase Auth and canonical auth.users UUIDs; historical Firebase
--    identity mappings are not part of the current request path.
--    No seed profiles are needed here.

-- ── Verify ──────────────────────────────────────────────────────────────────
select 'topics' as table_name, count(*) as rows from public.topics;
