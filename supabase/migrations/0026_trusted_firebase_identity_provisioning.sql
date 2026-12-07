-- Trusted Firebase -> Supabase identity provisioning.
--
-- The API verifies the Firebase ID token before asking Supabase Auth Admin
-- to create a non-interactive shadow auth.users row. This function links only
-- that server-created row, identified by server-controlled app_metadata.
-- It never derives an identity from email or a Firebase UID's UUID shape.
--
-- The Supabase service_role key remains server-only. The identity map remains
-- inaccessible to browser roles and service_role retains SELECT-only table
-- access; this SECURITY DEFINER function is the only provisioning primitive.

CREATE OR REPLACE FUNCTION public.provision_firebase_identity(
  p_firebase_subject text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  v_supabase_uid uuid;
  v_candidate_count integer;
  v_existing_uid uuid;
BEGIN
  IF p_firebase_subject IS NULL
     OR length(p_firebase_subject) NOT BETWEEN 1 AND 128
     OR p_firebase_subject !~ '^[A-Za-z0-9_-]+$' THEN
    RAISE EXCEPTION 'Invalid Firebase subject' USING ERRCODE = '22023';
  END IF;

  -- Serialize simultaneous first requests for the same Firebase account.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_firebase_subject, 0));

  -- Only a user created by this server-side flow can be linked. app_metadata
  -- is admin-controlled; clients cannot edit it through the normal user API.
  SELECT count(*)::integer
    INTO v_candidate_count
    FROM auth.users
   WHERE raw_app_meta_data ->> 'brain_drain_identity' = 'firebase-v1'
     AND raw_app_meta_data ->> 'brain_drain_firebase_subject' = p_firebase_subject;

  IF v_candidate_count <> 1 THEN
    RAISE EXCEPTION 'Verified Firebase shadow identity unavailable'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT id
    INTO v_supabase_uid
    FROM auth.users
   WHERE raw_app_meta_data ->> 'brain_drain_identity' = 'firebase-v1'
     AND raw_app_meta_data ->> 'brain_drain_firebase_subject' = p_firebase_subject
   FOR UPDATE;

  IF v_supabase_uid IS NULL THEN
    RAISE EXCEPTION 'Verified Firebase shadow identity unavailable'
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.user_identity_map(firebase_subject, supabase_uid)
    VALUES (p_firebase_subject, v_supabase_uid)
    ON CONFLICT (firebase_subject) DO NOTHING;

  SELECT supabase_uid
    INTO v_existing_uid
    FROM public.user_identity_map
   WHERE firebase_subject = p_firebase_subject;

  IF v_existing_uid IS DISTINCT FROM v_supabase_uid THEN
    RAISE EXCEPTION 'Firebase identity is already linked to another account'
      USING ERRCODE = '23505';
  END IF;

  RETURN v_existing_uid;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Firebase identity mapping conflict'
      USING ERRCODE = '23505';
END;
$function$;

REVOKE ALL ON FUNCTION public.provision_firebase_identity(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.provision_firebase_identity(text)
  TO service_role;
