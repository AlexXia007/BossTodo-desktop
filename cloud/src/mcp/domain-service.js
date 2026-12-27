const { DOMAIN_METHODS, TOOL_NAMES } = require('./constants');

const DOMAIN_SERVICE_METHODS = Object.freeze(
  TOOL_NAMES.map((toolName) => DOMAIN_METHODS[toolName])
);

/**
 * Build the adapter used by the gateway.
 *
 * Each domain method has the signature:
 *   async method(input, context) => data
 *
 * `context` is gateway-owned and contains the authenticated account scope,
 * requested space scope, request metadata and auditId. The implementation
 * must use its normal domain/repository boundary and must not be a database
 * adapter embedded in the MCP layer.
 */
function createMcpDomainServiceAdapter(domainService) {
  if (!domainService) return createUnavailableDomainService();

  const missing = DOMAIN_SERVICE_METHODS.filter((method) => typeof domainService[method] !== 'function');
  if (missing.length > 0) {
    const error = new Error(`MCP domain service is missing methods: ${missing.join(', ')}`);
    error.code = 'MCP_DOMAIN_SERVICE_INVALID';
    throw error;
  }

  return {
    async invoke(toolName, input, context) {
      const method = DOMAIN_METHODS[toolName];
      return domainService[method](input, context);
    }
  };
}

function createUnavailableDomainService() {
  return {
    async invoke() {
      const error = new Error('MCP domain service is not registered');
      error.code = 'MCP_DOMAIN_SERVICE_UNAVAILABLE';
      error.publicMessage = 'MCP domain service is not registered';
      error.expose = true;
      throw error;
    }
  };
}

module.exports = {
  DOMAIN_SERVICE_METHODS,
  createMcpDomainServiceAdapter,
  createUnavailableDomainService
};
