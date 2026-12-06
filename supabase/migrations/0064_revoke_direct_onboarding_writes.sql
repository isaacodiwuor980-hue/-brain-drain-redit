-- Enforce the receipt-backed onboarding write path.
-- The API reads onboarding directly with service_role, but all creates and
-- state transitions are performed by the SECURITY DEFINER start_onboarding_v1
-- and advance_onboarding_v2 RPCs. Direct service-role DML would let a stale
-- route or worker bypass the revision/receipt protocol.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.onboarding
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.onboarding TO service_role;
