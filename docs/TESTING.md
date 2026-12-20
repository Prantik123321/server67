# Testing

Run everything:
```bash
cd server && npm test          # needs PostgreSQL (defaults: postgres:postgres@127.0.0.1:5432; override TEST_ADMIN_DB_URL / TEST_DB_URL / TEST_DB_NAME)
cd client && npm install && npm test
```
The server tests create a throw-away database (`nodeshare_test`), apply the real migration, and drop it again on the next run. If PostgreSQL is unreachable, DB-backed suites are reported as **skipped** with the reason (never silently passed).

## Categories — be careful what each one proves
| Category | Where | Real vs mocked |
|---|---|---|
| Unit | `server/tests/unit`, `client/tests/services.test.mjs` | pure logic; client API tests use a local stub HTTP server |
| Integration / API / authorization / DB | `server/tests/integration/api.test.mjs` | **real Express + real PostgreSQL + real SQL migration**; Supabase Auth = in-process fake GoTrue server (**mock**); Cloudinary Admin API = fake `fetch` (**mock**) but the real signing/URL code runs |
| Failure modes | `server/tests/integration/resilience.test.mjs` | DB down, auth provider down, rate limiting, misconfiguration |
| Client ⇄ server compatibility / E2E workflow | `server/tests/integration/client-compat.test.mjs` | **actual client service modules** against the real server; same mocks as above; includes friend → message → receipts, media pipeline, session restore/refresh |
| Endpoint coverage gate | `api.test.mjs` › *coverage* | fails if any route in the route table was not hit with a 2xx response; route-matrix test checks 401 without token and 400 for invalid ids on every protected route |
| Electron layer | `client/tests/electron.test.mjs` | config resolution, CSP, IPC validators, encrypted store (fake `safeStorage`), static hardening checks |
| UI | `client/tests/ui.test.mjs` | real renderer code in **jsdom** with a stubbed API |

## Not tested here (requires real services / a Windows desktop)
- Real Supabase Auth (email delivery, confirmation, recovery links), real Supabase RLS/`auth.users` FK branch of the migration.
- Real Cloudinary uploads and signed delivery URLs (the signature algorithm is unit-tested against Cloudinary's published example, but delivery-URL signing was never exercised against Cloudinary).
- MongoDB Atlas audit writes (no Mongo instance available; code path is best-effort and never blocks requests).
- Vercel deployment itself (the entry point was smoke-tested locally with `NODE_ENV=production`).
- Electron runtime: window creation, custom protocol, safeStorage, notifications, microphone recording, PDF preview, `electron-builder` portable output, and the GitHub Actions workflow.

## Checks to run after you add real credentials
1. `GET /health` on the deployment → all checks OK.
2. Register with a real email → verification mail → sign in on the desktop app.
3. Two accounts: friend request, message, image, video, voice note, PDF; verify previews play in-app.
4. Upload a 1 MB image and confirm the thumbnail loads (validates Cloudinary signed delivery URLs).
5. Set a password through the reset mail → `/reset-password` page.
6. Run the Windows workflow and start the EXE on a clean Windows machine.
