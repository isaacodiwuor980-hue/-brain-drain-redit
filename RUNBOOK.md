# Runbook — Brain Drain

## On-call rotation

- **Primary:** [name + phone]
- **Secondary:** [name + phone]
- **Escalation:** [name + phone]

## Alerting

Configure alerts for:
- **Error rate > 5%** on `/api/*` routes (5-min window)
- **p(95) latency > 2s** on `/api/feed`
- **Liveness failure** on `/api/healthz` or **readiness failure** on `/api/ready` (3 consecutive failures)
- **Server restart count** > 5 in 10 minutes (crash loop)
- **Disk usage** > 80% (analytics JSONL + logs)
- **Supabase connection errors** > 10 in 1 minute

---

## Incident Response

### SEV-1: App completely down

1. **Acknowledge** the alert within 5 minutes.
2. **Check liveness and readiness:** `curl -sf https://domain.com/api/healthz` and `curl -sf https://domain.com/api/ready`.
   - If liveness is 200 but readiness is 503, inspect the readiness checks (Supabase Auth, Supabase Postgres and Redis).
   - If liveness is non-200 or times out, SSH into the server.
3. **Check processes:**
   ```bash
   pgrep -af "node dist/server"
   pgrep -af "keep-server-alive"
   tail -50 logs/bd-server.log
   ```
4. **Restart if needed:**
   ```bash
   bash scripts/ensure-server.sh   # idempotent — safe to run any time
   ```

   > **⚠️ SANDBOX REAPER — READ BEFORE CHANGING LAUNCH COMMANDS**
   > The agent sandbox SIGKILLs every process that is still a descendant
   > of the shell that launched it, the moment that command finishes.
   > `setsid`, `nohup`, and `disown` do NOT protect against it. The ONLY
   > escape is double-fork orphaning: the wrapper must already have
   > ppid=1 (reparented to tini, PID 1) BEFORE the launching command
   > exits. `ensure-server.sh` does this via
   > `bash -c 'setsid bash scripts/keep-server-alive.sh & exit 0'`.
   > NEVER simplify that to `setsid ... &` — the preview will die the
   > instant your command ends and you will chase phantom bugs.
5. **If crash-looping:** check for bad deploy.
   ```bash
   # Rollback to last known good
   git log --oneline -5
   git checkout HEAD~1
   npm run build
   bash scripts/deploy.sh
   ```
6. **Communicate:** post status update on status page within 15 minutes.

### SEV-2: Degraded performance

1. **Check load:** `top` / `htop` — is CPU/memory saturated?
2. **Check logs:** `tail -100 logs/bd-server.log | grep -i error`
3. **Check Supabase:** is the dashboard showing elevated latency?
4. **Scale up:** increase instance count or upgrade instance size.
5. **If analytics file is huge:**
   ```bash
   ls -lh data/analytics-events.jsonl
   # If > 1GB, rotate:
   mv data/analytics-events.jsonl data/analytics-events.$(date +%Y%m%d).jsonl
   # Server creates a new file on next write.
   ```

### SEV-3: Single user report

1. Reproduce locally with the user's steps.
2. Check `/api/client-errors` logs for their session:
   ```bash
   grep "Client error" logs/bd-server.log | tail -20
   ```
3. File issue. Fix in next deploy.

---

## Common Failures + Fixes

### Failure: "Cannot find module 'vite'" or "esbuild: not found" during `npm run build`
- **Cause:** `npm ci` ran with `--production` / `--omit=dev`, skipping `devDependencies` required to build the client and server bundles.
- **Fix:** Run `npm ci` without `--production` before running `npm run build`.

### Failure: Blank page in browser
- **Cause 1:** Server running in dev mode (`NODE_ENV` not set to `production`).
  - **Fix:** Set `NODE_ENV=production`, restart.
- **Cause 2:** Stale service worker from a previous dev session.
  - **Fix:** In browser DevTools → Application → Service Workers → Unregister. Hard refresh.
- **Cause 3:** `X-Frame-Options: DENY` blocking iframe preview.
  - **Fix:** Verify `server.ts` sets `SAMEORIGIN` (not `DENY`).

### Failure: "Supabase GET failed: 401"
- **Cause:** `SUPABASE_SERVICE_ROLE_KEY` is wrong or expired.
- **Fix:** Regenerate in Supabase dashboard → Settings → API → service_role key. Update `.env`, restart.

### Failure: Supabase Auth token verification fails
- **Cause:** missing, expired or invalid Supabase access token (401), a Supabase Auth outage (502), or API project configuration mismatch (500).
- **Check:** Ensure the browser and API use the same Supabase project URL. Verify `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`.
- **Fix:** Refresh the Supabase session or sign in again; check Auth availability. Never log or share access tokens.

