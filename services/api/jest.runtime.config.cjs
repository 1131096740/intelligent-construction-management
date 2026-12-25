const base = require("./jest.config.cjs");

// Type checking runs in the independent quality gate. Runtime tests inherit
// the @swc/jest transform (jest.swc-transformer.cjs) from jest.config.cjs for
// fast multi-worker execution while preserving NestJS decorator metadata semantics.
module.exports = {
  ...base,
  testTimeout: 30000
};
