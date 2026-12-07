# Netlify deployment guide — frontend + separately hosted API

Status: **Netlify build configuration prepared; no Netlify site has been connected or deployed.** This repository's production application is an Express server that mounts the API and serves the Vite SPA. Netlify's static hosting can publish the SPA, but this configuration does not turn the Express API into Netlify Functions.

## Required deployment architecture

- **Netlify:** hosts the browser application from `dist-netlify/`.
- **Node API service:** runs this repository's Express server, including `/api/*`, Supabase Auth token verification, Supabase data access and rate limiting.
- **Supabase:** remains the application-data database and Storage provider.
- **Supabase Auth:** sole application authentication provider.
- **Redis:** remains required by production API rate limiting.

Do not point the browser at Netlify's origin for API calls. A cloud-enabled Netlify build fails unless `VITE_API_BASE_URL` is set to the HTTPS origin of the separately deployed Express API. The build script refuses a missing, non-HTTPS, or path-qualified API URL. `VITE_LOCAL_ONLY=true` is permitted only for an explicitly offline/demo site; it is not a production cloud deployment.

## CI artifact safety

The GitHub Actions `netlify-site` artifact is a publish-boundary smoke test only. CI builds it with non-routable `.invalid` API and Supabase URLs and a placeholder publishable key. **Do not deploy that artifact.** A real Netlify site build must use the actual production `VITE_API_BASE_URL`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` values in Netlify's build environment. Never commit those settings to the repository; the publishable key is public configuration, but service-role/database/Redis secrets remain server-only.

## Netlify configuration already committed to this branch

- `netlify.toml` sets the build command to `npm run build:netlify` and the publish directory to `dist-netlify`.
- `scripts/prepare-netlify-site.mjs` copies the browser output from `dist/` to `dist-netlify/`, excluding `server.cjs`, other CommonJS bundles and source maps. It adds the static security headers and a JSON response for accidental API requests.
- SPA route fallback rewrites non-API paths to `/index.html`; `/api/*` does not fall through to the app shell.
- The script requires `VITE_API_BASE_URL` for cloud-enabled builds and validates it before publication. Automated tests cover the publish artifact boundary and missing API configuration.

The normal Vite `dist/` directory must **not** be selected as the Netlify publish directory; it contains the Node server bundle. Publish only `dist-netlify/`.

## Netlify site configuration

Connect the GitHub repository to a Netlify site and use the repository's default branch as the production branch. Netlify should read the committed `netlify.toml`; expected values are:

- Build command: `npm run build:netlify`
- Publish directory: `dist-netlify`
- Node version: `22`
- Base directory: repository root

Add these non-secret build variables in the Netlify site's production build environment:

| Variable | Required value |
| --- | --- |
| `VITE_API_BASE_URL` | Public HTTPS origin of the Express API, e.g. `https://api.example.com` (replace with the real host) |
| `VITE_SUPABASE_URL` | Supabase production project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Active Supabase publishable key (never the service-role key) |
| `VITE_LOCAL_ONLY` | `false` |
| `BASE_PATH` | `/` |

The Supabase URL and publishable key are public client configuration. Keep `SUPABASE_SERVICE_ROLE_KEY`, database credentials and Redis credentials on the API host only. Do not paste keys into GitHub source files or commit history. The current phone/Gmail contact-matching controls are paused; `VITE_GOOGLE_OAUTH_CLIENT_ID` is not required for this release.

Netlify reads variables from its build environment; do not assume the repository's local `.env` file is loaded in the Netlify build. `VITE_API_BASE_URL` is public and compiled into the client bundle. Never put Supabase service-role credentials, Redis credentials, cleanup secrets or database URLs in any `VITE_*` variable.

Set distinct values for deploy previews only after there is a verified preview API and the API's CORS allowlist includes the exact preview origin(s). Do not use a wildcard origin as a shortcut.

## Express API host configuration

Deploy the same release commit as a Node service, not as a static directory:

- Build command: `npm ci --ignore-scripts --no-audit --no-fund && npm run build`
- Start command: `npm start`
- Health endpoint: `/api/healthz`
- Dependency readiness endpoint: `/api/ready`

Set the required backend-only environment variables using the actual provider's secret store:

- `NODE_ENV=production`
- `PORT` (provider-injected)
- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY` (used by the API to verify Supabase Auth sessions)
- `SUPABASE_SERVICE_ROLE_KEY`
- `REDIS_URL` (shared Redis endpoint)
- `TRUST_PROXY=1` when the host is behind one trusted reverse-proxy hop
- `CORS_ORIGIN` containing the exact Netlify production site origin and any approved custom domain

Keep all cloud feature flags at their reviewed default-off state. Identity provisioning, shared posts/comments/votes/Stories/messaging/Circles/habits and live TSRG must not be enabled by the act of deployment.

## Release verification

Before declaring the public site ready:

1. Verify the deployed API commit matches the Netlify frontend commit and that `GET /api/healthz` succeeds.
2. Verify `GET /api/ready` reports the Supabase Auth, Supabase data and Redis checks healthy. A health endpoint alone is not proof of identity ownership or recovery.
3. Check the Netlify site has the expected HTTPS origin and the backend CORS allowlist contains that exact origin.
4. Test a browser deep link, sign-in, an intentionally unmapped test identity, account switch, feed/API read, and disabled-feature responses. Use synthetic identities only.
5. Verify API errors remain JSON (not the SPA HTML), that the public site does not contain `server.cjs`, source maps or secrets, and that private data is not exposed.
6. Verify rollback to the previous Netlify deploy and previous API release can be performed independently. Database migrations and feature-flag changes are not part of a static-site deploy.

## Known items that still prevent a production-ready declaration

The connected Netlify site, its production branch, custom domain, API origin and deployment history are not visible through the available connection. The repository does not contain a verified existing production API host URL. Production Supabase schema/grants/recovery remain unverified, staging contains no real Supabase Auth test users or verified two-account tests, and the latest release-head CI must pass before merge. Do not replace these unknowns with guessed domains, secrets, site IDs or deployment success claims.
