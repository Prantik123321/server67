# Deployment

## 1. Supabase
1. Create a project. **Authentication > Providers > Email**: keep *Confirm email* enabled (recommended).
2. **Authentication > URL Configuration**: set *Site URL* and add to *Redirect URLs*: `https://<your-vercel-domain>/reset-password`.
3. Copy **Project URL** and the **publishable key** (Settings > API) and the **Postgres connection strings** (Settings > Database).
4. Apply the schema once:
   ```bash
   cd server && npm ci
   SUPABASE_DB_URL="postgresql://postgres:<pw>@db.<ref>.supabase.co:5432/postgres" npm run migrate
   ```

## 2. MongoDB Atlas (optional audit log)
Create a free cluster, a database user, allow Vercel's egress (Atlas network access `0.0.0.0/0` is the usual choice on Vercel), copy the connection string to `MONGODB_URI`.

## 3. Cloudinary
Copy cloud name, API key and API secret from the dashboard. Under Settings > Security make sure *Resource list* is not restricted (the server calls the Admin API) and that authenticated delivery is not blocked.

## 4. Vercel (server)
| Setting | Value |
|---|---|
| Git repository | NodeShare |
| **Root Directory** | **`server`** |
| Framework Preset | Other |
| Build Command / Output Directory | leave empty (no build step) |
| Install Command | default (`npm install`) |
| Node.js version | 22.x |

`server/vercel.json` rewrites every path to the single serverless function `api/index.js` (Express). Environment variables (Project Settings > Environment Variables, Production):

```
NODE_ENV=production
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
SUPABASE_DB_URL=postgresql://postgres.<ref>:<pw>@aws-0-<region>.pooler.supabase.com:6543/postgres   # transaction pooler
MONGODB_URI=mongodb+srv://...
CLOUDINARY_CLOUD_NAME=...  CLOUDINARY_API_KEY=...  CLOUDINARY_API_SECRET=...
CLIENT_ORIGIN=app://nodeshare
EMAIL_REDIRECT_URL=https://<your-vercel-domain>/reset-password
```
Deploy, then open `https://<your-vercel-domain>/health`. Expected: `{"status":"ok","checks":{"database":"ok","mediaStorage":"configured","auditLog":"mongodb"}}`. If variables are missing the server answers `503 configuration_error` listing the missing **names**.

## 5. Windows client (GitHub Actions)
1. GitHub > Settings > Secrets and variables > Actions > **Variables** > add `API_BASE_URL` = `https://<your-vercel-domain>` (public value, not a secret). Alternatively type it into the workflow input.
2. Actions > **Windows Build** > Run workflow.
3. Download the artifact `NodeShare-windows-x64-portable` → `NodeShare-1.0.0-portable-x64.exe`.

### How the client gets its server URL
The EXE contains `build-config.json` (written from `API_BASE_URL` during the build). It can be overridden **without rebuilding**, first match wins:
1. environment variable `NODESHARE_API_BASE_URL`
2. `nodeshare.config.json` next to the EXE: `{"apiBaseUrl": "https://other.example.com"}`
3. `%APPDATA%/NodeShare/config.json`
4. the embedded build-time value
Only `https://` URLs (or `http://localhost`) are accepted. Editing a `.env` file after building has **no** effect.

## 6. Local development
```bash
cd server && cp .env.example .env   # fill in; `node --env-file=.env src/index.js` or export the variables
npm start                            # http://localhost:3000
cd ../client && npm install && API_BASE_URL=http://localhost:3000 npm run build:config && npm start
```

## Troubleshooting
| Symptom | Cause / fix |
|---|---|
| `503 configuration_error` | missing env var(s) named in the response |
| `503 database_unavailable` | wrong `SUPABASE_DB_URL`, or using the direct (IPv6) host from Vercel — use the pooler string |
| Login: `403 email_not_confirmed` | user must click the verification email (use *Resend verification* in the app) |
| `502 auth_provider_unavailable` | wrong `SUPABASE_URL` / Supabase outage |
| Uploads fail with `invalid signature` | wrong Cloudinary key/secret/cloud name |
| `media_unavailable` | Cloudinary variables not set |
| CORS errors in a browser tool | `CLIENT_ORIGIN` must contain the exact origin (`app://nodeshare` for the desktop app) |
| App shows "Server not configured" | build without `API_BASE_URL`; add `nodeshare.config.json` next to the EXE |
| Windows SmartScreen warning | EXE is unsigned |
