'use strict';

const { routes, paramSpec } = require('../routes');

function schemaOf(spec) {
  const map = { string: 'string', email: 'string', uuid: 'string', iso: 'string', integer: 'integer', boolean: 'boolean', enum: 'string', array: 'array', object: 'object' };
  const s = { type: map[spec.type] };
  if (spec.type === 'email') s.format = 'email';
  if (spec.type === 'uuid') s.format = 'uuid';
  if (spec.type === 'iso') s.format = 'date-time';
  if (spec.type === 'enum') s.enum = spec.values;
  if (spec.max !== undefined) s[spec.type === 'array' ? 'maxItems' : spec.type === 'integer' ? 'maximum' : 'maxLength'] = spec.max;
  if (spec.min !== undefined) s[spec.type === 'array' ? 'minItems' : spec.type === 'integer' ? 'minimum' : 'minLength'] = spec.min;
  if (spec.nullable) s.nullable = true;
  if (spec.type === 'array') s.items = schemaOf(spec.items);
  if (spec.type === 'object') s.properties = Object.fromEntries(Object.entries(spec.props).map(([k, v]) => [k, schemaOf(v)]));
  if (spec.pattern) s.pattern = spec.pattern.source;
  return s;
}

const errorResponse = (description) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

function buildOpenApi() {
  const paths = {};
  for (const r of routes) {
    const p = r.path.replace(/:(\w+)/g, '{$1}');
    const parameters = [
      ...Object.entries(paramSpec(r)).map(([name, spec]) => ({ name, in: 'path', required: true, schema: schemaOf(spec) })),
      ...Object.entries(r.query || {}).map(([name, spec]) => ({ name, in: 'query', required: Boolean(spec.required), schema: schemaOf(spec) })),
    ];
    const responses = { [r.status || 200]: { description: 'Success', content: { 'application/json': { schema: { type: 'object' } } } } };
    if (r.body || r.query || parameters.length) responses['400'] = errorResponse('Validation error (validation_error)');
    if (r.auth !== false) responses['401'] = errorResponse('Missing, invalid or expired access token');
    responses['429'] = errorResponse('Rate limited (see Retry-After header)');
    responses['503'] = errorResponse('Database or provider unavailable');
    for (const e of r.errors || []) {
      const [code, ...rest] = e.split(' ');
      responses[code] = errorResponse(`${responses[code]?.description ? `${responses[code].description}; ` : ''}${rest.join(' ')}`);
    }
    paths[p] = paths[p] || {};
    paths[p][r.method] = {
      tags: [r.tag],
      summary: r.summary,
      security: r.auth === false ? [] : [{ bearerAuth: [] }],
      parameters,
      ...(r.body ? { requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: Object.entries(r.body).filter(([, v]) => v.required).map(([k]) => k), properties: Object.fromEntries(Object.entries(r.body).map(([k, v]) => [k, schemaOf(v)])) } } } } } : {}),
      responses,
    };
  }
  return {
    openapi: '3.0.3',
    info: { title: 'NodeShare API', version: '1.0.0', description: 'Generated from the route table in server/src/routes/index.js' },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'Supabase access token' } },
      schemas: {
        Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {}, requestId: { type: 'string' } } } } },
      },
    },
    paths,
  };
}

module.exports = { buildOpenApi };
