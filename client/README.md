# NodeShare Desktop Client

Electron + vanilla JS (no runtime dependencies). Independent of `server/`; it only needs the deployed server URL.

```bash
npm install
npm test                                   # 30 tests (no Electron needed)
API_BASE_URL=https://your-server.vercel.app npm run build:config
npm start                                  # run in development
npm run dist                               # portable x64 EXE in dist/ (run on Windows; CI does this)
```
- `main.js`/`preload.js`/`lib/` – hardened Electron main process (see `../docs/SECURITY.md`).
- `src/` – renderer: `services/` (API, sync, uploader, store, notifications), `components/` (DOM/icons/modals), `pages/` (auth, shell, chat, dialogs), `styles/`.
- `assets/` – generated brand assets (`npm run assets` regenerates logo, PNGs, ICO and the three notification sounds).
- Server URL: embedded at build time from `API_BASE_URL`; overridable at runtime (`nodeshare.config.json` next to the EXE) – see `../docs/DEPLOYMENT.md`.
