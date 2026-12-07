-- Preserve 120 bits of the UUID in the generated username while respecting
-- the application's 32-character maximum (2-character prefix + 30 hex chars).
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
    generated_username := 'u_' || left(replace(new.id::text, '-', ''), 30);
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
