'use strict';

const express = require('express');
const { loadConfig } = require('./config');
const { buildContext } = require('./services');
const {
  requestContext,
  securityHeaders,
  cors,
} = require('./middleware/security');
const {
  notFoundHandler,
  errorHandler,
} = require('./middleware/errors');
const { mountRoutes } = require('./routes');
const { buildOpenApi } = require('./utils/openapi');
const { renderResetPage } = require('./utils/resetPage');

function createApp(overrides = {}) {
  const config = overrides.config || loadConfig();
  const app = express();

  app.disable('x-powered-by');

  app.use(requestContext(config));
  app.use(securityHeaders);
  app.use(cors(config));

  // Support both /health and /api/health,
  // and both prefixed and unprefixed API paths.
  app.use((req, res, next) => {
    if (req.url === '/api') {
      req.url = '/';
    } else if (req.url.startsWith('/api/')) {
      req.url = req.url.slice(4);
    }

    next();
  });

  if (config.errors.length) {
    console.error(
      `[config] Missing required environment variables: ${config.errors.join(', ')}`
    );

    // Keep health diagnostics accessible even when configuration is incomplete.
    app.get('/health', (req, res) => {
      res.status(503).json({
        error: {
          code: 'configuration_error',
          message: `Server configuration is incomplete. Missing: ${config.errors.join(', ')}`,
          missing: config.errors,
          requestId: req.id,
        },
      });
    });

    app.use((req, res) => {
      res.status(503).json({
        error: {
          code: 'configuration_error',
          message: `Server configuration is incomplete. Missing: ${config.errors.join(', ')}`,
          requestId: req.id,
        },
      });
    });

    return { app, config, ctx: null };
  }

  for (const warning of config.warnings) {
    console.warn(`[config] ${warning}`);
  }

  const ctx = buildContext(config, overrides);

  app.use(express.json({ limit: '100kb' }));

  app.get('/reset-password', (req, res) => {
    const nonce = require('crypto')
      .randomBytes(16)
      .toString('base64');

    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
    );

    res.type('html').send(renderResetPage(nonce));
  });

  app.get('/', (req, res) => {
    res.json({ name: 'NodeShare API', status: 'ok', health: '/health', docs: '/openapi.json' });
  });

  app.get('/openapi.json', (req, res) => {
    res.json(buildOpenApi());
  });

  mountRoutes(app, ctx);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return { app, config, ctx };
}

// Create the default Express application.
// Vercel can use this directly as its serverless handler.
const defaultInstance = createApp();

const app = defaultInstance.app;

// Preserve the factory API for existing tests and other imports.
app.createApp = createApp;
app.config = defaultInstance.config;
app.ctx = defaultInstance.ctx;

// IMPORTANT: Export the Express application itself,
// not an object containing the application.
module.exports = app;
