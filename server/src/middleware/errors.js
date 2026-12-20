'use strict';

const { AppError, E, isDbUnavailable } = require('../utils/errors');

function notFoundHandler(req, res, next) {
  next(new AppError(404, 'route_not_found', `No route for ${req.method} ${req.path}`));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let e = err;
  if (err?.type === 'entity.parse.failed') e = new AppError(400, 'invalid_json', 'Request body is not valid JSON');
  else if (err?.type === 'entity.too.large') e = new AppError(413, 'payload_too_large', 'Request body is too large');
  else if (isDbUnavailable(err)) {
    console.error(`[${req.id}] database unavailable:`, err.code || err.message);
    e = E.unavailable('database_unavailable', 'The database is temporarily unavailable, please retry shortly');
  } else if (!(err instanceof AppError)) {
    console.error(`[${req.id}] unhandled error:`, err?.stack || err);
    e = new AppError(500, 'internal_error', 'An unexpected error occurred');
  }
  if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter));
  if (res.headersSent) return;
  res.status(e.status).json({ error: { code: e.code, message: e.message, details: e.details, requestId: req.id } });
}

module.exports = { notFoundHandler, errorHandler };
