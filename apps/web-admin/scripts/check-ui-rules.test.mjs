import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildUiBaselineDocument,
  evaluateUiBaseline,
  findExternalFontUrlViolations,
  findUiRuleViolations,
  scanFileRatchetMetrics
} from "./check-ui-rules.mjs";

const WEB_ADMIN_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

test("规则 A：零容忍拦截缺失或无效 attach 的 <t-dialog> 与 <t-drawer>，放行合法多行标签与注释", () => {
  const filePath = path.join(WEB_ADMIN_ROOT, "src/pages/sample/DialogAttachCase.vue");
  const badSource = [
    "<template>",
    "  <!-- <t-dialog :visible=\"ignored\" /> -->",
    "  <t-dialog",
    '    :visible="open"',
    '    :header="count > 0 ? \'有效\' : \'空\'"',
    "  >",
    "    <div>内容</div>",
    "  </t-dialog>",
    '  <t-dialog :visible="emptyAttach" attach="" />',
    '  <t-dialog :visible="falseAttach" :attach="false" />',
    '  <t-drawer :visible="drawerOpen" />',
    "</template>"
  ].join("\n");

  const badViolations = findUiRuleViolations(filePath, badSource, WEB_ADMIN_ROOT);
  const attachViolations = badViolations.filter((v) => v.message.includes('attach="body"'));
  assert.equal(attachViolations.length, 4);
  assert.match(attachViolations[0].message, /第 3 行 <t-dialog>/);
  assert.match(attachViolations[1].message, /第 9 行 <t-dialog>/);
  assert.match(attachViolations[2].message, /第 10 行 <t-dialog>/);
  assert.match(attachViolations[3].message, /第 11 行 <t-drawer>/);

  const okSource = [
    "<template>",
    '  <t-dialog :visible="a" attach="body" />',
    "  <t-dialog",
    '    :visible="b"',
    `    :attach="'body'"`,
    "  />",
    '  <t-dialog :visible="c" v-bind:attach="portalRoot" />',
    '  <t-drawer :visible="d" attach="body" />',
    "</template>"
  ].join("\n");
  assert.deepEqual(findUiRuleViolations(filePath, okSource, WEB_ADMIN_ROOT), []);
});

test("规则 B：零容忍拦截 CSS 与 Vue 样式中的死选择器 .t-dialog--full-screen", () => {
  const cssPath = path.join(WEB_ADMIN_ROOT, "src/app/sample-layout.css");
  const cssBad = [
    ".t-dialog:not(.t-dialog--full-screen) { padding: var(--jg-space-md); }",
    ".t-dialog__ctx .t-dialog.t-dialog--full-screen { margin: 0; }"
  ].join("\n");
  const cssViolations = findUiRuleViolations(cssPath, cssBad, WEB_ADMIN_ROOT);
  assert.equal(cssViolations.length, 1);
  assert.match(cssViolations[0].message, /\.t-dialog--full-screen/);
  assert.match(cssViolations[0].message, /2 处/);
  assert.match(cssViolations[0].message, /\.t-dialog__fullscreen/);

  const cssOk = [
    "/* .t-dialog--full-screen 历史注释不算违规 */",
    ".t-dialog:not(.t-dialog__fullscreen) { padding: var(--jg-space-md); }",
    ".t-dialog__position_fullscreen { padding: 0; }"
  ].join("\n");
  assert.deepEqual(findUiRuleViolations(cssPath, cssOk, WEB_ADMIN_ROOT), []);
});

test("规则 C：零容忍拦截 :z-index > 2600 越级，精准白名单豁免 JgIdleLockDialog", () => {
  const modalPath = path.join(WEB_ADMIN_ROOT, "src/components/JgModalDialog.vue");
  const modalBad = '<template><t-dialog :visible="open" attach="body" :z-index="2800" /></template>';
  const modalViolations = findUiRuleViolations(modalPath, modalBad, WEB_ADMIN_ROOT);
  assert.equal(modalViolations.length, 1);
  assert.match(modalViolations[0].message, /:z-index/);
  assert.match(modalViolations[0].message, /2800/);

  const modalOk = '<template><t-dialog :visible="open" attach="body" :z-index="2560" /></template>';
  assert.deepEqual(findUiRuleViolations(modalPath, modalOk, WEB_ADMIN_ROOT), []);

  const lockDialogPath = path.join(WEB_ADMIN_ROOT, "src/components/JgIdleLockDialog.vue");
  const lockDialogOk = '<template><t-dialog :visible="open" attach="body" :z-index="2700" /></template>';
  assert.deepEqual(findUiRuleViolations(lockDialogPath, lockDialogOk, WEB_ADMIN_ROOT), []);
});

