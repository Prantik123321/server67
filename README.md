# NodeShare

Desktop messenger: **Electron client** (Windows portable EXE) + **Express API** (Vercel) on **Supabase** (Auth + PostgreSQL), **Cloudinary** (media) and **MongoDB Atlas** (audit log).

```
NodeShare/
├── server/    Express API – deploy to Vercel with Root Directory = server   (own package.json, vercel.json, .env.example, README)
├── client/    Electron app – built by GitHub Actions into a portable EXE    (own package.json, .env.example, README)
├── .github/workflows/   windows-build.yml (manual EXE build) · server-tests.yml (CI)
├── docs/      API_REFERENCE.md · DATABASE_SCHEMA.md · DEPLOYMENT.md · TESTING.md · SECURITY.md
└── PROJECT_PROGRESS.md  status, test results, known gaps
```
(`src/`, `next.config.ts` etc. at the repo root belong to the hosting sandbox's preview scaffold and are **not** part of NodeShare; ignore or delete them in your GitHub repo.)

## Quick start
1. **Server** – push the repo, import in Vercel, Root Directory `server`, add the env vars from `server/.env.example`, deploy. Apply the DB migration once (`docs/DEPLOYMENT.md`).
2. **Client** – GitHub › Actions › *Windows Build* › Run workflow (give it your Vercel URL) › download the EXE.

Full, exact instructions: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Architecture decisions
- **Realtime on Vercel**: serverless functions cannot hold WebSockets, so NodeShare uses **cursor-based incremental sync** (`GET /v1/sync?since=`): one cheap request returns changed messages, conversation/receipt changes, typing and presence. The client polls every 2.5 s in the foreground, 10 s in the background, with exponential backoff, `Retry-After` handling and immediate resync on focus / network recovery. Latency is therefore up to ~2.5 s, not instant; this is a deliberate trade-off. Supabase Realtime was rejected because it would require exposing tables through RLS read policies.
- **Delivered / read receipts are real**: "delivered" is recorded when the recipient's client actually syncs; "read" when it marks the conversation read. Online status is derived from the sync heartbeat (45 s window) and respects privacy settings; hidden values are `null`, never faked.
- **Supabase PostgreSQL** is the single source of truth, accessed through a direct connection (`pg`); RLS denies all direct client access. **MongoDB** is used only for the TTL audit log.
- **Media**: server issues signed Cloudinary upload parameters; client uploads directly (progress, retry, cancel); server verifies the asset via Cloudinary Admin API; message media is `authenticated` and served only through signed URLs to conversation members.
- **No unnecessary dependencies**: server = `express`, `pg`, `mongodb`; client runtime = none (vanilla JS), dev = `electron`, `electron-builder` (+ `jsdom` for tests).

See [`PROJECT_PROGRESS.md`](PROJECT_PROGRESS.md) for the verified/unverified matrix and the final audit.
