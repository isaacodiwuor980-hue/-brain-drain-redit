-- Opt-in for showing labels on a profile. Both default off. Source only; not
-- applied to any database by this change.
CREATE TABLE IF NOT EXISTS public.profile_label_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  show_expertise boolean NOT NULL DEFAULT false,
  show_social_style boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.profile_label_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.profile_label_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profile_label_settings TO service_role;

-- The API can only reach the public schema, so writing the settings and
-- reading evidence stay service-role only.
CREATE OR REPLACE FUNCTION public.set_profile_label_settings_v1(
  p_user_id uuid, p_show_expertise boolean, p_show_social_style boolean
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
  INSERT INTO public.profile_label_settings (user_id, show_expertise, show_social_style)
  VALUES (p_user_id, p_show_expertise, p_show_social_style)
  ON CONFLICT (user_id) DO UPDATE SET
    show_expertise = excluded.show_expertise,
    show_social_style = excluded.show_social_style,
    updated_at = now();
$function$;
REVOKE ALL ON FUNCTION public.set_profile_label_settings_v1(uuid, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_profile_label_settings_v1(uuid, boolean, boolean) TO service_role;
