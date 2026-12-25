# MindSpool deployment guide

> **Selected deployment target: Cloudflare Workers + Workers Static Assets.** Netlify, Render, Vercel and VPS instructions in older repository notes are historical alternatives, not active deployment targets. Do not deploy to them or use their instructions for this release.

Follow the current repository runbook: [docs/CLOUDFLARE_RUNTIME.md](docs/CLOUDFLARE_RUNTIME.md).

## Architecture

- Cloudflare Worker serves the React/Vite static build and the existing Express API through the Workers Node HTTP compatibility layer.
- Supabase is the sole application backend: Auth, Postgres/PostgREST and Storage.
- Cloudflare Durable Objects provide only shared rate-limit counters; they are not the application database.
- Worker secrets are server-side only. The service-role key must never be placed in browser variables or committed to Git.
- The Worker and every collaborative feature remain fail-closed until their separate release gates pass.

## Local validation

Use Node.js 22.

```sh
npm ci
npm run cloudflare:check
```

For the local Worker runtime smoke test, configure an untracked `.dev.vars` file and the required public Vite build variables, then run:

```sh
npm run cloudflare:dev
```

The commands above do not publish a Worker.

## Production deployment

Production publishing requires the owner to authenticate Wrangler to the correct Cloudflare account, configure the required secrets and exact CORS origin, confirm the domain, and complete all database/security/recovery acceptance gates. See the runbook for the full sequence.

```sh
npx wrangler@4.175.0 login
npm run cloudflare:check
# Only after all release gates pass and production publish is approved:
npm run cloudflare:deploy
```

No Cloudflare account login, secret configuration, custom-domain change, DNS change, traffic cutover or production deployment is claimed by this document. CI runs a Wrangler dry-run and local runtime smoke tests only.
