-- Do not let a duplicate user-supplied username abort Supabase Auth user
-- creation. Prefer the requested username; on any conflict, retry with the
-- 120-bit UUID-derived fallback. The fallback remains within 32 characters.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  supplied_username text;
  fallback_username text;
  chosen_name text;
  display_name_value text;
BEGIN
  supplied_username := lower(btrim(coalesce(new.raw_user_meta_data->>'username', '')));
  display_name_value := left(
    btrim(coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'display_name', '')),
    80
  );
  fallback_username := 'u_' || left(replace(new.id::text, '-', ''), 30);

  IF supplied_username ~ '^[A-Za-z0-9_]{3,32}$' THEN
    chosen_name := supplied_username;
  ELSE
    chosen_name := fallback_username;
  END IF;

  INSERT INTO public.profiles (id, username, display_name)
  VALUES (new.id, chosen_name, display_name_value)
  ON CONFLICT DO NOTHING;

  -- A username collision should not abort auth.users INSERT. Retry once with
  -- the UUID-derived name; this also safely handles an invalid metadata name.
  IF NOT FOUND THEN
    INSERT INTO public.profiles (id, username, display_name)
    VALUES (new.id, fallback_username, display_name_value)
    ON CONFLICT (id) DO NOTHING;
  END IF;

  RETURN new;
END;
$func$;
