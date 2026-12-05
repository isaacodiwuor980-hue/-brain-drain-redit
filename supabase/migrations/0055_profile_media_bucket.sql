-- Supabase Storage bucket used for public profile avatars and cover images.
-- The application API validates bytes and writes to the server-mapped owner path.
-- Browser roles do not receive direct Storage object write privileges.
--
-- Keep the bucket public because profile image URLs are intentionally public
-- display assets. Never store private documents in this bucket.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'profile-media',
  'profile-media',
  true,
  2097152,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DO $verification$
DECLARE
  v_bucket storage.buckets%ROWTYPE;
BEGIN
  SELECT * INTO v_bucket
    FROM storage.buckets
   WHERE id = 'profile-media';

  IF NOT FOUND
     OR v_bucket.name <> 'profile-media'
     OR v_bucket.public IS DISTINCT FROM true
     OR v_bucket.file_size_limit IS DISTINCT FROM 2097152
     OR v_bucket.allowed_mime_types IS DISTINCT FROM ARRAY['image/jpeg', 'image/png', 'image/webp']::text[] THEN
    RAISE EXCEPTION 'profile-media bucket configuration does not match the application contract';
  END IF;
END
$verification$;
