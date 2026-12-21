const { TABLES } = require('../../shared/sync-contract');

function projectionInsert(table, value, timestamp = new Date().toISOString()) {
  const columns = [...TABLES[table].columns];
  const parameters = columns.map(column => value[column]);
  // The relation timestamp is storage metadata, outside the three-field wire contract.
  if (table === 'task_participants') {
    columns.push('created_at');
    parameters.push(timestamp);
  }
  return { columns, parameters };
}

module.exports = projectionInsert;
