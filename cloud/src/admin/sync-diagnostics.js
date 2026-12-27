const { fail, pagination } = require('./store');

const REASONS = {
  FIELD_CONFLICT: '多台设备修改了同一项内容',
  RECORD_CONFLICT: '新增、删除或恢复与其他设备的修改冲突',
  MISSING_REFERENCES: '关联的联系人或事项已变化，需要重新核对',
  DEPENDENCY_CYCLE: '前置关系形成循环',
  STRUCTURE_CONFLICT: '任务层级或关联关系发生冲突',
  ORDERING_CONFLICT: '任务顺序或任务链安排发生冲突',
  TASK_STATE_CONFLICT: '任务完成或验收状态发生冲突',
  UNKNOWN_CONFLICT: '冲突原因未记录，请结合用户端差异检查'
};

async function listConflicts(pool, query = {}) {
  const page = pagination(query);
  if (query.status && !['resolved', 'unresolved'].includes(query.status)) {
    throw fail('INVALID_QUERY', '请选择有效的冲突状态');
  }
  if (query.sort && query.sort !== 'createdAt') throw fail('INVALID_QUERY', '不支持此排序字段');
  const direction = query.order === 'asc' ? 'ASC' : 'DESC';
  const conditions = [], values = [];
  if (query.accountId) {
    if (typeof query.accountId !== 'string' || query.accountId.length > 256) throw fail('INVALID_QUERY', '用户账号无效');
    values.push(query.accountId);
    conditions.push(`account_id=$${values.length}`);
  }
  if (query.status) conditions.push(`resolved_at IS ${query.status === 'unresolved' ? '' : 'NOT '}NULL`);
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeDetails = "CASE WHEN jsonb_typeof(details)='array' THEN details ELSE '[]'::jsonb END";
  // Classify inside PostgreSQL so task text and before/after snapshots never reach this metadata endpoint.
  const rows = await pool.query(`SELECT account_id,space_id,operation_id,created_at,resolved_at,device_id,
    jsonb_array_length(${safeDetails}) AS conflict_count,
    ARRAY(SELECT DISTINCT CASE
      WHEN issue->>'code' IN ('MISSING_REFERENCES','DEPENDENCY_CYCLE','ORDERING_CONFLICT','TASK_STATE_CONFLICT') THEN issue->>'code'
      WHEN issue->'fields' ? '__structure__' THEN 'STRUCTURE_CONFLICT'
      WHEN issue->'fields' ? '__record__' THEN 'RECORD_CONFLICT'
      ELSE 'FIELD_CONFLICT' END FROM jsonb_array_elements(${safeDetails}) AS issue) AS reason_codes
    FROM sync_conflicts ${where} ORDER BY created_at ${direction},account_id,space_id,operation_id
    LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, page.pageSize, page.offset]);
  const count = await pool.query(`SELECT count(*)::int total FROM sync_conflicts ${where}`, values);
  return { items: rows.rows.map(row => {
    const reasonCodes = row.reason_codes.length ? row.reason_codes : ['UNKNOWN_CONFLICT'];
    const { reason_codes, ...metadata } = row;
    return { ...metadata, reasonCodes, reason: reasonCodes.map(code => REASONS[code] || REASONS.UNKNOWN_CONFLICT).join('；') };
  }), total: count.rows[0].total, page: page.page, pageSize: page.pageSize };
}

module.exports = { listConflicts };
