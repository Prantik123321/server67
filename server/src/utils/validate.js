'use strict';

const { E } = require('./errors');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Tiny declarative validator. Field spec:
 *  { type: 'string'|'email'|'uuid'|'integer'|'boolean'|'enum'|'array'|'object'|'iso',
 *    required, nullable, min, max, values, items, props, pattern, trim }
 * Unknown keys are dropped. Returns the cleaned object or throws a 400.
 */
function checkField(spec, value, path, errors) {
  if (value === undefined) {
    if (spec.required) errors.push({ field: path, message: 'is required' });
    return undefined;
  }
  if (value === null) {
    if (spec.nullable) return null;
    errors.push({ field: path, message: 'must not be null' });
    return undefined;
  }
  switch (spec.type) {
    case 'string':
    case 'email': {
      if (typeof value !== 'string') return errors.push({ field: path, message: 'must be a string' }), undefined;
      const v = spec.trim === false ? value : value.trim();
      if (spec.type === 'email' && (!EMAIL_RE.test(v) || v.length > 254)) {
        return errors.push({ field: path, message: 'must be a valid email address' }), undefined;
      }
      const min = spec.min ?? (spec.required ? 1 : 0);
      if (v.length < min) return errors.push({ field: path, message: `must be at least ${min} characters` }), undefined;
      if (spec.max && v.length > spec.max) return errors.push({ field: path, message: `must be at most ${spec.max} characters` }), undefined;
      if (spec.pattern && !spec.pattern.test(v)) return errors.push({ field: path, message: spec.patternMessage || 'has an invalid format' }), undefined;
      return spec.type === 'email' ? v.toLowerCase() : v;
    }
    case 'uuid':
      if (typeof value !== 'string' || !UUID_RE.test(value)) return errors.push({ field: path, message: 'must be a valid UUID' }), undefined;
      return value.toLowerCase();
    case 'integer': {
      const n = typeof value === 'string' && /^-?\d+$/.test(value) ? parseInt(value, 10) : value;
      if (!Number.isInteger(n)) return errors.push({ field: path, message: 'must be an integer' }), undefined;
      if (spec.min !== undefined && n < spec.min) return errors.push({ field: path, message: `must be >= ${spec.min}` }), undefined;
      if (spec.max !== undefined && n > spec.max) return errors.push({ field: path, message: `must be <= ${spec.max}` }), undefined;
      return n;
    }
    case 'boolean': {
      if (value === 'true') return true;
      if (value === 'false') return false;
      if (typeof value !== 'boolean') return errors.push({ field: path, message: 'must be a boolean' }), undefined;
      return value;
    }
    case 'enum':
      if (!spec.values.includes(value)) return errors.push({ field: path, message: `must be one of: ${spec.values.join(', ')}` }), undefined;
      return value;
    case 'iso': {
      const d = typeof value === 'string' ? new Date(value) : null;
      if (!d || Number.isNaN(d.getTime())) return errors.push({ field: path, message: 'must be an ISO-8601 date' }), undefined;
      return d.toISOString();
    }
    case 'array': {
      if (!Array.isArray(value)) return errors.push({ field: path, message: 'must be an array' }), undefined;
      if (spec.min && value.length < spec.min) return errors.push({ field: path, message: `needs at least ${spec.min} items` }), undefined;
      if (spec.max && value.length > spec.max) return errors.push({ field: path, message: `allows at most ${spec.max} items` }), undefined;
      const out = value.map((v, i) => checkField(spec.items, v, `${path}[${i}]`, errors));
      return [...new Set(out)];
    }
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) return errors.push({ field: path, message: 'must be an object' }), undefined;
      return checkObject(spec.props, value, path, errors);
    }
    default:
      throw new Error(`Unknown validator type ${spec.type}`);
  }
}

function checkObject(props, input, base, errors) {
  const out = {};
  for (const [key, spec] of Object.entries(props)) {
    const v = checkField(spec, input[key], base ? `${base}.${key}` : key, errors);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

function validate(props, input) {
  if (!props) return {};
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const errors = [];
  const out = checkObject(props, src, '', errors);
  if (errors.length) throw E.validation(errors);
  return out;
}

module.exports = { validate, UUID_RE };