test("排版零容忍 1（externalFontUrl）：拦截 index.html / CSS / Vue 中的外链字体 URL，放行本地自托管 woff2", () => {
  const indexPath = path.join(WEB_ADMIN_ROOT, "index.html");
  const htmlBad = [
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600" />',
    '<link rel="preload" as="font" href="https://cdn.example.com/custom.woff2" />'
  ].join("\n");
  assert.ok(findExternalFontUrlViolations(indexPath, htmlBad, WEB_ADMIN_ROOT).length >= 2);

  const htmlOk = [
    "<!-- https://fonts.googleapis.com/css2 历史注释不触发 -->",
    '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />'
  ].join("\n");
  assert.deepEqual(findExternalFontUrlViolations(indexPath, htmlOk, WEB_ADMIN_ROOT), []);

  const fontsCssPath = path.join(WEB_ADMIN_ROOT, "src/app/fonts.css");
  const cssBadImport = '@import url("https://fonts.googleapis.com/css2?family=Inter");';
  assert.ok(findUiRuleViolations(fontsCssPath, cssBadImport, WEB_ADMIN_ROOT).length >= 1);

  const cssBadFace =
    '@font-face { font-family: "Bad"; src: url("https://cdn.example.com/inter.woff2") format("woff2"); }';
  assert.ok(findUiRuleViolations(fontsCssPath, cssBadFace, WEB_ADMIN_ROOT).length >= 1);

  const cssOkFace =
    '@font-face { font-family: "JG Inter"; src: url("../assets/fonts/inter-latin-digits-var.woff2") format("woff2"); }';
  assert.deepEqual(findUiRuleViolations(fontsCssPath, cssOkFace, WEB_ADMIN_ROOT), []);

  const vueBad = '<template><div /></template><style scoped>@import "https://cdn.example.com/fonts.css";</style>';
  const vuePath = path.join(WEB_ADMIN_ROOT, "src/pages/sample/ExtFontCase.vue");
  assert.ok(findUiRuleViolations(vuePath, vueBad, WEB_ADMIN_ROOT).length >= 1);
});

test("排版零容忍 2（hardcodedFontFamily）：拦截业务页硬编码 font-family，精准放行 Token 与白名单文书组件", () => {
  const pagePath = path.join(WEB_ADMIN_ROOT, "src/pages/sample/HardcodedFontCase.vue");
  const bad = '<template><div /></template><style scoped>.x { font-family: "Microsoft YaHei", sans-serif; }</style>';
  const violations = findUiRuleViolations(pagePath, bad, WEB_ADMIN_ROOT);
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /font-family/);

  const ok =
    '<template><div /></template><style scoped>.x { font-family: var(--jg-font-family-sans); --card-font-family: "Songti SC", serif; } .y { font-family: inherit; }</style>';
  assert.deepEqual(findUiRuleViolations(pagePath, ok, WEB_ADMIN_ROOT), []);

  for (const allowlisted of [
    "src/app/design-tokens.css",
    "src/app/fonts.css",
    "src/pages/contracts/workbench/ContractWordEditor.vue",
    "src/pages/contracts/components/ContractCounterpartyStatementDialog.vue",
    "src/components/JgSignaturePanel.vue",
    "src/styles/print.css"
  ]) {
    const absPath = path.join(WEB_ADMIN_ROOT, allowlisted);
    const sample = allowlisted.endsWith(".vue")
      ? '<template><div /></template><style scoped>.doc { font-family: "Songti SC", serif; }</style>'
      : '.doc { font-family: "Songti SC", serif; }';
    assert.deepEqual(
      findUiRuleViolations(absPath, sample, WEB_ADMIN_ROOT).filter((v) => v.message.includes("font-family")),
      [],
      `${allowlisted} 应被 hardcodedFontFamily 白名单放行`
    );
  }
});

test("排版零容忍 3（wordBreakBreakAll）：零容忍拦截 CSS 与 Vue 中的 word-break: break-all，放行自定义变量与 overflow-wrap", () => {
  const vuePath = path.join(WEB_ADMIN_ROOT, "src/pages/sample/BreakAllCase.vue");
  const badVue = [
    "<template><div /></template>",
    "<style scoped>",
    "  .code { word-break: break-all; }",
    "  .file { word-break: break-all !important; }",
    "</style>"
  ].join("\n");
  const vueViolations = findUiRuleViolations(vuePath, badVue, WEB_ADMIN_ROOT);
  assert.equal(vueViolations.length, 1);
  assert.match(vueViolations[0].message, /word-break: break-all/);
  assert.match(vueViolations[0].message, /2 处/);

  const cssPath = path.join(WEB_ADMIN_ROOT, "src/app/sample-break-all.css");
  const badCss = ".x { word-break: break-all; }";
  const cssViolations = findUiRuleViolations(cssPath, badCss, WEB_ADMIN_ROOT);
  assert.equal(cssViolations.length, 1);
  assert.match(cssViolations[0].message, /word-break: break-all/);

  const okVue = [
    "<template><div /></template>",
    "<style scoped>",
    "  /* word-break: break-all 注释不触发 */",
    "  .ok { --card-word-break: break-all; overflow-wrap: anywhere; word-break: keep-all; }",
    "</style>"
  ].join("\n");
  assert.deepEqual(findUiRuleViolations(vuePath, okVue, WEB_ADMIN_ROOT), []);
});

