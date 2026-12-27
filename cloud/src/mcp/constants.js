const TOOL_NAMES = Object.freeze([
  'get_context',
  'search_tasks',
  'search_contacts',
  'preview_task_plan',
  'commit_task_plan',
  'update_task',
  'complete_task',
  'review_task',
  'abandon_task',
  'delete_task',
  'reorder_task_chain',
  'create_reminder',
  'resolve_reminder',
  'get_memory',
  'save_memory',
  'save_automatic_memory',
  'get_sync_status',
  'get_audit_records'
]);

const WRITE_TOOLS = new Set([
  'commit_task_plan',
  'update_task',
  'complete_task',
  'review_task',
  'abandon_task',
  'delete_task',
  'reorder_task_chain',
  'create_reminder',
  'resolve_reminder',
  'save_memory',
  'save_automatic_memory'
]);

const CONFIRMATION_REQUIRED_TOOLS = new Set([...WRITE_TOOLS].filter(name => name !== 'save_automatic_memory'));

const DOMAIN_METHODS = Object.freeze({
  get_context: 'getContext',
  search_tasks: 'searchTasks',
  search_contacts: 'searchContacts',
  preview_task_plan: 'previewTaskPlan',
  commit_task_plan: 'commitTaskPlan',
  update_task: 'updateTask',
  complete_task: 'completeTask',
  review_task: 'reviewTask',
  abandon_task: 'abandonTask',
  delete_task: 'deleteTask',
  reorder_task_chain: 'reorderTaskChain',
  create_reminder: 'createReminder',
  resolve_reminder: 'resolveReminder',
  get_memory: 'getMemory',
  save_memory: 'saveMemory',
  save_automatic_memory: 'saveAutomaticMemory',
  get_sync_status: 'getSyncStatus',
  get_audit_records: 'getAuditRecords'
});

module.exports = {
  TOOL_NAMES,
  WRITE_TOOLS,
  CONFIRMATION_REQUIRED_TOOLS,
  DOMAIN_METHODS
};
