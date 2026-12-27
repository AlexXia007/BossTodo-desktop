const crypto = require('node:crypto');

function createAuditId() {
  return crypto.randomUUID();
}

function success(data, auditId = createAuditId(), message = 'OK') {
  return { code: 'OK', message, data: data === undefined ? null : data, auditId };
}

function failure(code, message, data = null, auditId = createAuditId()) {
  return { code, message, data, auditId };
}

function asMcpResult(envelope, isError = envelope.code !== 'OK') {
  return {
    content: [{ type: 'text', text: JSON.stringify(envelope) }],
    structuredContent: envelope,
    ...(isError ? { isError: true } : {})
  };
}

module.exports = { createAuditId, success, failure, asMcpResult };
