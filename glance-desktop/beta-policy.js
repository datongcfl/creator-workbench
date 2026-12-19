// Fixed release policy: GitHub writes, dual-gate automation and external MCP
// servers stay disabled. Model analysis and the outbound read-only MCP are on.
module.exports = Object.freeze({
  readOnly: true,
  allowGitHubWrites: false,
  allowModels: true,
  allowDualGate: false,
  allowMcp: false,
  allowOutboundReadOnlyMcp: true,
  allowOutboundLocalMcpActions: true,
});
