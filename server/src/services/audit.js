'use strict';

/**
 * Append-only security/audit log. MongoDB is used here (and only here) because the
 * data is schemaless, write-heavy, never joined, and expires via a TTL index —
 * it does not duplicate anything stored in PostgreSQL.
 * Audit logging is best-effort: failures are logged, never thrown into request handling.
 */
function createAudit(config, { quiet = false } = {}) {
  let collectionPromise = null;
  const getCollection = () => {
    if (!collectionPromise) {
      collectionPromise = (async () => {
        const { MongoClient } = require('mongodb');
        const client = new MongoClient(config.mongoUri, { serverSelectionTimeoutMS: 3000, maxPoolSize: 2 });
        await client.connect();
        const col = client.db().collection('audit_events');
        await col.createIndex({ at: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 });
        await col.createIndex({ userId: 1, at: -1 });
        return col;
      })().catch((err) => {
        collectionPromise = null;
        throw err;
      });
    }
    return collectionPromise;
  };
  return {
    enabled: Boolean(config.mongoUri),
    async log(event, data = {}) {
      const doc = { event, at: new Date(), ...data };
      if (!config.mongoUri) {
        if (!quiet && !config.isTest) console.log('[audit]', JSON.stringify(doc));
        return;
      }
      try {
        const col = await getCollection();
        await col.insertOne(doc);
      } catch (err) {
        console.error('[audit] write failed:', err.message);
      }
    },
  };
}

module.exports = { createAudit };
