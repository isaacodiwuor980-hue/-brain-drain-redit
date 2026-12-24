-- PROPOSAL ONLY — do not apply.
--
-- Item J: Phone verification OTP lifecycle with attempt caps, lockouts, and
-- provider-confirmed verification state (never client-asserted).

BEGIN;

CREATE TABLE IF NOT EXISTS public.phone_verifications_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  phone_e164 text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  otp_hash text CHECK (otp_hash IS NULL OR otp_hash ~ '^[a-f0-9]{64}$'),
  provider_message_id text,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 5),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts = 5),
  expires_at timestamptz,
  verified_at timestamptz,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE public.phone_verifications_v1 FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.phone_verifications_v1 ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.start_phone_verification_v1(
  p_user_id uuid,
  p_phone_e164 text,
  p_otp_hash text,
  p_provider_message_id text,
  p_ttl_seconds integer DEFAULT 600
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_row public.phone_verifications_v1%ROWTYPE;
BEGIN
  IF p_user_id IS NULL
     OR p_phone_e164 IS NULL OR p_phone_e164 !~ '^\+[1-9][0-9]{6,14}$'
     OR p_otp_hash IS NULL OR p_otp_hash !~ '^[a-f0-9]{64}$'
     OR length(btrim(coalesce(p_provider_message_id, ''))) = 0
     OR p_ttl_seconds NOT BETWEEN 60 AND 900 THEN
    RAISE EXCEPTION 'Invalid phone verification challenge' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row FROM public.phone_verifications_v1 WHERE user_id = p_user_id FOR UPDATE;
  IF FOUND AND v_row.locked_until IS NOT NULL AND v_row.locked_until > now() THEN
    RETURN 'locked';
  END IF;

  INSERT INTO public.phone_verifications_v1 (
    user_id, phone_e164, otp_hash, provider_message_id, attempt_count,
    expires_at, verified_at, locked_until, updated_at
  )
  VALUES (
    p_user_id, p_phone_e164, p_otp_hash, btrim(p_provider_message_id), 0,
    now() + make_interval(secs => p_ttl_seconds), NULL, NULL, now()
  )
  ON CONFLICT (user_id) DO UPDATE
    SET phone_e164 = EXCLUDED.phone_e164,
        otp_hash = EXCLUDED.otp_hash,
        provider_message_id = EXCLUDED.provider_message_id,
        attempt_count = 0,
        expires_at = EXCLUDED.expires_at,
        verified_at = NULL,
        locked_until = NULL,
        updated_at = now();

  RETURN 'pending';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.verify_phone_otp_v1(
  p_user_id uuid,
  p_otp_hash text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_row public.phone_verifications_v1%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_otp_hash IS NULL OR p_otp_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid phone verification attempt' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row FROM public.phone_verifications_v1 WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_row.locked_until IS NOT NULL AND v_row.locked_until > now() THEN RETURN 'locked'; END IF;
  IF v_row.otp_hash IS NULL OR v_row.verified_at IS NOT NULL THEN RETURN 'already_used'; END IF;
  IF v_row.expires_at IS NULL OR v_row.expires_at <= now() THEN RETURN 'expired'; END IF;

  IF v_row.otp_hash <> p_otp_hash THEN
    UPDATE public.phone_verifications_v1
    SET attempt_count = v_row.attempt_count + 1,
        locked_until = CASE WHEN v_row.attempt_count + 1 >= v_row.max_attempts THEN now() + interval '15 minutes' ELSE NULL END,
        updated_at = now()
    WHERE user_id = p_user_id;
    RETURN CASE WHEN v_row.attempt_count + 1 >= v_row.max_attempts THEN 'locked' ELSE 'invalid_code' END;
  END IF;

  UPDATE public.phone_verifications_v1
  SET otp_hash = NULL,
      verified_at = now(),
      locked_until = NULL,
      updated_at = now()
  WHERE user_id = p_user_id;

  RETURN 'verified';
END;
$fn$;

REVOKE ALL ON FUNCTION public.start_phone_verification_v1(uuid, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_phone_otp_v1(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_phone_verification_v1(uuid, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_phone_otp_v1(uuid, text) TO service_role;

COMMIT;