### Failure: Rate limit (429) on legitimate traffic
- **Cause:** `RATE_LIMIT_MAX` too low for the traffic level.
- **Fix:** Increase `RATE_LIMIT_MAX` in `.env` (default 60/min). Production must keep `REDIS_URL` configured to the same shared Redis service on every API instance.

### Failure: API returns 503 — rate limiting service unavailable
- **Cause:** Production rate limiting fails closed when `REDIS_URL` is missing, Redis is unreachable, or Redis commands fail.
- **Check:** `curl -sf https://domain.com/api/ready` and inspect `checks.redis`; verify `REDIS_URL` is present on every API instance, TLS mode and credentials are correct, and the Redis endpoint is reachable from the API network.
- **Fix:** Restore the shared Redis service or correct its connection settings. The client retries transient disconnects; requests remain 503 until Redis is ready. Do not enable per-instance in-memory fallback in production or disable the fail-closed behavior.

### Failure: IndexedDB quota exceeded
- **Cause:** User's browser storage is full (usually from analytics events).
- **Fix:** This is handled client-side by the IDB layer. If persistent, user can clear site data in DevTools.

---

## Maintenance Mode

```bash
# Enable (returns 503 on all routes except /api/healthz)
echo "MAINTENANCE_MODE=true" >> .env
bash scripts/deploy.sh

# Disable
sed -i 's/MAINTENANCE_MODE=true/MAINTENANCE_MODE=false/' .env
bash scripts/deploy.sh
```

---

## Backup + Restore — recovery gate, not verified

**Do not schedule backups or attempt a restore based only on this runbook.** CI now performs a synthetic encrypted PostgreSQL dump/restore round-trip against a disposable PostgreSQL instance. No backup or restore has been performed against the connected Supabase project, and Storage/Auth/project configuration recovery remains unverified. Confirm the target project, backup retention, encryption-key custody, access policy and restore destination with the project owner before any live operation.

### PostgreSQL-only encrypted backup

The script `scripts/backup-supabase.sh` requires `SUPABASE_DB_URL`, `BACKUP_AGE_RECIPIENT`, `pg_dump`, `pg_restore`, `age` and `python3`. It creates a custom-format PostgreSQL dump, validates its archive listing, encrypts it with age and retains existing backups. It does not include Supabase Storage objects, Supabase Auth user/session records, Edge Functions, project settings, secrets, deployment config or prove restoration.

Only after exact-target approval, execute it from a controlled host with the database URL and age recipient supplied through a secure environment/secret manager—not command history, chat or logs:

```bash
BACKUP_DIR=/secure/encrypted-backups bash scripts/backup-supabase.sh
```

Verify the encrypted archive file's custody, permissions, timestamp, size and checksum using the approved storage process. Do not automatically prune previous backups.

### Restore rehearsal

A restore test must use a separately approved, isolated destination. **Never restore over the current production database to test a backup.** Decrypt only in a protected temporary directory using the separately held age identity, ensure the output filesystem is encrypted and access-restricted, then use `pg_restore` against the isolated database. Compare schema, constraints, indexes, functions, grants, migration history and synthetic workflows. Record aggregate outcomes and cleanup/retention; do not expose user rows or credentials.

The database archive is only one recovery component. Separately inventory Storage objects and Supabase Auth users/sessions, Edge Functions, project settings, secrets, app/deployment config and scheduled jobs. A database-only restore is not a complete application recovery.

See `BACKUP_AND_RESTORE_REVIEW.md` and `RECOVERY_VERIFICATION_PROPOSAL.md`. Until an isolated restore drill and external-service recovery are verified, mark recovery **unverified** and do not run live migrations, destructive SQL or production deployment.

---

## Feature rollback — preserve data

For an incident involving the new mentorship lifecycle (migration 0058), stop writes by setting the application environment gate `SUPABASE_MENTORSHIP_ENABLED=false` and, through an authorized operator, setting the database flag `mentorship_v1=false`. Verify the API returns `FEATURE_DISABLED` and makes no RPC calls. Keep migration 0058, the mentorship rows and operation receipts intact; do not drop the functions/tables or rewrite state as a first response. Roll back application code only after both gates are confirmed off. A forward migration and any destructive cleanup require separate review and approval.

Other high-risk gates (identity provisioning, weighted voting, shared Stories/messaging/Circles, live TSRG and following) also remain default-off; verify both deployment and database gates before any incident response. A client-side setting is not a security control.

---

