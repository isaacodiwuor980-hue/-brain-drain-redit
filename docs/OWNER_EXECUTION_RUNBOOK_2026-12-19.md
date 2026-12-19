# MindSpool Owner Execution Runbook (2026-12-19)

All repository-side code, tests, builds, cross-runtime parity fixes, and read-only audits on PR #140 (`arena/c9dd24a3-brain-drain-redit`) are complete and passing CI. The items below require **owner-level privileges, live credentials, or explicit release approval** and were intentionally NOT mutated by automation.

---

## Live Baseline Verified (2026-12-19, Read-Only)

- **GitHub default branch:** `main` (verified). **Open issues:** `0`.
- **Both Supabase projects:** 8/8 services `ACTIVE_HEALTHY` (`auth` GoTrue `v2.200.0`, `db`, `db_postgres_user`, `pooler`, `realtime`, `rest` on `public,graphql_public`, `storage`, `pg_bouncer`).
- **Primary (`reemwkxwtchqsjjmtjuh`):** 37 migrations, 52 public tables, 58 functions (50 `SECURITY DEFINER`), 0 RLS gaps, 0 direct `anon`/`authenticated` grants, 0/27 flags ON, 2 Auth users, dev branch `main` (`ab279bd1-fc88-4332-97f4-763ae6b7a314`) stuck `MIGRATIONS_FAILED` since `2026-11-22T09:57:18Z`.
- **Staging (`gscuwaoyipuujkbvdefr`):** 83 migrations, 73 public tables, 77 functions (70 `SECURITY DEFINER`), 0 RLS gaps, 0 direct `anon`/`authenticated` grants, 0/27 flags ON, 0 Auth users.
- **Auth config drift:**
  - Primary: `site_url = http://localhost:3000`, `mailer_autoconfirm = true`, `password_hibp_enabled = false`, `password_min_length = 6`.
  - Staging: `site_url = http://localhost:3000`, `uri_allow_list = ""`, `mailer_autoconfirm = false`, `password_hibp_enabled = false`, `password_min_length = 6`, `smtp_host = null` (default `rate_limit_email_sent = 2/hr`).

---

## 1. Revoke `supabase_admin` Default ACLs (Both Projects)

Run as an authorized owner/superuser (`supabase_admin` member — the connector session is non-superuser `postgres`) on **both** `reemwkxwtchqsjjmtjuh` and `gscuwaoyipuujkbvdefr`:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
```

Verify zero remaining `anon`/`authenticated` default ACL entries:

```sql
SELECT r.rolname, d.defaclobjtype, d.defaclacl
FROM pg_default_acl d
JOIN pg_roles r ON r.oid = d.defaclrole
LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
WHERE n.nspname = 'public'
ORDER BY r.rolname, d.defaclobjtype;
```

---

## 2. Harden Supabase Auth Settings (Dashboard)

In **Authentication → Settings** (primary first, then staging):
1. Enable **Leaked Password Protection** (`password_hibp_enabled = true`) and raise minimum password length (recommend `>= 10`).
2. Set production **Site URL** (e.g. `https://<your-prod-origin>`) and explicit **Redirect URLs** (`uri_allow_list`).
3. Disable **`mailer_autoconfirm`** on primary once production SMTP is configured (staging is already `false`).
4. Configure custom SMTP so email verification/reset is not capped at `2/hr`.
5. Re-run the Supabase Security Advisor and confirm zero Auth warnings.

---

## 3. Reconcile Primary vs. Staging Migrations & Dev Branch `main`

See `docs/SCHEMA_RPC_CONTRACT_MATRIX_2026-12-19.md` for the exact 56-RPC matrix (25 both, 25 staging-only, 1 primary-only, 5 proposal-only).
- Do **not** replay staging wholesale into primary.
- Inspect the primary `main` dev branch failure (`ab279bd1-fc88-4332-97f4-763ae6b7a314`) before resetting or re-syncing.
- Resolve table drift (`personality_tests` vs. `personality_results`, missing `post_flag_state` / TSRG / moderation / block / weighted-vote tables on primary).

