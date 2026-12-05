-- Enforce the same one-active-application-per-user invariant that the
-- expert application API already expects. Rejected applications may be
-- resubmitted as a new application; draft, pending_review and verified may not
-- be duplicated by concurrent requests or retries.
CREATE UNIQUE INDEX IF NOT EXISTS experts_one_active_application_per_user
  ON public.experts (user_id)
  WHERE user_id IS NOT NULL
    AND credential_status IN ('draft', 'pending_review', 'verified');
