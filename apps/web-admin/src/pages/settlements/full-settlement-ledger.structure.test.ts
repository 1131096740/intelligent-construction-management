import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ledgerPage = readFileSync(new URL("./SignedSettlementLedgerPage.vue", import.meta.url), "utf8");
const fullPanel = readFileSync(new URL("./components/FullSettlementLedgerPanel.vue", import.meta.url), "utf8");
const workbenchPage = readFileSync(new URL("./SettlementListPage.vue", import.meta.url), "utf8");

describe("full-scope settlement ledger & workbench structure (Plan B S1/S2)", () => {
  it("mounts FullSettlementLedgerPanel on /结算台账 using navigationEntryRoleKeys('ledger_settlement'), keeps header pure read-only, and shows restriction notice for others", () => {
    expect(ledgerPage).toContain("<FullSettlementLedgerPanel");
    expect(ledgerPage).toContain('navigationEntryRoleKeys("ledger_settlement")');
    expect(ledgerPage).toContain("canReadFullSettlementLedger");
    expect(ledgerPage).toContain("当前岗位无权读取项目级结算金额台账");
    expect(ledgerPage).toContain("<JgBusinessRecordLink");
    expect(ledgerPage).not.toContain("已签结算登记");
  });

  it("renders 4 independent relationship subtotal cards without cross-relationship grand total, supports all sources, unclassified alert, companyEntityId/asOf filters, and S2 pure read-only actions", () => {
    expect(fullPanel).toContain("<JgPageHeader title=\"结算台账\">");
    expect(fullPanel).toContain("fetchSettlementLedgerCrossCounts");
    expect(fullPanel).toContain("section: \"settlements\"");
    expect(fullPanel).toContain("表内下游结算（我方 ↔ 下游）");
    expect(fullPanel).toContain("表外下游结算（施工企业 ↔ 下游）");
    expect(fullPanel).toContain("对上应收结算（施工企业 ↔ 我方）");
    expect(fullPanel).toContain("业主收入结算（业主 ↔ 施工企业）");
    expect(fullPanel).toContain("待确认分类");
    expect(fullPanel).toContain("companyEntityId");
    expect(fullPanel).toContain("asOf");
    expect(fullPanel).toContain("历史接管期初");
    expect(fullPanel).toContain("已签结算登记");
    expect(fullPanel).toContain("表外/对上/业主补录");
    expect(fullPanel).toContain("旧系统结算");
    expect(fullPanel).toContain("全口径结算台账.xlsx");
    expect(fullPanel).toContain("<JgLedgerTable");
    expect(fullPanel).toContain("useTablePreferences");
    expect(fullPanel).toContain('key: "initiatorName"');
    expect(fullPanel).toContain('key: "createdAt"');
    expect(fullPanel).toContain("@sort-change");
    expect(fullPanel).not.toContain("ellipsis: true");
    expect(fullPanel).toContain("<JgBusinessRecordLink");
    expect(fullPanel).toContain('label="查看详情"');
    expect(fullPanel).not.toContain("发起付款");
    expect(fullPanel).not.toContain("grandTotal");
  });

  it("rationalizes /结算工作台 to Plan B 4-stage unified workbench with 已签结算登记 primary entry and cross-bar link", () => {
    expect(workbenchPage).toContain('title="结算工作台"');
    expect(workbenchPage).not.toContain('title="历史结算记录"');
    expect(workbenchPage).not.toContain("返回结算工作台");
    expect(workbenchPage).toContain('label="已签结算登记"');
    expect(workbenchPage).toContain("查看结算台账");
    expect(workbenchPage).toContain("fetchSettlementWorkbenchUnified");
    expect(workbenchPage).toContain("exportSettlementWorkbenchUnified");
    expect(workbenchPage).not.toContain("待归档");
    expect(workbenchPage).toContain("const OPERATING_PROFILE_READ_ROLES = new Set<string>(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS)");
  });

  it("wraps long mono codes inside readonly summary dialogs across all three full ledger panels", () => {
    const panels = [
      fullPanel,
      readFileSync(new URL("../contracts/components/FullContractLedgerPanel.vue", import.meta.url), "utf8"),
      readFileSync(new URL("../payments/components/FullPaymentLedgerPanel.vue", import.meta.url), "utf8")
    ];
    for (const source of panels) {
      expect(source).toMatch(/\.readonly-summary-item\s*\{[^}]*min-width:\s*0;/s);
      expect(source).toMatch(/\.readonly-summary-item dd\.jg-mono-code\s*\{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/s);
    }
  });
});