## Legacy Brain snapshot writer — retired pending complete sync

### Shared messaging release and rollback boundary

Conversation history, list and direct-message creation now use server-only database RPCs: `read_conversation_messages_v1` (0060), `list_conversations_for_member_v1` and `create_direct_conversation_v1` (0062). These RPCs validate the mapped participant, hold membership/follow row locks while the transaction runs, use deterministic pair IDs, and refuse to repair inconsistent pre-existing membership. Migration 0062 revokes direct service-role DML on conversations, conversation_participants and messages; the existing idempotent send RPC remains the only message writer. The application and database messaging flags remain false by default. In an incident, turn off the application gate and database `shared_messaging_v1` gate; preserve existing messages and memberships. Do not drop RPCs, truncate message tables or rewrite participant rows as rollback.

The mounted `POST /api/brains` endpoint now returns `503` with `Cache-Control: no-store` before any database call. The historical `public.save_brain_atomic(uuid,jsonb,jsonb)` RPC is no longer an approved save path: it has no expected revision or durable operation receipt and does not round-trip every rich Brain/Node field. Migration `0061_revoke_legacy_brain_snapshot_writer.sql` conditionally revokes EXECUTE from `PUBLIC`, `anon`, `authenticated` and `service_role` while preserving the function and every existing Brain/node row.

Do not apply migration 0005 as a prerequisite for this API build and do not re-enable the legacy RPC. The unmounted CAS/journal prototype is not a replacement ready for user data: it lacks complete model serialization, session binding, durable multi-device reconciliation, and end-to-end client integration. Local/offline drafts remain a separate path and must not be represented as cloud-synced.

A future Brain sync release requires a reviewed full-schema mapping, server-issued revision/session fencing, stable idempotency receipts, conflict and lost-response recovery, attachment/media integrity, ownership checks, independent-device concurrency tests, and staged restore verification. Only then should a new versioned writer be introduced. The existing 0005 function and rows are retained for audit; do not drop or backfill them as part of a rollback. PGlite tests do not prove live database grants or older deployed API instances. No migration was applied by this agent.


---

## Reaction preview and online status (local scaffolding)

- `0007_identity_reactions_flags.sql` adds `reactions.reaction_tier_source` (source marker, not a tier value), `user_identity_map`, default-off `server_feature_flags`, and a service-role toggle function. `0008_set_post_reaction.sql` adds a separate desired-state setter. Their real deployment status, schema compatibility and effective grants must be verified before any use.
- `0009_reaction_preview.sql` introduced `preview_reaction_state(uuid,text,text)`, a read-only helper with no useful concurrency token or tier semantics. It is not wired to the current API. Migration `0024_versioned_two_step_weighted_reactions.sql` now conditionally revokes its EXECUTE privilege from all client roles and `service_role`; preserve the function object for audit rather than using it as a live preview.
- `GET /api/tsrg/status` is hard-disabled and returns `experimental_feed_available: false` with `Cache-Control: no-store`. The feed route also contains a source-level interlock that runtime flags cannot override. This is still not a substitute for database grants or protection against older deployed APIs; migration, writer inventory, and staged privacy checks remain mandatory.
- Before applying any migration: require an isolated staging project, verified backups and restore plan, explicit approval, deployed-schema and permissions inspection, and staged tests. For current connected Primary/Staging schema status and remaining owner-blocked acceptance gates, see `docs/OWNER_ACCEPTANCE_RUNBOOK_2026-12-22.md` and `docs/MIGRATION_PROVENANCE_AND_RECONCILIATION_2026-12-22.md`. Avoid production deployment until all remaining recovery, Auth, two-account HTTP, and Cloudflare runtime acceptance gates pass.

---

## Contact

- **Repo:** https://github.com/isaacodiwuor980-hue/-brain-drain-redit
- **Status page:** [owner-configured status URL]
- **On-call:** [owner-configured escalation URL]


## Historical Firebase identity-mapping design — superseded

This section is historical only. The Supabase-Auth-only branch uses the verified Supabase Auth UUID directly as the application identity; active API requests no longer query `user_identity_map` or provision Firebase-linked shadow users. Historical tables and migrations are deliberately retained until production schema, ledger, rows, grants and backup/restore state are verified. Do not drop or alter production identity-map objects based on the code migration alone.

Roll back API code only after assessing the prior version's ownership and non-atomic write risks; do not drop mapping rows or database functions without a reviewed backup and explicit authorization. Preserve local data and expose failures to users. See `PRODUCTION_READINESS_ROADMAP.md` and `NEXT_SESSION_STAGING_CHECKLIST.md`.
