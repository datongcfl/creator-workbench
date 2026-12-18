// Fixed release policy: existing configuration and environment cannot enable these.
module.exports = Object.freeze({ readOnly: true, allowGitHubWrites: false, allowModels: false, allowMcp: false });
