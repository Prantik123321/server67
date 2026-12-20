# Fixes applied

1. **server/src/controllers/index.js was truncated** (only a half `health` function) so the server crashed on start (`SyntaxError: Unexpected end of input`) and every test failed. Rebuilt all 47 route handlers from the route table, services and tests.
2. **`/health` with missing env vars** now uses the standard error envelope (`{error:{code:"configuration_error",...,missing:[...]}}`).
3. **`server/.env` contained real secrets** and was inside the project. Removed; added `server/.env.example`, `client/.env.example`, `.gitignore`. **Rotate those keys** (Supabase secret key, MongoDB URI/password, Cloudinary API secret).
4. **Missing `.github/workflows`** (README referenced them). Added `windows-build.yml` (builds the portable EXE) and `server-tests.yml`.
5. **Missing `client/assets/icons/icon.ico`, icon PNGs and sounds** (needed by electron-builder and the app). Generated with `npm run assets` and included; the workflow also regenerates them.

Test status in sandbox: server 72/72 (real PostgreSQL, mocked Supabase/Cloudinary), client 30/30.
Not verifiable here: real Supabase/Cloudinary/Vercel, and the Windows EXE build itself (runs in GitHub Actions).

## Round 2 (Supabase connection)
- Server now reads SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, SUPABASE_DB_URL, SUPABASE_JWKS_URL (ES256/RS256) and SUPABASE_JWT_SECRET (HS256). JWT check is a local pre-filter; Supabase Auth still decides revocation.
- DB: `sslmode=require` in the URL no longer breaks the Supabase pooler (self-signed chain); SSL is set explicitly. Quotes/whitespace in env values are stripped; `[YOUR-PASSWORD]` placeholder is detected.
- `/health` now returns a `hint` with the DB error code when the database is unreachable.
- Client needs no Supabase keys by design (it only talks to your Vercel API via API_BASE_URL).
