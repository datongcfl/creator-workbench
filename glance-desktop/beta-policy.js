// Fixed release policy: GitHub writes and MCP stay disabled; model analysis is enabled in M1.
module.exports = Object.freeze({ readOnly: true, allowGitHubWrites: false, allowModels: true, allowDualGate: false, allowMcp: false });
