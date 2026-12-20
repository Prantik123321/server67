'use strict';
// Usage: SUPABASE_DB_URL=postgresql://... node scripts/migrate.js
const { createDb } = require('../src/config/db');
const { migrate } = require('../src/config/migrate');

(async () => {
  const url = process.env.SUPABASE_DB_URL;
  if (!url) {
    console.error('SUPABASE_DB_URL is required');
    process.exit(1);
  }
  const db = createDb({ databaseUrl: url, dbPoolMax: 1 });
  try {
    const applied = await migrate(db, (m) => console.log(m));
    console.log(applied.length ? `Done: ${applied.length} migration(s) applied.` : 'Database is up to date.');
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
})();
