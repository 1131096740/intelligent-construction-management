const { exactIgnorePatterns } = require("./jest.task10-acceptance-paths.cjs");
const { documentIgnorePatterns } = require("./jest.task09-task11-document-acceptance-paths.cjs");

module.exports = {
  moduleFileExtensions: ["js", "json", "ts"],
  rootDir: "src",
  roots: ["<rootDir>", "<rootDir>/../prisma"],
  testEnvironment: "node",
  testTimeout: 30000,
  testRegex: ".*(?:\\.spec|\\.e2e-spec)\\.ts$",
  testPathIgnorePatterns: ["/node_modules/", ...exactIgnorePatterns, ...documentIgnorePatterns, "/database/task12-contract-lifecycle\\.native\\.spec\\.ts$"],
  transform: {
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
