import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const WEB_ADMIN_ROOT = path.resolve(__dirname, "../..");
const CHECK_UI_SCRIPT = path.join(WEB_ADMIN_ROOT, "scripts/check-ui-rules.mjs");

const tempDirs: string[] = [];

function createTempFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-ui-rules-test-"));
  tempDirs.push(dir);
  const srcDir = path.join(dir, "src");
  fs.mkdirSync(path.join(srcDir, "pages/sample"), { recursive: true });
  return { dir, srcDir };
}

function runCheckUi(args: string[]) {
  return spawnSync(process.execPath, [CHECK_UI_SCRIPT, ...args], {
    cwd: WEB_ADMIN_ROOT,
    encoding: "utf8"
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("check-ui-rules.mjs 硬门禁与存量棘轮验证", () => {
  it("仓库全站 100% 纳管且满足 --strict-baseline 零容忍与棘轮精确基线", () => {
    const res = runCheckUi(["--strict-baseline"]);
    expect(res.status, res.stderr || res.stdout).toBe(0);
    expect(res.stdout).toContain("全站 100% 纳管");
    expect(res.stdout).toContain("0 项零容忍违规");
    expect(res.stdout).toContain("0 项棘轮超限");
  });

  it("零容忍规则会拦截 hover-shadow、硬编码阴影、<11px 字号、>4px 圆角、无 max-width 搜索框、:style 视觉内联、静态刷新按钮、@submit.prevent 与实心深色 t-tag", () => {
    const { dir, srcDir } = createTempFixture();
    const baselinePath = path.join(dir, "baseline.json");
    fs.writeFileSync(
      baselinePath,
      JSON.stringify({
        schemaVersion: 1,
        ratchets: {
          hardcodedFontSize: {},
          hardcodedSpacing: {},
          legacyTokenAlias: {},
          directTdVar: {},
          nonstandardBreakpoints: {},
          deprecatedComponentImports: {},
          pagesMissingResponsiveSkeleton: []
        }
      }),
      "utf8"
    );

    fs.writeFileSync(
      path.join(srcDir, "pages/sample/BadGatePage.vue"),
      [
        "<template>",
        '  <main class="jg-responsive-ledger">',
        '    <t-card hover-shadow :style="{ color: activeColor }">',
        '      <t-form label-align="top" @submit.prevent="save" />',
        '      <t-tag theme="danger" variant="dark">逾期</t-tag>',
        "      <t-button>刷新台账</t-button>",
        "    </t-card>",
        "  </main>",
        "</template>",
        "<style scoped>",
        "  .tiny { font-size: 10px; border-radius: 8px; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.1); }",
        "  .filter-field--keyword { flex: 1; }",
        "</style>"
      ].join("\n"),
      "utf8"
    );

    const res = runCheckUi(["--root", srcDir, "--baseline", baselinePath, "--json"]);
    expect(res.status).toBe(1);
    const payload = JSON.parse(res.stdout) as { violations: Array<{ message: string }> };
    const messages = payload.violations.map((v) => v.message);
    expect(messages.some((m) => m.includes("hover-shadow"))).toBe(true);
    expect(messages.some((m) => m.includes("@submit.prevent"))).toBe(true);
    expect(messages.some((m) => m.includes("<t-tag"))).toBe(true);
    expect(messages.some((m) => m.includes("阴影必须来自设计 token"))).toBe(true);
    expect(messages.some((m) => m.includes("小于 11px"))).toBe(true);
    expect(messages.some((m) => m.includes("大于 4px"))).toBe(true);
    expect(messages.some((m) => m.includes(".filter-field--keyword"))).toBe(true);
    expect(messages.some((m) => m.includes(":style"))).toBe(true);
    expect(messages.some((m) => m.includes("刷新台账"))).toBe(true);
  });

  it("零容忍规则仅允许 AdminLayout.vue 使用 <t-drawer>（禁止业务与 JgSlideDrawer 使用），并拦截语义 t-tag 省略 variant", () => {
    const { dir, srcDir } = createTempFixture();
    const baselinePath = path.join(dir, "baseline.json");
    fs.writeFileSync(
      baselinePath,
      JSON.stringify({
        schemaVersion: 1,
        ratchets: {
          hardcodedFontSize: {},
          hardcodedSpacing: {},
          legacyTokenAlias: {},
          directTdVar: {},
          nonstandardBreakpoints: {},
          deprecatedComponentImports: {},
          pagesMissingResponsiveSkeleton: []
        }
      }),
      "utf8"
    );

    fs.mkdirSync(path.join(srcDir, "app"), { recursive: true });
    fs.mkdirSync(path.join(srcDir, "components"), { recursive: true });
    fs.writeFileSync(
      path.join(srcDir, "app/AdminLayout.vue"),
      '<template><t-drawer attach="body" :visible="true" /></template>',
      "utf8"
    );
    fs.writeFileSync(
      path.join(srcDir, "components/JgSlideDrawer.vue"),
      '<template><t-drawer :visible="true" /></template>',
      "utf8"
    );
    fs.writeFileSync(
      path.join(srcDir, "pages/sample/BadTagAndDrawerPage.vue"),
      [
        "<template>",
        '  <main class="jg-responsive-ledger">',
        '    <t-drawer :visible="true" />',
        '    <t-tag theme="warning">缺 variant</t-tag>',
        "  </main>",
        "</template>"
      ].join("\n"),
      "utf8"
    );

    const res = runCheckUi(["--root", srcDir, "--baseline", baselinePath, "--json"]);
    expect(res.status).toBe(1);
    const payload = JSON.parse(res.stdout) as { violations: Array<{ file: string; message: string }> };
    expect(payload.violations.some((v) => v.message.includes("<t-drawer>") && v.file.includes("BadTagAndDrawerPage.vue"))).toBe(true);
    expect(payload.violations.some((v) => v.message.includes("<t-drawer>") && v.file.includes("JgSlideDrawer.vue"))).toBe(true);
    expect(payload.violations.some((v) => v.message.includes("<t-tag") && v.file.includes("BadTagAndDrawerPage.vue"))).toBe(true);
    expect(payload.violations.some((v) => v.file.includes("AdminLayout.vue"))).toBe(false);
  });

  it("棘轮门禁禁止超出基线计数、禁止新增废弃组件 import、禁止新页脱离响应式骨架，且 --update-baseline 拒绝放宽", () => {
    const { dir, srcDir } = createTempFixture();
    const baselinePath = path.join(dir, "baseline.json");
    const pagePath = path.join(srcDir, "pages/sample/RatchetPage.vue");

    fs.writeFileSync(
      pagePath,
      [
        '<script setup lang="ts">',
        'import BusinessPageHeader from "../../components/BusinessPageHeader.vue";',
        "</script>",
        "<template>",
        '  <main class="jg-responsive-ledger"><BusinessPageHeader title="示例" /></main>',
        "</template>",
        "<style scoped>",
        "  .box { font-size: 14px; padding: 12px; }",
        "</style>"
      ].join("\n"),
      "utf8"
    );

    // 建立初始基线
    const initRes = runCheckUi(["--root", srcDir, "--baseline", baselinePath, "--update-baseline"]);
    expect(initRes.status, initRes.stderr).toBe(0);

    // 1) 未回归时通过
    const okRes = runCheckUi(["--root", srcDir, "--baseline", baselinePath]);
    expect(okRes.status, okRes.stderr).toBe(0);

    // 2) 增加 1 处硬编码字号 + 新增 1 个废弃组件 import + 新增脱离响应式骨架的新页面
    fs.writeFileSync(
      pagePath,
      [
        '<script setup lang="ts">',
        'import BusinessPageHeader from "../../components/BusinessPageHeader.vue";',
        'import MoneyInput from "../../components/MoneyInput.vue";',
        "</script>",
        "<template>",
        '  <main class="jg-responsive-ledger"><BusinessPageHeader title="示例" /><MoneyInput /></main>',
        "</template>",
        "<style scoped>",
        "  .box { font-size: 14px; padding: 12px; }",
        "  .extra { font-size: 16px; }",
        "</style>"
      ].join("\n"),
      "utf8"
    );

    const failRes = runCheckUi(["--root", srcDir, "--baseline", baselinePath, "--json"]);
    expect(failRes.status).toBe(1);
    const payload = JSON.parse(failRes.stdout) as { violations: Array<{ rule?: string; message: string }> };
    expect(payload.violations.some((v) => v.rule === "hardcodedFontSize")).toBe(true);
    expect(payload.violations.some((v) => v.rule === "deprecatedComponentImports")).toBe(true);

    // --update-baseline 单向棘轮必须拒绝放宽
    const relaxRes = runCheckUi(["--root", srcDir, "--baseline", baselinePath, "--update-baseline"]);
    expect(relaxRes.status).toBe(1);
    expect(relaxRes.stderr).toContain("拒绝放宽");
  });
});
