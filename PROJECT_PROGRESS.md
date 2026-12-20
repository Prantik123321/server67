# PROJECT_PROGRESS

_Last updated at the end of the initial full build._ **Status: READY FOR CONFIGURATION AND FINAL PRODUCTION VERIFICATION**

## Stages
| Stage | State |
|---|---|
| 1 Repository inspection & architecture | done (empty scaffold; decisions in README) |
| 2 Backend (config, DB, migration, auth, 47 routes, services, authz, media, sync, tests) | done |
| 3 Frontend (Electron main/preload, branding, auth, friends, chats, groups, media, settings) | done |
| 4 Integration (real client modules vs real server) | done, mismatches fixed |
| 5 Test/debug | done for everything runnable in this sandbox |
| 6 Production readiness (Vercel config, Actions, env examples, migration, docs) | done |
| 7 Final audit | see below |

## Test results (this sandbox, Node 22, local PostgreSQL 16-class server)
| Suite | Tests | Passed | Failed | Skipped | Nature |
|---|---|---|---|---|---|
| server unit (`tests/unit`) | 16 | 16 | 0 | 0 | pure logic; includes Cloudinary signature vs published example |
| server integration/E2E (`api.test.mjs`) | 48 | 48 | 0 | 0 | **real PostgreSQL**, Supabase Auth **mocked**, Cloudinary **mocked** (fetch level) |
| server resilience | 4 | 4 | 0 | 0 | DB down, auth down, rate limit, misconfig |
| client⇄server compatibility | 4 | 4 | 0 | 0 | real client modules vs real server (same mocks) |
| client unit (`services`, `electron`) | 23 | 23 | 0 | 0 | stub HTTP server, fake safeStorage |
| client UI (jsdom) | 7 | 7 | 0 | 0 | real renderer code, stubbed API |
| **Total** | **102** | **102** | **0** | **0** | |

Mock-based: everything involving Supabase Auth and Cloudinary. **Real integration tests: none against real third-party services** (no credentials were available/requested). **Verified against deployed production services: none.**

Every one of the 47 routes is hit with a successful request in the suite (enforced by a coverage test), plus 401 (no token) for every protected route, 400 (invalid id) for every route with an id parameter, and targeted 403/404/409/413/415/422/429/502/503 cases.

## Verified by tests
Registration/login/refresh/logout/expiry/revocation, email-verification gate, password reset + hosted reset page, profiles & privacy, user search, friend requests (accept/reject/cancel/auto-accept/remove), blocking, DMs, idempotent sends, delivered/read receipts, unread counts, typing, presence privacy, reactions, replies, edits (+window), delete-for-me / unsend (+window), forwarding, search, pagination, groups (create/rename/add/remove/leave/roles/last-admin/succession/history isolation/system messages), media authorization/limits/verification/signed URLs/access control/failed uploads/provider outage, sync cursor semantics, CORS allow-list, rate limiting, DB-down handling, client session restore/refresh, optimistic send/retry/no-duplicates, XSS-safe rendering.

## NOT verified (needs your credentials or a Windows machine)
1. Real Supabase Auth (email delivery, confirmation, recovery redirect, rate-limit codes) and the `auth.users` FK branch of the migration.
2. Real Cloudinary: signed upload acceptance, Admin API response shape, **signed delivery URL format** (only the signing primitive is tested against Cloudinary's documented example).
3. MongoDB Atlas audit writes.
4. Vercel deployment (entry point smoke-tested locally in production mode only).
5. Electron runtime and packaging: protocol handler, safeStorage, notifications, microphone permission/recording, in-app PDF preview (`object-src blob:`), `electron-builder` output, the GitHub Actions workflow. **No Windows build has been run.**
6. Behaviour/latency under load; serverless rate-limit counters are per instance.

## Known limitations / issues
- Realtime = polling sync (≤ ~2.5 s foreground latency; 10 s when the window is in the background). Typing indicators have the same latency.
- "Delete for me" is not propagated to other devices of the same user (no multi-device state).
- Deleting a message does not delete the Cloudinary asset (access is revoked at the API; the asset remains until removed manually).
- Signed Cloudinary URLs are not time-limited.
- Group avatar/profile pictures use public (unsigned) delivery URLs.
- Windows EXE is unsigned (SmartScreen warning).
- No in-app "change password" while signed in (password is set through the reset email flow).
- Only email+password sign-in; no 2FA.

## Required environment variables
Server: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_DB_URL`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` (+ recommended `MONGODB_URI`, `CLIENT_ORIGIN`, `EMAIL_REDIRECT_URL`, `NODE_ENV=production`).
Client build: `API_BASE_URL` (public). Deliberately **not** used: Supabase service/secret key, JWT secret (tokens are verified by Supabase Auth), client-side Supabase keys.

## Next steps (in order)
1. Create Supabase project, run `npm run migrate`, configure redirect URL.
2. Create Cloudinary + Atlas, deploy `server/` to Vercel, check `/health`.
3. Set `API_BASE_URL`, run *Windows Build*, run the EXE and do the checklist in `docs/TESTING.md`.
4. Fix whatever the real-service checks reveal (most likely areas: Cloudinary delivery-URL signature, email redirect behaviour, PDF preview).

## Final audit
**A. Repository** – `server/` (Vercel root), `client/` (Electron), `.github/workflows/{windows-build,server-tests}.yml`, `docs/`. Root `src/`, `next.config.ts`, `drizzle.config.json` are the sandbox preview scaffold, unrelated to NodeShare.
**B. Backend** – 47 endpoints (inventory: `docs/API_REFERENCE.md`, `server/openapi.json`); 10 tables + RLS deny-all (`docs/DATABASE_SCHEMA.md`); auth via Supabase (mock-tested); media via Cloudinary (mock-tested); realtime via sync polling.
**C. Frontend** – screens: splash, sign in/register/reset, chats, friends, find people, chat (text, reply, reactions, forward, edit, delete, search, image/video/audio/voice/document, upload progress, retry), new group, group/contact info (roles, members, picture, mute, leave, block), settings (profile, privacy, notifications, account). Electron hardening per `docs/SECURITY.md` (statically tested). Build: **not run**.
**D. Testing** – see table above.
**E. Deployment** – `docs/DEPLOYMENT.md` (Root Directory `server`).
**G. Final status: READY FOR CONFIGURATION AND FINAL PRODUCTION VERIFICATION** (not "ready for production": nothing was verified against real Supabase, Cloudinary, Vercel or Windows).
