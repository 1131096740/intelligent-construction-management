import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileStyle, parse } from "vue/compiler-sfc";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("Issue #504：侧栏截断、审批单 PDF 按钮与并签待办短信卡片防重叠回归守卫", () => {
  it("SiteFilingFooter 编译后的 scoped CSS 不得污染裸 .admin-shell 选择器", () => {
    const source = readSrc("components/SiteFilingFooter.vue");
    const { descriptor } = parse(source, { filename: "SiteFilingFooter.vue" });
    const scopedBlock = descriptor.styles.find((block) => block.scoped);
    expect(scopedBlock).toBeDefined();

    const compiled = compileStyle({
      source: scopedBlock!.content,
      filename: "SiteFilingFooter.vue",
      id: "data-v-site-filing-test",
      scoped: true
    });
    expect(compiled.errors).toEqual([]);
    expect(compiled.code).toContain(".admin-shell .site-filing-footer");
    expect(compiled.code).toContain(".admin-shell .site-filing-links");
    expect(compiled.code).toContain(".admin-shell .site-filing-icon");
    // 禁止被截断成直接作用于 .admin-shell 的全局规则（会锁定外壳 height: 16px 导致侧栏滚动裁切）
    expect(compiled.code).not.toMatch(/(?:^|\}|\s)\.admin-shell\s*\{/);
  });

  it("body 使用 overflow-x: clip 避免干扰侧栏与顶栏的 sticky 吸顶", () => {
    const responsive = readSrc("app/responsive-layout.css");
    expect(responsive).toMatch(/body\s*\{[^}]*overflow-x:\s*clip;/s);
    expect(responsive).not.toMatch(/body\s*\{[^}]*overflow-x:\s*hidden;/s);
  });

  it("ApprovalDocumentDownload 使用蓝框白底按钮并附带下载图标，且在 ApprovalProgressPanel 顶部与短信催办并排展示", () => {
    const download = readSrc("components/approval/ApprovalDocumentDownload.vue");
    expect(download).toContain('theme="primary"');
    expect(download).toContain('variant="outline"');
    expect(download).toContain('name="download"');

    const panel = readSrc("components/ApprovalProgressPanel.vue");
    const headerMatch = panel.match(/<header class="approval-progress__flow-head">([\s\S]*?)<\/header>/);
    expect(headerMatch).not.toBeNull();
    expect(headerMatch![1]).toContain("approval-progress__flow-actions");
    expect(headerMatch![1]).toContain("<ApprovalDocumentDownload");
    expect(headerMatch![1]).toContain("短信催办");
    // 不再保留流程图底部通栏拉伸容器
    expect(panel).not.toContain("approval-progress__document");
  });

  it("并签审批卡片中状态标签禁止换行，待办短信面板与历史说明独占整行不与待审批重叠", () => {
    const panel = readSrc("components/ApprovalProgressPanel.vue");
    expect(panel).toMatch(/\.approval-progress__node-status\s*\{[^}]*white-space:\s*nowrap;/s);
    expect(panel).toMatch(
      /\.approval-progress__nodes--parallel\s*>\s*li\s*>\s*small,\s*\.approval-progress__nodes--parallel\s*>\s*li\s*>\s*:deep\(\.duty-sms-status\)\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/s
    );
    expect(panel).toMatch(
      /\.approval-progress__map--row\s+\.approval-progress__nodes--parallel\s*>\s*li\s*\{[^}]*align-content:\s*start;/s
    );
  });
});
