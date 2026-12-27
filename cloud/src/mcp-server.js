const {
  MCP_PROTOCOL_VERSION,
  DEFAULT_PATH,
  registerMcpGateway,
  createMcpServer,
  readRequestMeta
} = require('./mcp/gateway');
const {
  DOMAIN_SERVICE_METHODS,
  createMcpDomainServiceAdapter,
  createUnavailableDomainService
} = require('./mcp/domain-service');
const { TOOL_NAMES, DOMAIN_METHODS } = require('./mcp/constants');

module.exports = {
  MCP_PROTOCOL_VERSION,
  DEFAULT_PATH,
  TOOL_NAMES,
  DOMAIN_METHODS,
  DOMAIN_SERVICE_METHODS,
  registerMcpGateway,
  createMcpServer,
  readRequestMeta,
  createMcpDomainServiceAdapter,
  createUnavailableDomainService
};
