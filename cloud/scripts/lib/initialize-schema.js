const path = require('node:path');
const { loadSchema } = require('./load-schema');

const SCHEMA_LOCK = Object.freeze([0x424f5353, 0x5343484d]);

async function configureSchemaTimeouts(client, options = {}, local = false) {
  const lockTimeoutMs = Number(options.lockTimeoutMs ?? 10000);
  const statementTimeoutMs = Number(options.statementTimeoutMs ?? 120000);
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 1 || lockTimeoutMs > 60000
    || !Number.isSafeInteger(statementTimeoutMs) || statementTimeoutMs < 1 || statementTimeoutMs > 600000
    || lockTimeoutMs > statementTimeoutMs) {
    throw new Error('Schema timeouts must be positive milliseconds: lock <= 60000, statement <= 600000, lock <= statement');
  }
  await client.query("SELECT set_config('lock_timeout', $1, $3), set_config('statement_timeout', $2, $3)",
    [`${lockTimeoutMs}ms`, `${statementTimeoutMs}ms`, local]);
}

async function initializeSchema(client, options = {}) {
  if (!client || typeof client.query !== 'function' || typeof client.totalCount === 'number') {
    throw new TypeError('Schema initialization requires one connected pg Client');
  }
  const [business, admin] = await Promise.all([
    loadSchema(options.schemaPath),
    loadSchema(options.adminSchemaPath ?? path.resolve(__dirname, '../../src/admin/schema.sql'))
  ]);
  await client.query('BEGIN');
  try {
    await configureSchemaTimeouts(client, options, true);
    await client.query('SELECT pg_advisory_xact_lock($1::integer,$2::integer)', SCHEMA_LOCK);
    await client.query(business);
    await client.query(admin);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(rollbackError => { error.rollbackError = rollbackError; });
    throw error;
  }
}

module.exports = { initializeSchema, configureSchemaTimeouts, SCHEMA_LOCK };
