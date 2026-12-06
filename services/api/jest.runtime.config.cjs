const base = require("./jest.config.cjs");

// Type checking runs in the independent quality gate. Runtime tests compile
// through @swc/jest for fast multi-worker execution while preserving NestJS
// decorator metadata semantics.
module.exports = {
  ...base,
  testTimeout: 30000,
  transform: {
    ...base.transform,
    "^.+\\.ts$": [
      require.resolve("./jest.swc-transformer.cjs"),
      {
        jsc: {
          parser: {
            syntax: "typescript",
            decorators: true
          },
          transform: {
            legacyDecorator: true,
            decoratorMetadata: true
          },
          target: "es2022"
        },
        module: {
          type: "commonjs"
        },
        sourceMaps: "inline"
      }
    ]
  }
};
