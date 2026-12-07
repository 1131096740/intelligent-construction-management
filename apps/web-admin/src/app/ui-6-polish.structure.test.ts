import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("高 ROI P2 质感抛光、手写签名防误触与审计前端分页守卫 (#478)", () => {
  it("JgResultState 不再在无筛选页误显调整筛选提示，BusinessHelp 使用 HelpCircleIcon", () => {
    const resultState = readSrc("components/JgResultState.vue");
    expect(resultState).not.toContain('emptyDescription: "请调整筛选条件后重试。"');

    const help = readSrc("components/BusinessHelp.vue");
    expect(help).toContain('class="business-help__icon"');
  });

  it("分页每页选择器设定 104px 最小宽度，审批中心仅在有筛选时展示筛选计数", () => {
    const responsive = readSrc("app/responsive-layout.css");
    expect(responsive).toMatch(/\.t-pagination__select\s*\{[^}]*min-width:\s*104px/s);

    const approval = readSrc("pages/approval-center/ApprovalCenterPage.vue");
    expect(approval).toContain('v-if="isWorkItemView && hasAnyFilter"');
  });

  it("手写签字板将预览按钮隔离在底部并对重写提供两步确认，二维码失效态展示明确指引", () => {
    const panel = readSrc("components/JgSignaturePanel.vue");
    expect(panel).toContain("requestClear");
    expect(panel).toContain("确认重写");
    expect(panel).toContain(".jg-signature-editor__actions--writing > .t-button:last-child { margin-top: auto; }");

    const handoff = readSrc("pages/settings/HandwrittenSignaturePage.vue");
    expect(handoff).toContain("如何重新获取有效签名二维码");
  });

  it("审计日志提供纯前端筛选与分页且不修改服务端审计接口，备案页脚在登录后保持紧凑且保留全部合规项", () => {
    const audit = readSrc("pages/audit/AuditLogPage.vue");
    expect(audit).toContain("<t-pagination");
    expect(audit).toContain('empty-cell-text="—"');
    expect(audit).toContain("filterAuditLogRows");
    expect(audit).toContain("原始 UTC");

    const footer = readSrc("components/SiteFilingFooter.vue");
    expect(footer).toContain(":global(.admin-shell .site-filing-footer)");
    expect(footer).not.toMatch(/:global\(\.admin-shell\)\s+\./);
    expect(footer).toContain("滇ICP备2026013686号-1");
    expect(footer).toContain("滇公网安备53011102001651号");
  });
});
