module.exports = {
  root: true,
  parser: "vue-eslint-parser",
  parserOptions: {
    parser: "@typescript-eslint/parser",
    ecmaVersion: "latest",
    sourceType: "module"
  },
  plugins: ["@typescript-eslint", "vue"],
  extends: [
    "eslint:recommended",
    "plugin:@typescript-eslint/recommended",
    "plugin:vue/vue3-recommended"
  ],
  rules: {
    // 关闭纯模板换行/缩进/属性排序等格式化风格提醒，保留逻辑与语义检查
    "vue/html-indent": "off",
    "vue/max-attributes-per-line": "off",
    "vue/singleline-html-element-content-newline": "off",
    "vue/multiline-html-element-content-newline": "off",
    "vue/first-attribute-linebreak": "off",
    "vue/html-closing-bracket-newline": "off",
    "vue/attributes-order": "off",
    "vue/no-multi-spaces": "off",
    "vue/html-quotes": "off",
    // Vue 3 + TypeScript 可选 prop 默认值为 undefined，无需强制冗余 withDefaults
    "vue/require-default-prop": "off"
  },
  overrides: [
    {
      files: ["**/*.test.ts", "**/*.spec.ts"],
      rules: {
        // 单元测试中常内联多个轻量组件桩（如 t-button / t-dialog stub）
        "vue/one-component-per-file": "off",
        "vue/component-definition-name-casing": "off",
        "vue/require-prop-types": "off"
      }
    }
  ],
  env: {
    browser: true,
    es2022: true,
    node: true
  }
};