test("排版棘轮 4–8：覆盖 unsafeCurrencyConcat / hardcodedFontWeight / hardcodedLineHeight / deprecatedWordBreak / hardcodedLetterSpacing 与白名单豁免", () => {
  const sampleVue = [
    '<script setup lang="ts">',
    "const badA = `¥${amount}`;",
    "const badB = `￥ ${other}`;",
    "// 注释里的 `¥${ignored}` 不应计入",
    "</script>",
    "<template><div /></template>",
    "<style scoped>",
    "  .a { font-weight: 600; line-height: 1.5; letter-spacing: 0.04em; }",
    "  .b { word-break: break-word; font-weight: 500; line-height: 22px; }",
    "  .c { font-weight: bold; } .d { font-weight: 550; } .e { font-weight: bolder; } .f { font-weight: lighter; }",
    "  .custom-vars { --card-font-family: Arial, sans-serif; --card-font-weight: 600; --card-line-height: 1.5; --card-letter-spacing: 0.02em; --card-word-break: break-all; }",
    "  .ok { font-weight: var(--jg-font-weight-semibold); line-height: var(--jg-line-height-compact); letter-spacing: var(--jg-letter-spacing-label); }",
    "  sup { line-height: 0; }",
    "</style>"
  ].join("\n");

  const metrics = scanFileRatchetMetrics("src/pages/sample/TypographyCase.vue", sampleVue);
  assert.equal(metrics.unsafeCurrencyConcat, 2);
  assert.equal(metrics.hardcodedFontWeight, 6);
  assert.equal(metrics.hardcodedLineHeight, 2);
  assert.equal(metrics.deprecatedWordBreak, 1);
  assert.equal(metrics.hardcodedLetterSpacing, 1);

  // 豁免清单核验
  assert.equal(
    scanFileRatchetMetrics("src/lib/money.ts", "export const f = (v: string) => `¥${v}`;").unsafeCurrencyConcat,
    0
  );
  assert.equal(
    scanFileRatchetMetrics("src/components/jg-amount.config.ts", "export const f = (v: string) => `¥${v}`;")
      .unsafeCurrencyConcat,
    0
  );
  assert.equal(
    scanFileRatchetMetrics("src/pages/sample/money.test.ts", "const s = `¥${v}`;").unsafeCurrencyConcat,
    0
  );
  assert.equal(
    scanFileRatchetMetrics("src/app/fonts.css", "@font-face { font-weight: 400 700; }").hardcodedFontWeight,
    0
  );
  assert.equal(
    scanFileRatchetMetrics(
      "src/pages/contracts/workbench/ContractWordEditor.vue",
      "<style>.doc { font-weight: 700; line-height: 25pt; }</style>"
    ).hardcodedFontWeight,
    0
  );
  assert.equal(
    scanFileRatchetMetrics(
      "src/pages/contracts/workbench/ContractWordEditor.vue",
      "<style>.doc { font-weight: 700; line-height: 25pt; }</style>"
    ).hardcodedLineHeight,
    0
  );
  assert.equal(
    scanFileRatchetMetrics("src/styles/print.css", "body { line-height: 1.4; letter-spacing: 0.04em; }")
      .hardcodedLineHeight,
    0
  );
  assert.equal(
    scanFileRatchetMetrics("src/styles/print.css", "body { line-height: 1.4; letter-spacing: 0.04em; }")
      .hardcodedLetterSpacing,
    0
  );
  assert.equal(
    scanFileRatchetMetrics(
      "src/pages/contracts/components/ContractCounterpartyStatementDialog.vue",
      "<style>.title { letter-spacing: 5px; }</style>"
    ).hardcodedLetterSpacing,
    0
  );
  assert.equal(
    scanFileRatchetMetrics("src/components/JgSignaturePanel.vue", "<style>.s { letter-spacing: 8px; }</style>")
      .hardcodedLetterSpacing,
    0
  );

  // 单向棘轮阻断超限 + 识别可收紧
  const baseline = buildUiBaselineDocument({
    unsafeCurrencyConcat: { "src/a.ts": 1 },
    hardcodedFontWeight: { "src/a.vue": 2 },
    hardcodedLineHeight: { "src/a.vue": 1 },
    deprecatedWordBreak: { "src/a.vue": 1 },
    hardcodedLetterSpacing: { "src/a.vue": 0 }
  });
  const evalRes = evaluateUiBaseline(
    {
      unsafeCurrencyConcat: { "src/a.ts": 2 },
      hardcodedFontWeight: { "src/a.vue": 1 },
      hardcodedLineHeight: { "src/a.vue": 2 },
      deprecatedWordBreak: { "src/a.vue": 2 },
      hardcodedLetterSpacing: { "src/a.vue": 1 }
    },
    baseline
  );
  assert.equal(evalRes.failures.length, 4);
  assert.deepEqual(
    evalRes.failures.map((f) => f.rule).sort(),
    [
      "deprecatedWordBreak",
      "hardcodedLetterSpacing",
      "hardcodedLineHeight",
      "unsafeCurrencyConcat"
    ]
  );
  assert.equal(evalRes.shrinkable.length, 1);
  assert.equal(evalRes.shrinkable[0].rule, "hardcodedFontWeight");
});
