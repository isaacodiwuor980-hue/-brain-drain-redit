# Deployment Guide — Brain Drain

> **Historical examples, not a release runbook.** Do not execute these commands as-is: Cloudflare Workers + Static Assets is the selected deployment target (see `docs/CLOUDFLARE_RUNTIME.md` and `docs/OWNER_ACCEPTANCE_RUNBOOK_2026-12-22.md`) rather than the Node/VPS hosting examples below. `0001_initial_schema.sql` must not be applied blindly; see `docs/MIGRATION_PROVENANCE_AND_RECONCILIATION_2026-12-22.md`. No deployment, resource creation or live migration is authorized by this document.

## Pre-deploy Checklist

- [ ] `.env` populated with production values (see `.env.example`)
- [ ] `NODE_ENV=production` set
- [ ] `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` set (or confirmed local-only)
- [ ] Supabase Auth: Email enabled with confirmation; Google provider disabled (the app no longer offers it)
- [ ] `CORS_ORIGIN` set to the production domain
- [ ] Live schema/history reconciled; forward migration plan reviewed and individually approved (do not blindly apply `0001`)
- [ ] Supabase Auth Site URL, exact redirect allow-list and email templates verified
- [ ] DNS + SSL configured for the production domain

## Deploy to Render (recommended for quick launch)

1. **Create a Web Service** on Render, connected to the Git repo.
2. **Build command:** `npm ci && npm run build`
3. **Start command:** `node dist/server.cjs`
4. **Environment variables:** set all from `.env.example` (Render injects `PORT` automatically).
5. **Health check:** Render → Settings → Health Check → Path: `/api/healthz`
6. **Deploy.** Render runs `npm run build` then `node dist/server.cjs`.

## Deploy via Docker

```bash
# Build
docker build -t brain-drain:latest .

# Run (single instance)
docker run -d \
  --name brain-drain \
  -p 3000:3000 \
  --env-file .env \
  --restart unless-stopped \
  brain-drain:latest

# Scale (3 instances behind a load balancer)
docker compose up --build --scale app=3
```

## Deploy to a VPS

```bash
# 1. SSH into the server
ssh user@your-server

# 2. Clone + install (full deps required for vite/esbuild build)
git clone <repo-url> /app && cd /app
npm ci
npm run build

# 3. Start with the auto-restart wrapper
setsid bash scripts/keep-server-alive.sh </dev/null >/var/log/bd-wrapper.log 2>&1 &

# 4. Verify health
curl http://localhost:3000/api/healthz
curl http://localhost:3000/api/ready

# 5. Configure Nginx as reverse proxy (SSL termination)
#    → see Nginx config snippet below
```

### Nginx reverse proxy config

```nginx
server {
    listen 443 ssl http2;
    server_name mindspool.app;

    ssl_certificate /etc/letsencrypt/live/mindspool.app/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/mindspool.app/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}

server {
    listen 80;
    server_name mindspool.app;
    return 301 https://$server_name$request_uri;
}
```

## Zero-downtime deploy (rolling)

```bash
# 1. Build new version
npm run build

# 2. Verify the new server.cjs is valid
node --check dist/server.cjs

# 3. Restart — the keep-server-alive wrapper auto-restarts node within 1s
bash scripts/deploy.sh

# 4. Health check
curl -sf http://localhost:3000/api/healthz | jq -e '.status == "ok"'
```

## Rollback

```bash
# 1. Revert to the previous Git commit
git log --oneline -5
git checkout <previous-commit>

# 2. Rebuild + redeploy
npm run build
bash scripts/deploy.sh

# 3. Verify
curl http://localhost:3000/api/healthz
```

## Runtime dependencies

Production requires a shared Redis service for distributed rate limiting. Set the same `REDIS_URL` on every API instance; missing or unreachable Redis causes rate-limited API routes to fail closed with HTTP 503. The in-memory fallback is development-only. Verify `/api/healthz` for liveness and `/api/ready` for dependency readiness before sending traffic. The readiness endpoint checks Supabase Auth, Supabase Postgres and Redis; it is not a substitute for full integration or recovery tests.

## Database changes and recovery (Supabase)

Do not run the historical `0001_initial_schema.sql` or seed commands against an existing project. The live schema and migration ledger require reconciliation first; every migration needs a reviewed, environment-specific plan.

The repository backup helper requires `BACKUP_AGE_RECIPIENT` and `age`, creates an encrypted PostgreSQL custom-format dump, and does not prune old backups. CI verifies an encrypted dump/restore round-trip against a disposable PostgreSQL 16 instance. This is not a backup or restore of the connected Supabase project and does not cover Supabase Storage, Auth, Edge Functions, settings or secrets. See `BACKUP_AND_RESTORE_REVIEW.md` before any live backup or recovery operation.

## Post-deploy verification

```bash
# 1. Health
curl -sf https://your-domain.com/api/healthz | jq

# 2. Readiness (requires Supabase Auth, Supabase data access and shared Redis)
curl -sf https://your-domain.com/api/ready | jq

# 3. Core routes and liveness return 200
for path in / /library /missions /settings /privacy-policy /terms-of-service /api/healthz /api/feed; do
  curl -s -o /dev/null -w "$path: %{http_code}\n" https://your-domain.com$path
done

# 4. SSL grade
curl -sI https://your-domain.com/ | grep -i strict-transport
```
