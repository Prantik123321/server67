'use strict';

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const E = {
  validation: (details) => new AppError(400, 'validation_error', 'Request validation failed', details),
  badRequest: (code, message) => new AppError(400, code, message),
  unauthorized: (message = 'Authentication required', code = 'unauthorized') => new AppError(401, code, message),
  forbidden: (code, message) => new AppError(403, code, message),
  notFound: (code, message) => new AppError(404, code, message),
  conflict: (code, message) => new AppError(409, code, message),
  tooLarge: (message) => new AppError(413, 'file_too_large', message),
  unsupported: (message) => new AppError(415, 'unsupported_media_type', message),
  rateLimited: (retryAfter) => {
    const e = new AppError(429, 'rate_limited', 'Too many requests, please slow down');
    e.retryAfter = retryAfter;
    return e;
  },
  unavailable: (code, message) => new AppError(503, code, message),
};

const DB_UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', '57P01', '57P02', '57P03', '53300', '53400',
]);

function isDbUnavailable(err) {
  if (!err) return false;
  if (DB_UNAVAILABLE_CODES.has(err.code)) return true;
  if (typeof err.code === 'string' && err.code.startsWith('08')) return true;
  return /timeout exceeded when trying to connect|Connection terminated|connect ECONNREFUSED/i.test(err.message || '');
}

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { AppError, E, isDbUnavailable, asyncHandler };