---

## 4. Primary-Derived Encrypted Backup & Isolated Restore Rehearsal

Use `scripts/backup-supabase.sh` (or Supabase PITR/encrypted dump) targeting a **separate isolated PostgreSQL 17 instance**:
- Include database schema + data, Auth users/config, and Storage object bytes.
- Verify migration ledger, RLS policies, grants, functions, and representative row counts match primary.
- Record timestamp, checksum, and restore duration before running any forward migration.

---

## 5. Staging Two-Account Signed-JWT Acceptance Tests

1. Create **two dedicated staging test users** in `gscuwaoyipuujkbvdefr` (do **not** use the 2 existing primary Auth accounts).
2. Run against the staging API runtime:
   - `scripts/supabase-staging-auth-smoke.mjs`
   - `scripts/acceptance-two-account.ts`
3. Verify: public/private isolation, bilateral blocks, Circle membership/revocation, comments, votes, Brain grant/revocation, Storage upload/signed read/owner delete/expiry cleanup, account switching, and idempotent retries.

---

## 6. Configure Deployment Secrets & Preview Deploy

Choose primary host (**Cloudflare Workers** recommended; **Netlify** preserved as rollback):

### Option A — Cloudflare Workers (`wrangler.jsonc`)
```bash
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY
npx wrangler secret put RATE_LIMIT_HASH_SECRET   # >= 32 random chars
npx wrangler secret put CANONICAL_ORIGIN         # https://<your-domain>
# Optional:
npx wrangler secret put TSRG_CURSOR_SECRET
npx wrangler secret put STORY_CLEANUP_SECRET
# Build & deploy preview (all SUPABASE_*_ENABLED vars stay "false" initially)
npm run build && node scripts/prepare-cloudflare-assets.mjs && npx wrangler deploy
```

### Option B — Netlify (`netlify/functions/api.mts`)
Set the same server-only environment variables (plus `REDIS_URL` for shared rate limiting) in Netlify Site Settings (never `VITE_`), keeping `TRUST_PROXY=false` and `MAINTENANCE_MODE=false`.

### Smoke-Check Both Hosts
Verify `/api/healthz` (`200`), `/api/ready` (`200`), `/sitemap.xml`, `/llms.txt`, `/data-quality`, CORS, CSP headers, Auth `401` with `Cache-Control: no-store`, and rate-limit `429`/`Retry-After`.

---

## 7. Enable GitHub Branch Protection on `main`

```bash
gh api -X PUT repos/isaacodiwuor980-hue/-brain-drain-redit/branches/main/protection --input - <<'EOF'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "Lint + Typecheck + Test + Audit + Build",
      "Browser E2E (Chromium + Firefox + WebKit)",
      "PostgreSQL 17 TSRG Snapshot Create/Read/Revocation Concurrency",
      "PostgreSQL 17 Binary Comment Vote Concurrency",
      "Encrypted PostgreSQL Backup + Isolated Restore Acceptance"
    ]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 1 },
  "restrictions": null
}
EOF
```

---

## 8. Credential Rotation & Public History Cleanup

Run `scripts/history-sweep-owner.sh` as recorded in `PROGRESS.md` to clear historical `upload/` refs and rotate any exposed credentials.

---

## 9. Release Interlock Flip (One Feature Wave at a Time)

Only after steps 1–8 pass for a specific feature wave:
1. Flip the matching database `server_feature_flags` row.
2. Flip the matching source-owned interlock (`TSRG_LIVE_RELEASE_APPROVED`, `SHARED_POST_FEED_READ_RELEASE_APPROVED`, `CONTENT_RELEASE_GATES.tsrgCandidateSnapshots`, `/tsrg/status`, and matching Worker `SUPABASE_*_ENABLED` var).
3. Mark **PR #140** ready for review (`gh pr ready 140`) and merge into `main`.
