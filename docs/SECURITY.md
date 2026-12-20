# Security

## Secrets
| Secret | Lives only in | Never in |
|---|---|---|
| `SUPABASE_DB_URL`, `CLOUDINARY_API_SECRET`, `MONGODB_URI` | Vercel environment variables | client, EXE, GitHub Actions, repository |
| Supabase publishable key | Vercel env (server only; the client does not need it) | – |
| Session tokens (user) | RAM + Electron `safeStorage` (Windows DPAPI) encrypted file | plaintext on disk |

`server/.env.example` and `client/.env.example` hold names only. `.env*` is git-ignored. The only value baked into the EXE is the public server URL (`build-config.json`).
The server does **not** use a Supabase service-role/secret key: identity is verified by calling Supabase Auth with the user's token, and data access uses the Postgres connection. A JWT signing secret is not needed (tokens are never verified locally).

## Server
- **Authentication**: every protected route verifies the bearer token with Supabase Auth (cached ≤ 20 s, bounded by token expiry). Passwords are handled exclusively by Supabase.
- **Authorization**: membership/ownership checks on every conversation, message, media and group operation; outsiders get `404`. Covered by tests (`tests/integration/api.test.mjs`).
- **Validation**: declarative schema per route (types, lengths, enums, UUIDs); unknown fields dropped; JSON body limit 100 kB; parameterised SQL everywhere; `LIKE` wildcards escaped.
- **Media**: Cloudinary API secret never leaves the server. Direct uploads use short-lived signed parameters; the server re-verifies size/format with the Cloudinary Admin API before the media can be sent and deletes oversized uploads. Message media is stored as `authenticated` assets and delivered through signed URLs only to members. MIME allow-list excludes SVG/HTML/executables.
- **Abuse protection**: configurable per-IP rate limits (general / auth / upload) with `Retry-After`. Counters are per serverless instance (best effort); for strict global limits add a shared store or Vercel Firewall rate limiting.
- **Enumeration resistance**: password-reset and resend-verification always answer `202`; duplicate sign-up with confirmation enabled is indistinguishable from a new sign-up; blocked/missing users both give `404`.
- **Headers/CORS**: strict origin allow-list (`CLIENT_ORIGIN`, default `app://nodeshare`), `nosniff`, `no-store`, HSTS, CSP `default-src 'none'`.
- **Errors**: stable error codes; internals and connection details never leaked (tested); misconfiguration reports variable *names* only.
- **Reset page** (`/reset-password`): nonce-based CSP, token read from the URL fragment and removed from history immediately.

## Electron client
`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`; custom `app://` protocol with path-traversal protection; CSP header (no inline script/style, `connect-src` limited to the API origin + Cloudinary); `will-navigate` and `window.open` blocked (only `https:` links open in the system browser); permissions limited to microphone (audio only) and notifications for the app origin; all IPC handlers verify the sender frame URL and validate payloads; preload exposes a frozen minimal API (no `ipcRenderer`, no Node). Renderer builds DOM with text nodes (message bodies cannot inject markup — tested with an HTML payload). Static tests assert these settings (`client/tests/electron.test.mjs`).
Known trade-off: `object-src blob:` is needed for the in-app PDF preview.

## Not covered / to review before launch
- Real Supabase/Cloudinary/MongoDB behaviour has not been verified in this repository (see `PROJECT_PROGRESS.md`).
- Cloudinary signed delivery URLs do not expire; revoking access is done by deleting the message (the server stops issuing the URL) — a leaked URL remains valid until the asset is deleted. Consider Cloudinary token-based authentication for expiring URLs.
- Windows EXE is unsigned: SmartScreen will warn until you sign it with a code-signing certificate.
- Dependency auditing (`npm audit`) should be part of your release routine.
