
'use strict';

// Local development entry point.
const app = require('./app');
const config = app.config;

if (config.errors.length) {
  console.error(
    `Refusing to start. Missing environment variables: ${config.errors.join(', ')}`
  );

  process.exit(1);
}

const server = app.listen(config.port, () => {
  console.log(
    `NodeShare API listening on :${config.port} (${config.nodeEnv})`
  );
});

// Graceful shutdown.
function shutdown(signal) {
  console.log(`${signal} received. Shutting down NodeShare API...`);

  server.close(() => {
    if (app.ctx?.db?.pool?.end) {
      app.ctx.db.pool.end()
        .catch((error) => console.error('Database shutdown error:', error))
        .finally(() => process.exit(0));
    } else {
      process.exit(0);
    }
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
