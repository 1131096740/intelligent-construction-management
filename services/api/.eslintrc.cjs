module.exports = {
  root: true,
  parser: "@typescript-eslint/parser",
  plugins: ["@typescript-eslint"],
  extends: ["eslint:recommended", "plugin:@typescript-eslint/recommended"],
  parserOptions: {
    ecmaVersion: "latest",
    sourceType: "module"
  },
  env: {
    es2022: true,
    jest: true,
    node: true
  },
  overrides: [{
    // These native acceptance fixtures load their CJS materials at the original runtime boundary.
    files: ["src/database/seal-retirement-329.native.test-support.ts", "src/database/task426-project-chain-callback.test-support.ts"],
    rules: { "@typescript-eslint/no-var-requires": "off" }
  }]
};
