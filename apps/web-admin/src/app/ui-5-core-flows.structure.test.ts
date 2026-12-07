import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("核心业务链路决策纠偏与 2K/4K 居中限宽守卫 (#477)", () => {
  it("合同详情 ZIP 电子归档按钮降级为 outline 且保留二次确认对话框", () => {
    const source = readSrc("pages/contracts/ContractDetailPage.vue");
    expect(source).toMatch(/v-if="isEffectiveContract"\s+variant="outline"[\s\S]*?一键打包电子归档 \(ZIP\)/u);
    expect(source).toContain('v-model:visible="archiveBundleDialog"');
  });

  it("结算详情将付款前置说明上提为顶部 t-alert 并显式区分双状态", () => {
    const source = readSrc("pages/settlements/SettlementDetailPage.vue");
    const alertIndex = source.indexOf('title="付款前置说明"');
    const overviewGridIndex = source.indexOf('class="content-panel content-panel--plain overview-grid"');
    expect(alertIndex).toBeGreaterThan(-1);
    expect(overviewGridIndex).toBeGreaterThan(alertIndex);
    expect(source).toContain("审批状态");
    expect(source).toContain("归档生效状态");
  });

  it("零采与综采详情将短信面板置于页头之后，且综采页头绑定 status-tone", () => {
    const spot = readSrc("pages/spot-procurement/SpotProcurementDetailPage.vue");
    expect(spot.indexOf("<BusinessDetailHeader")).toBeLessThan(spot.indexOf("<MultiDutySmsStatusPanel"));
    expect(spot).toContain(':title="spotProcurementHeaderTitle"');

    const general = readSrc("pages/general-procurement/GeneralProcurementDetailPage.vue");
    expect(general.indexOf("<JgPageHeader")).toBeLessThan(general.indexOf("<MultiDutySmsStatusPanel"));
    expect(general).toContain(':status-tone="statusTone"');
  });

  it("新建合同 Step1 消除拉伸白洞，Word 版式已发布只读切紧凑键值列表", () => {
    const step1 = readSrc("pages/contracts/workbench/SimpleContractStep1Form.vue");
    expect(step1).toMatch(/\.form-layout\s*\{[^}]*align-items:\s*start/s);

    const mapping = readSrc("pages/contract-templates/LayoutSourceMappingPanel.vue");
    expect(mapping).toContain('class="mapping-readonly-list"');
  });

  it("2K/4K 居中限宽、首页白底边框宫格、资金账户余额特异性与共享组件修复到位", () => {
    const responsive = readSrc("app/responsive-layout.css");
    expect(responsive).toContain("var(--jg-layout-content-max-width)");
    expect(responsive).toContain("var(--jg-layout-detail-max-width)");
    expect(responsive).toContain("var(--jg-layout-form-max-width)");

    const projects = readSrc("pages/home/HomeProjectSection.vue");
    expect(projects).not.toContain("box-shadow");
    expect(projects).toContain("var(--jg-color-border-subtle)");

    const launcher = readSrc("components/BusinessLauncher.vue");
    expect(launcher).not.toContain("box-shadow");

    const funds = readSrc("pages/funds/FundAccountsPage.vue");
    expect(funds).toContain(".fund-account-metric .fund-account-metric__balance");

    const settlementWb = readSrc("pages/settlements/SettlementWorkbenchPage.vue");
    expect(settlementWb.indexOf('class="workbench-footer"')).toBeLessThan(
      settlementWb.indexOf('class="workbench-toolbar"')
    );

    const feedback = readSrc("components/BusinessFeedback.vue");
    expect(feedback).toContain("#operation");
    expect(feedback).not.toContain("position: absolute");
  });
});
