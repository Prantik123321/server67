# NodeShare Server

Express API for NodeShare. Independent of `client/`; deploy from this directory.

- Vercel: **Root Directory `server`**, no build command. `vercel.json` rewrites all paths to `api/index.js`.
- Local: `npm install && npm start` (env vars: see `.env.example`).
- Database: `npm run migrate` (needs `SUPABASE_DB_URL`).
- Tests: `npm test` (needs a local PostgreSQL; see `../docs/TESTING.md`).
- API docs: `npm run docs` regenerates `../docs/API_REFERENCE.md` and `openapi.json` from `src/routes/index.js` (the single endpoint inventory). The live spec is served at `GET /openapi.json`.

Layout: `api/` Vercel entry · `src/config` (env validation, pg pool, migrator) · `src/routes` (endpoint table + mounting) · `src/controllers` · `src/services` (business rules + SQL) · `src/models` (DTO mapping) · `src/middleware` · `src/utils` · `migrations/` · `tests/`.

Required environment variables: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_DB_URL`; in production also `CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET`. Recommended: `MONGODB_URI`, `CLIENT_ORIGIN`, `EMAIL_REDIRECT_URL`. Missing variables produce `503 configuration_error` naming them.
