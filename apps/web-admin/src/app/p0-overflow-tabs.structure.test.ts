import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("P0 溢出、Tab 与表单重叠防回归守卫 (#476)", () => {
  it("系统配置超管临时数据保留面板通过 minmax(0, 1fr) 与 jg-table-region 防止 360px 裁切", () => {
    const source = readSrc("pages/settings/SettingsPage.vue");
    expect(source).toMatch(/\.settings-pane\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
    expect(source).toMatch(/\.settings-inner-card\s*\{[^}]*min-inline-size:\s*0/s);
    expect(source).toContain('class="jg-table-region"');
  });

  it("资金账户与项目经营 6 Tab 独占整行且开启 scroll-position='center'，不调用 scrollIntoView", () => {
    const fundSource = readSrc("pages/funds/FundAccountsPage.vue");
    expect(fundSource).toMatch(/<t-tabs[^>]*scroll-position="center"/s);
    expect(fundSource).toMatch(/\.fund-accounts__tabs\s*\{[^}]*flex:\s*0\s+0\s+100%[^}]*min-width:\s*0/s);
    expect(fundSource).toContain("余额未知留空，已知为零才填0");
    expect(fundSource).not.toContain("scrollIntoView");

    const projectSource = readSrc("pages/projects/ProjectOperatingOverviewPage.vue");
    expect(projectSource).toMatch(/<t-tabs[^>]*scroll-position="center"/s);
    expect(projectSource).toMatch(/\.project-operating-tabs\s*\{[^}]*width:\s*100%[^}]*min-width:\s*0/s);
    expect(projectSource).not.toContain("scrollIntoView");
  });

  it("项目经营收款表单保持单列流式排布，且二次确认密码独立分组", () => {
    const source = readSrc("pages/projects/ProjectOperatingOverviewPage.vue");
    expect(source).toMatch(/\.receipt-form\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
    expect(source).toContain("receipt-form__confirm");
    expect(source).toContain("本人当前登录密码");
  });

  it("资金流水筛选框宽度修复限定在 .filter-bar 局部作用域，合同接管提示可换行", () => {
    const fundFlowSource = readSrc("pages/fund-flow/FundFlowPage.vue");
    expect(fundFlowSource).toMatch(/\.filter-bar\s*:deep\(\.t-select__wrap\)/);
    expect(fundFlowSource).toMatch(/\.filter-bar\s*\{[^}]*minmax\(min\(100%,\s*200px\),\s*1fr\)/s);

    const takeoverSource = readSrc("pages/contracts/ContractTakeoverPage.vue");
    expect(takeoverSource).toContain("takeover-subtitle");
    expect(takeoverSource).toMatch(/@container\s+jg-page\s*\(max-width:\s*960px\)/);
  });
});
