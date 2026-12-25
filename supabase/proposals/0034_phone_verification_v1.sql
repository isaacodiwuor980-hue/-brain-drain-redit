-- PROPOSAL ONLY — do not apply.
--
-- Phone verification for Circle participation.
--
-- The product wants phone-verified Circles (a stronger signal than an email
-- address, and something moderators can act on). This proposal stores only
-- HMAC digests: no plaintext number, no plaintext code. It also encodes the
-- behaviour that makes verification mean anything:
--
--   * a code is single-use — confirming consumes the request, so a replayed
--     confirm cannot verify a second device;
--   * a code expires, and an expired code cannot be revived by a later confirm;
--   * wrong guesses are counted and lock the request, so a six-digit code is
--     not brute-forceable;
--   * starting a new request invalidates any older outstanding one, so only the
--     newest message can be used;
--   * one verified number per owner, replaced (not duplicated) by re-verification.
--
-- Acceptance tests:
--   api-server/src/routes/phone-verification.http.test.ts
--   api-server/src/routes/phone-verification.migration.test.ts

BEGIN;

CREATE TABLE IF NOT EXISTS public.phone_verification_requests_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  phone_hash text NOT NULL CHECK (phone_hash ~ '^[0-9a-f]{64}$'),
  code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_phone_verification_requests_v1_owner
  ON public.phone_verification_requests_v1 (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.verified_phones_v1 (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  phone_hash text NOT NULL CHECK (phone_hash ~ '^[0-9a-f]{64}$'),
  verified_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.phone_verification_requests_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.verified_phones_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.phone_verification_requests_v1, public.verified_phones_v1
  FROM PUBLIC, anon, authenticated, service_role;

-- ── Start ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.start_phone_verification_v1(
  p_owner uuid,
  p_phone_hash text,
  p_code_hash text,
  p_ttl_seconds integer DEFAULT 600
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $start$
DECLARE
  v_request_id uuid;
  v_expires_at timestamptz;
BEGIN
  IF p_owner IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_owner) THEN
    RAISE EXCEPTION 'unknown owner' USING ERRCODE = '42501';
  END IF;
  IF p_phone_hash !~ '^[0-9a-f]{64}$' OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid digest' USING ERRCODE = '22023';
  END IF;
  IF p_ttl_seconds IS NULL OR p_ttl_seconds NOT BETWEEN 60 AND 1800 THEN
    RAISE EXCEPTION 'invalid ttl' USING ERRCODE = '22023';
  END IF;

  -- Only the newest outstanding code is usable.
  UPDATE public.phone_verification_requests_v1
     SET consumed_at = now()
   WHERE owner_id = p_owner AND consumed_at IS NULL;

  INSERT INTO public.phone_verification_requests_v1
    (owner_id, phone_hash, code_hash, expires_at)
  VALUES
    (p_owner, p_phone_hash, p_code_hash, now() + make_interval(secs => p_ttl_seconds))
  RETURNING id, expires_at INTO v_request_id, v_expires_at;

  RETURN jsonb_build_object(
    'request_id', v_request_id,
    'expires_at', v_expires_at
  );
END;
$start$;

-- ── Confirm ─────────────────────────────────────────────────────────────────
-- Returns a status, never an exception, for the three ordinary outcomes:
--   verified | mismatch | expired | locked
CREATE OR REPLACE FUNCTION public.confirm_phone_verification_v1(
  p_owner uuid,
  p_phone_hash text,
  p_code_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $confirm$
DECLARE
  v_request public.phone_verification_requests_v1%ROWTYPE;
BEGIN
  IF p_owner IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_owner) THEN
    RAISE EXCEPTION 'unknown owner' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_request
    FROM public.phone_verification_requests_v1
   WHERE owner_id = p_owner
     AND consumed_at IS NULL
     AND phone_hash = p_phone_hash
   ORDER BY created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  IF v_request.expires_at <= now() THEN
    UPDATE public.phone_verification_requests_v1
       SET consumed_at = now()
     WHERE id = v_request.id;
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  IF v_request.attempts >= v_request.max_attempts THEN
    RETURN jsonb_build_object('status', 'locked', 'attempts_left', 0);
  END IF;

  IF v_request.code_hash <> p_code_hash THEN
    UPDATE public.phone_verification_requests_v1
       SET attempts = attempts + 1
     WHERE id = v_request.id
    RETURNING * INTO v_request;

    IF v_request.attempts >= v_request.max_attempts THEN
      RETURN jsonb_build_object('status', 'locked', 'attempts_left', 0);
    END IF;

    RETURN jsonb_build_object(
      'status', 'mismatch',
      'attempts_left', v_request.max_attempts - v_request.attempts
    );
  END IF;

  UPDATE public.phone_verification_requests_v1
     SET consumed_at = now()
   WHERE id = v_request.id;

  INSERT INTO public.verified_phones_v1 (owner_id, phone_hash)
  VALUES (p_owner, p_phone_hash)
  ON CONFLICT (owner_id) DO UPDATE
    SET phone_hash = EXCLUDED.phone_hash,
        verified_at = now();

  RETURN jsonb_build_object('status', 'verified', 'verified_at', now());
END;
$confirm$;

REVOKE ALL ON FUNCTION public.start_phone_verification_v1(uuid, text, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.confirm_phone_verification_v1(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
