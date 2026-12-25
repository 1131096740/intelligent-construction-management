import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findUiRuleViolations } from "./check-ui-rules.mjs";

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
