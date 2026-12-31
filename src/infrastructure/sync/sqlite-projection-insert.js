const { TABLES } = require('../../shared/sync-contract');

function projectionInsert(table, value, timestamp = new Date().toISOString()) {
  const columns = [...TABLES[table].columns];
  // Preserve wire records in sync shadows and receipts; normalize only the
  // business projection, for both incremental and paginated downloads.
  const parameters = columns.map(column => table === 'tasks'
    && ['status', 'status_before_done'].includes(column) && value[column] === 'paused' ? 'todo' : value[column]);
  // The relation timestamp is storage metadata, outside the three-field wire contract.
  if (table === 'task_participants') {
    columns.push('created_at');
    parameters.push(timestamp);
  }
  return { columns, parameters };
}

module.exports = projectionInsert;
