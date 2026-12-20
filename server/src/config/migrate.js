
'use strict';

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'supabase', 'migrations');

/** Applies pending *.sql migrations in filename order, each inside a transaction. */
async function migrate(db, log = () => {}) {
  await db.query(`create table if not exists schema_migrations (
    name text primary key,
    applied_at timestamptz not null default now())`);

  const done = new Set(
    (await db.query('select name from schema_migrations')).rows.map((r) => r.name)
  );

  const files = fs.readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied = [];

  for (const file of files) {
    if (done.has(file)) continue;

    const sql = fs.readFileSync(path.join(DIR, file), 'utf8');

    await db.tx(async (q) => {
      await q.query(sql);
      await q.query(
        'insert into schema_migrations (name) values ($1) on conflict (name) do nothing',
        [file]
      );
    });

    log(`applied ${file}`);
    applied.push(file);
  }

  return applied;
}

module.exports = { migrate };
