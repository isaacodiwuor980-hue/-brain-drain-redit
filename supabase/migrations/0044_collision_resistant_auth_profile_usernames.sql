-- Use a UUID-derived 32-character username fallback for Auth-triggered
-- profile creation. The previous first-eight-character suffix had only 32
-- bits of uniqueness and could collide under the unique username index.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  supplied_username text;
  generated_username text;
BEGIN
  supplied_username := lower(btrim(coalesce(new.raw_user_meta_data->>'username', '')));

  IF supplied_username ~ '^[A-Za-z0-9_]{3,32}$' THEN
    generated_username := supplied_username;
  ELSE
    generated_username := 'user_' || left(replace(new.id::text, '-', ''), 27);
  END IF;

  INSERT INTO public.profiles (id, username, display_name)
  VALUES (
    new.id,
    generated_username,
    left(btrim(coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'display_name', '')), 80)
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN new;
END;
$func$;
